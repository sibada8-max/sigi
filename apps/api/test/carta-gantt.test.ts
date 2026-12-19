import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp } from './ayudas';
import { especialidadPorTexto, fechaEnTexto, interpretarCartaGantt, personasEjecutores, siglasMaquina, textosPdf, tokensMaquina } from '../src/modules/preventivo/carta-gantt';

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
  it('reconoce la fecha escrita con el mes en palabras y "SOLICITUD A PRODUCCIÓN" (carta "PLANIFICACIÓN DETENCIÓN TPM 2")', () => {
    expect(fechaEnTexto('TRABAJOS MECÁNICOS Y ELÉCTRICOS 17 NOVIEMBRE 2026')).toBe('2026-11-17');
    expect(fechaEnTexto('Detención 3 de septiembre de 2026')).toBe('2026-09-03');
    expect(fechaEnTexto('PROGRAMA K97_15-12-2026')).toBe('2026-12-15');
    expect(fechaEnTexto('31 FEBRERO 2026')).toBeNull();
    expect(fechaEnTexto('MAQUINA TPM 2')).toBeNull();
    const t = (y: number, x: number, texto: string) => ({ x, y, texto, pagina: 1 });
    const c = interpretarCartaGantt([
      t(630, 84, 'PLANIFICACIÓN DETENCIÓN TPM 2'), t(581, 187, 'TRABAJOS MECÁNICOS Y ELÉCTRICOS 17 NOVIEMBRE 2026'),
      t(548, 35, 'IT.'), t(548, 54, 'Nº OS'), t(548, 365, 'DESCRIPCIÓN A'), t(548, 768, 'SECCION'), t(548, 950, 'Espec'), t(548, 1088, 'ejec'), t(548, 1133, 'hrs'),
      t(530, 359, 'MANT VARIAS'), t(488, 83, 'MÁQUINA TPM 2'),
      t(461, 83, 'REVISION SERVO'), t(461, 760, 'MAQUINA'), t(461, 898, 'BERNARDO RIQUELME'), t(461, 1094, '1'), t(461, 1138, '1'),
      t(228, 83, 'SOLICITUD A PRODUCCIÓN'), t(214, 83, 'MOLDES SIN TEMPERATURA'),
    ]);
    expect(c).toMatchObject({ titulo: 'PLANIFICACIÓN DETENCIÓN TPM 2', fecha: '2026-11-17', requisitos_produccion: ['MOLDES SIN TEMPERATURA'], advertencias: [] });
    expect(c.lineas).toHaveLength(1);
    expect(c.lineas[0]).toMatchObject({ grupo: 'MÁQUINA TPM 2', descripcion: 'REVISION SERVO', ejecutores: 'BERNARDO RIQUELME', n_ejecutores: 1, horas: 1 });
  });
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
    expect(personasEjecutores('BERNARDO RIQUELME')).toEqual([{ inicial: null, nombre: 'BERNARDO', apellido: 'RIQUELME' }]);
    expect(personasEjecutores('LUIS R. - ELECTRICO TURNO')).toEqual([{ inicial: null, nombre: 'LUIS', apellido: 'R' }]);
    expect(personasEjecutores('LUIS R. - ABEL V. FREDDY Q')).toEqual([
      { inicial: null, nombre: 'LUIS', apellido: 'R' }, { inicial: null, nombre: 'ABEL', apellido: 'V' }, { inicial: null, nombre: 'FREDDY', apellido: 'Q' }]);
    expect([...tokensMaquina('LUBRICACION PLACAS H2/H3')]).toEqual(['H2', 'H3']);
    expect([...tokensMaquina('PALANQUEO H2/3')]).toEqual(['H2', 'H3']);
    expect([...tokensMaquina('PROGRAMA DE MANTENCION H2_11-12-2026')]).toEqual(['H2']);
    expect([...tokensMaquina('BOMBA 1208 CAMBIO DE ACEITE')]).toEqual([]);
    expect(tokensMaquina('REVISION HARTMANN 2').has('HARTMANN2')).toBe(true);
    expect(especialidadPorTexto('CAMBIO DE RODAMIENTOS')).toBe('MEC');
    expect(especialidadPorTexto('BLOQUE ELECTRICO DE BOMBAS')).toBe('ELEC');
    expect(especialidadPorTexto('MEDICION DE GAP')).toBeNull();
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

/** Carta de dos máquinas, como la "PLANIFICACION TRABAJOS H2/H3" de la planta (11-12-2026). */
const cartaDos = (bomba: string): [number, number, string][] => [
  [56, 521, 'PLANIFICACION TRABAJOS K77/K78'], [131, 499, 'PROGRAMA DE MANTENCION K77_16-12-2026'],
  ...encabezado.slice(2),
  [184, 477, 'MANT VARIAS'], [572, 478, 'X'], [582, 478, 'X'], [594, 478, 'X'], [605, 478, 'X'],
  [80, 470, 'MAQUINA K77/K78'],
  [80, 457, 'MOLDEADORA'],
  [80, 450, 'LUBRICACION PLACAS K77/K78'], [340, 450, 'MOLDEADORA'], [423, 451, 'G.GARRIDO'], [492, 451, '1'], [510, 451, '1'],
  [80, 444, 'INSTALACION PRUEBA DE BOTADORES'], [340, 444, 'MOLDEADORA'], [423, 444, 'R.COLLIO'], [492, 444, '1'], [510, 444, '1'],
  [80, 431, 'STACKER K78'],
  [80, 424, 'BLOQUEO STACKER'], [346, 424, 'STACKER'], [411, 424, 'ELECTRICO TURNO'], [492, 424, '1'], [510, 424, '1'],
  [80, 417, 'SOLDAR GUIA DE STACKER'], [346, 417, 'STACKER'], [423, 417, 'G.GARRIDO'], [492, 417, '1'], [510, 417, '1'],
  [80, 391, 'PPREPARACION PASTA'],
  [80, 384, bomba], [348, 384, 'P.PASTA'], [425, 384, 'P.ULLOA'], [492, 384, '2'], [510, 384, '2'],
];

describe('Lectura completa de la carta Gantt: SIGI organiza los trabajos por máquina y aprende lo que la carta no dice', () => {
  it('jornada general, sección MAQUINA, filas para dos máquinas, filas ambiguas marcadas y lo aprendido en la confirmación', async () => {
    const e = await crearEstructura(admin, 'CG3');
    const k77 = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'KS-77B', nombre: 'Kestrel 77' })).json();
    const k78 = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'KS-78B', nombre: 'Kestrel 78' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const gatica = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    await app.db.updateTable('usuario').set({ nombres: 'Gonzalo', apellidos: 'Garrido Rojas' }).where('id', '=', gatica.id).execute();
    const colio = await clienteCon(app, ['TECNICO_MECANICO_ADM'], { alcances: alc, especialidad: 'MEC' });
    await app.db.updateTable('usuario').set({ nombres: 'Rodrigo', apellidos: 'Colio' }).where('id', '=', colio.id).execute();
    const ulloa = await clienteCon(app, ['TECNICO_MECANICO_ADM'], { alcances: alc, especialidad: 'MEC' });
    await app.db.updateTable('usuario').set({ nombres: 'Felipe', apellidos: 'Ulloa Soto' }).where('id', '=', ulloa.id).execute();
    const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const op = await clienteCon(app, ['OPERADOR'], { alcances: alc });

    const analizar = async (bomba: string) => {
      const up = await subir(sup.c, pdfConTextos(cartaDos(bomba)), 'H2-H3.pdf');
      const r = await sup.c.post('/api/programas/importar/analizar', { archivo_id: up.json().id });
      expect(r.statusCode).toBe(200);
      return { archivo_id: up.json().id as string, p: r.json() };
    };
    const { archivo_id, p } = await analizar('BOMBA 1208 CAMBIO DE ACEITE');
    expect(p.jornada).toEqual({ inicio: '09:00', fin: '13:00' });
    expect(p.contexto.map((m: { id: string }) => m.id).sort()).toEqual([k77.id, k78.id].sort());
    expect(p.filas_carta).toBe(5);
    const por = (d: string) => p.lineas.filter((l: { descripcion: string }) => l.descripcion === d);
    // "K77/K78" en la tarea: un trabajo por máquina (cada uno con su LOTO), con el horario de la jornada.
    const lub = por('LUBRICACION PLACAS K77/K78');
    expect(lub.map((l: { maquina_id: string }) => l.maquina_id)).toEqual([k77.id, k78.id]);
    expect(lub[0]).toMatchObject({ fila: 1, division: { parte: 1, de: 2 }, origen_maquina: 'LINEA', grupo: 'MAQUINA K77/K78', hora_inicio: '09:00', hora_fin: '13:00',
      horario_jornada: true, responsable_id: gatica.id, requiere_loto: true, revisar: [] });
    // Sin siglas en la tarea ni en el equipo, y la carta es de dos máquinas: queda para revisión, sin máquina inventada.
    const bot = por('INSTALACION PRUEBA DE BOTADORES')[0];
    expect(bot).toMatchObject({ maquina_id: null, responsable_id: colio.id });
    expect(bot.revisar.join(' ')).toMatch(/no indica si es Kestrel 77 \/ Kestrel 78/);
    expect(bot.revisar.join(' ')).toMatch(/R\. COLLIO.*nombre parecido/);
    expect(por('SOLDAR GUIA DE STACKER')[0]).toMatchObject({ maquina_id: k78.id, origen_maquina: 'EQUIPO', revisar: [] });
    expect(por('BLOQUEO STACKER')[0]).toMatchObject({ maquina_id: k78.id, incluir: false, especialidad_id: expect.any(String) });
    const bom = por('BOMBA 1208 CAMBIO DE ACEITE')[0];
    expect(bom).toMatchObject({ maquina_id: null, sin_usuario: ['P. ULLOA'], duracion_estimada_min: 120 });
    expect(bom.revisar).toHaveLength(1);

    // El supervisor elige una vez lo que faltaba y confirma; SIGI lo recuerda.
    const elegida: Record<string, string> = { 'INSTALACION PRUEBA DE BOTADORES': k78.id, 'BOMBA 1208 CAMBIO DE ACEITE': k77.id };
    const incluidas = p.lineas.filter((l: { incluir: boolean }) => l.incluir);
    const ordenes = incluidas.map((l: Record<string, any>) => ({
      maquina_id: l.maquina_id ?? elegida[l.descripcion], titulo: l.descripcion, descripcion: l.descripcion_orden, especialidad_id: l.especialidad_id,
      responsable_id: l.descripcion.startsWith('BOMBA') ? ulloa.id : l.responsable_id, fecha_programada: p.fecha, duracion_estimada_min: l.duracion_estimada_min,
      requiere_loto: true, equipo: l.equipo, ejecutores: l.ejecutores, hora_inicio: l.hora_inicio, hora_fin: l.hora_fin, carta_fila: l.fila,
    }));
    const aprendizaje = {
      contexto: p.contexto.map((m: { id: string }) => m.id),
      tareas: incluidas.filter((l: { origen_maquina: string | null }) => !l.origen_maquina).map((l: Record<string, any>) => ({ equipo: l.equipo, descripcion: l.descripcion, maquina_id: elegida[l.descripcion] })),
      personas: [{ texto: 'P. ULLOA', usuario_id: ulloa.id }],
    };
    // Un usuario que no es técnico no se puede "aprender" como ejecutor.
    const malo = await sup.c.post('/api/programas/importar/confirmar', { programa: { titulo: 'Detención K77/K78', fecha: p.fecha, archivo_id }, ordenes,
      aprendizaje: { ...aprendizaje, personas: [{ texto: 'P. ULLOA', usuario_id: op.id }] } });
    expect(malo.statusCode).toBe(400);
    const ok = await sup.c.post('/api/programas/importar/confirmar', { programa: { titulo: 'Detención K77/K78', fecha: p.fecha, archivo_id }, ordenes, aprendizaje });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().ordenes).toBe(5);
    const filas = await app.db.selectFrom('orden_trabajo').select(['titulo', 'carta_fila', 'maquina_id']).where('programa_id', '=', ok.json().id).execute();
    expect(filas.filter((f) => f.titulo.startsWith('LUBRICACION')).map((f) => f.carta_fila)).toEqual([1, 1]);
    const ev = await app.db.selectFrom('evento').select('tipo').where('entidad_id', '=', ok.json().id).execute();
    expect(ev.map((x) => x.tipo)).toContain('CARTA_CONOCIMIENTO');

    // La misma carta otra vez: sale sola, sin filas para revisar (salvo el nombre parecido).
    const dos = (await analizar('BOMBA 1208 CAMBIO DE ACEITE')).p;
    const bot2 = dos.lineas.find((l: { descripcion: string }) => l.descripcion === 'INSTALACION PRUEBA DE BOTADORES');
    expect(bot2).toMatchObject({ maquina_id: k78.id, origen_maquina: 'APRENDIDO_TAREA' });
    const bom2 = dos.lineas.find((l: { descripcion: string }) => l.descripcion.startsWith('BOMBA'));
    expect(bom2).toMatchObject({ maquina_id: k77.id, origen_maquina: 'APRENDIDO_TAREA', responsable_id: ulloa.id, sin_usuario: [], revisar: [] });
    expect(bom2.personas[0]).toMatchObject({ origen: 'APRENDIDO', usuario_id: ulloa.id });

    // Otra tarea del mismo equipo: se sugiere la máquina aprendida para el equipo, pero se marca para revisión.
    const tres = (await analizar('BOMBA 1209 CAMBIO DE EMPAQUETADURA')).p;
    const bom3 = tres.lineas.find((l: { descripcion: string }) => l.descripcion.startsWith('BOMBA'));
    expect(bom3).toMatchObject({ maquina_id: k77.id, origen_maquina: 'APRENDIDO_EQUIPO' });
    expect(bom3.revisar.join(' ')).toMatch(/cartas anteriores/);

    // Lo aprendido se puede revisar y olvidar (sin borrar: queda en la auditoría).
    const con = (await sup.c.get('/api/programas/conocimiento')).json();
    const eq = con.find((c: { tipo: string; clave: string }) => c.tipo === 'EQUIPO' && c.clave === 'PPREPARACION PASTA');
    expect(eq).toMatchObject({ maquina: 'Kestrel 77', contexto: expect.stringContaining('Kestrel 78') });
    expect(con.find((c: { tipo: string }) => c.tipo === 'PERSONA')).toMatchObject({ clave: 'P ULLOA', usuario: 'Felipe Ulloa Soto' });
    expect(con.find((c: { tipo: string; clave: string }) => c.tipo === 'EQUIPO' && c.clave === 'MOLDEADORA')).toBeUndefined();
    expect((await op.c.post(`/api/programas/conocimiento/${eq.id}/olvidar`, {})).statusCode).toBe(403);
    expect((await sup.c.post(`/api/programas/conocimiento/${eq.id}/olvidar`, {})).statusCode).toBe(200);
    const cuatro = (await analizar('BOMBA 1209 CAMBIO DE EMPAQUETADURA')).p;
    expect(cuatro.lineas.find((l: { descripcion: string }) => l.descripcion.startsWith('BOMBA'))).toMatchObject({ maquina_id: null });
    expect((await app.db.selectFrom('carta_conocimiento').select('activo').where('id', '=', eq.id).executeTakeFirstOrThrow()).activo).toBe(false);
  });
});
