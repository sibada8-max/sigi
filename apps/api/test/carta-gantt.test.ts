import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp } from './ayudas';
import { interpretarCartaGantt, personasEjecutores, siglasMaquina, textosPdf } from '../src/modules/preventivo/carta-gantt';

/** PDF mínimo con textos en posiciones fijas (como la carta Gantt de la planta), para no depender de archivos reales. */
function pdfConTextos(textos: [number, number, string][]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const flujo = textos.map(([x, y, t]) => `BT /F1 6 Tf ${x} ${y} Td (${esc(t)}) Tj ET`).join('\n');
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(flujo, 'latin1')} >>\nstream\n${flujo}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let pdf = '%PDF-1.4\n';
  const pos: number[] = [];
  objetos.forEach((o, i) => { pos.push(Buffer.byteLength(pdf, 'latin1')); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${pos.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const encabezado: [number, number, string][] = [
  [56, 521, 'PLANIFICACION TRABAJOS'], [131, 499, 'PROGRAMA DE MANTENCION K97_15-12-2026'],
  [58, 485, 'IT.'], [67, 485, 'Nº OS'], [187, 485, 'DESCRIPCIÓN A'], [350, 485, 'SECCION'], [430, 485, 'Espec'], [489, 485, 'ejec'], [507, 485, 'hrs'], [525, 485, 'HH'],
  [538, 485, '7'], [547, 485, '8'], [555, 485, '8:30'], [572, 485, '9'], [581, 485, '10'], [592, 485, '11'], [603, 485, '12'],
];
const carta = (apellido: string): [number, number, string][] => [
  ...encabezado,
  [80, 457, 'STACKER K97'],
  [80, 450, 'BLOQUEO STACKER'], [346, 450, 'STACKER'], [411, 450, 'ELECTRICO TURNO'], [492, 450, '1'], [510, 450, '1'], [572, 450, 'X'],
  [80, 444, 'CAMBIO DE RODILLOS K97'], [346, 444, 'STACKER'], [406, 444, `G.${apellido}+L.BOSCAN`], [492, 444, '2'], [510, 444, '2'], [581, 444, 'X'], [592, 444, 'X'],
  [80, 437, 'REVISION DE PALETAS'], [346, 437, 'STACKER'], [406, 437, 'R.DESCONOCIDO'], [492, 437, '1'],
  [80, 420, 'SOLICITAR A PRODUCCION'], [80, 413, 'MOLDEADORA LIMPIA'],
];

describe('Lectura de la carta Gantt (PDF)', () => {
  it('interpreta título, fecha, equipos, tareas, bloqueos, franja horaria y lo que se pide a producción', async () => {
    const c = interpretarCartaGantt(await textosPdf(new Uint8Array(pdfConTextos(carta('GATICA')))));
    expect(c.titulo).toBe('PROGRAMA DE MANTENCION K97_15-12-2026');
    expect(c.fecha).toBe('2026-12-15');
    expect(c.requisitos_produccion).toEqual(['MOLDEADORA LIMPIA']);
    expect(c.lineas).toHaveLength(3);
    expect(c.lineas[0]).toMatchObject({ equipo: 'STACKER K97', descripcion: 'BLOQUEO STACKER', ejecutores: 'ELECTRICO TURNO', es_bloqueo: true, hora_inicio: '09:00', hora_fin: '10:00' });
    expect(c.lineas[1]).toMatchObject({ descripcion: 'CAMBIO DE RODILLOS K97', seccion: 'STACKER', ejecutores: 'G.GATICA+L.BOSCAN', n_ejecutores: 2, horas: 2,
      hora_inicio: '10:00', hora_fin: '12:00', es_bloqueo: false });
    expect(c.lineas[2]).toMatchObject({ horas: null });
    expect(c.advertencias).toEqual([]);
  });

  it('un PDF sin texto (escaneado) se informa en vez de inventar trabajos', () => {
    const c = interpretarCartaGantt([]);
    expect(c.lineas).toHaveLength(0);
    expect(c.advertencias[0]).toMatch(/no tiene texto/);
  });

  it('siglas de máquinas y ejecutores', () => {
    expect(siglasMaquina('Hartmann 2', 'HAR-02')).toContain('H2');
    expect(personasEjecutores('J.PAIS/S. SALINAS')).toEqual([{ inicial: 'J', apellido: 'PAIS' }, { inicial: 'S', apellido: 'SALINAS' }]);
    expect(personasEjecutores('ELECTRICO TURNO')).toEqual([]);
  });
});

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

const subir = (c: Cliente, contenido: Buffer, nombre: string) => {
  const limite = '----sigi';
  const cuerpo = Buffer.concat([Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="archivo"; filename="${nombre}"\r\nContent-Type: application/pdf\r\n\r\n`), contenido, Buffer.from(`\r\n--${limite}--\r\n`)]);
  return app.inject({ method: 'POST', url: '/api/archivos', payload: cuerpo, headers: { cookie: c.cookie, 'x-sigi': '1', 'content-type': `multipart/form-data; boundary=${limite}` } });
};

describe('Importar la carta Gantt como programa de mantención', () => {
  it('propone los trabajos con máquina y responsable sugeridos; nada se crea hasta que el supervisor confirma', async () => {
    const e = await crearEstructura(admin, 'CG1');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'KS-97', nombre: 'Kestrel 97' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const tec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    await app.db.updateTable('usuario').set({ nombres: 'Gonzalo', apellidos: 'Gatica Rojas' }).where('id', '=', tec.id).execute();
    const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const op = await clienteCon(app, ['OPERADOR'], { alcances: alc });

    const up = await subir(sup.c, pdfConTextos(carta('GATICA')), 'DETENCION K97.pdf');
    expect(up.statusCode).toBe(201);
    expect((await op.c.post('/api/programas/importar/analizar', { archivo_id: up.json().id })).statusCode).toBe(403);
    const antes = Number((await sql<{ n: string }>`SELECT count(*) AS n FROM orden_trabajo`.execute(app.db)).rows[0]!.n);
    const r = await sup.c.post('/api/programas/importar/analizar', { archivo_id: up.json().id });
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p.fecha).toBe('2026-12-15');
    expect(p.lineas).toHaveLength(3);
    expect(p.lineas[0]).toMatchObject({ es_bloqueo: true, incluir: false, maquina_id: maquina.id });
    expect(p.lineas[1]).toMatchObject({ incluir: true, maquina_id: maquina.id, responsable_id: tec.id, duracion_estimada_min: 120, requiere_loto: true, hora_inicio: '10:00' });
    expect(p.lineas[1].descripcion_orden).toMatch(/Bloqueo previo en la carta: BLOQUEO STACKER/);
    expect(p.lineas[1].sin_usuario).toEqual(['L. BOSCAN']);
    expect(p.lineas[2]).toMatchObject({ responsable_id: null, duracion_supuesta: true, sin_usuario: ['R. DESCONOCIDO'] });
    // Analizar no crea nada.
    expect(Number((await sql<{ n: string }>`SELECT count(*) AS n FROM orden_trabajo`.execute(app.db)).rows[0]!.n)).toBe(antes);

    const ordenes = p.lineas.filter((l: { incluir: boolean }) => l.incluir).map((l: Record<string, unknown>) => ({
      maquina_id: l.maquina_id, titulo: l.descripcion, descripcion: l.descripcion_orden, especialidad_id: l.especialidad_id, responsable_id: l.responsable_id,
      fecha_programada: p.fecha, duracion_estimada_min: l.duracion_estimada_min, requiere_loto: l.requiere_loto, equipo: l.equipo, ejecutores: l.ejecutores,
      hora_inicio: l.hora_inicio, hora_fin: l.hora_fin,
    }));
    const programa = { titulo: 'Detención K97', fecha: p.fecha, requisitos_produccion: p.requisitos_produccion, archivo_id: up.json().id };
    // Todo o nada: un trabajo inválido no deja el programa a medias.
    const malo = await sup.c.post('/api/programas/importar/confirmar', { programa, ordenes: [...ordenes, { ...ordenes[0], responsable_id: op.id }] });
    expect(malo.statusCode).toBe(400);
    expect(malo.json().error.mensaje ?? malo.json().error.message ?? JSON.stringify(malo.json())).toMatch(/Trabajo 3/);
    expect(await app.db.selectFrom('programa_mantencion').select('id').where('titulo', '=', 'Detención K97').execute()).toHaveLength(0);

    const ok = await sup.c.post('/api/programas/importar/confirmar', { programa, ordenes });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().ordenes).toBe(2);
    const det = (await sup.c.get(`/api/programas/${ok.json().id}`)).json();
    expect(det.requisitos_produccion).toEqual(['MOLDEADORA LIMPIA']);
    expect(det.ordenes.map((o: { titulo: string }) => o.titulo)).toEqual(expect.arrayContaining(['CAMBIO DE RODILLOS K97', 'REVISION DE PALETAS']));
    const ev = await app.db.selectFrom('evento').select('tipo').where('entidad_id', '=', ok.json().id).execute();
    expect(ev.map((x) => x.tipo)).toContain('PROGRAMA_IMPORTADO');
    // El técnico responsable recibe el aviso de su orden.
    const avisos = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as n', 'n.id', 'nd.notificacion_id')
      .select('n.tipo').where('nd.usuario_id', '=', tec.id).where('n.tipo', '=', 'ORDEN_ASIGNADA').execute();
    expect(avisos.length).toBeGreaterThan(0);
  });

  it('solo se analiza un PDF propio', async () => {
    const e = await crearEstructura(admin, 'CG2');
    const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: [{ planta_id: e.planta.id }], especialidad: 'MEC' });
    const otro = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: [{ planta_id: e.planta.id }], especialidad: 'MEC' });
    const up = await subir(sup.c, pdfConTextos(carta('X')), 'c.pdf');
    expect((await otro.c.post('/api/programas/importar/analizar', { archivo_id: up.json().id })).statusCode).toBe(404);
  });
});
