import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp } from './ayudas';
import { parecidas, prepararGrupos, singular, terminosDeTexto } from '../src/modules/recurrencia/palabras';

let app: FastifyInstance;
let admin: Cliente;
let n = 0;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

const tipo = async (codigo: string) => (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', codigo).executeTakeFirstOrThrow()).id;

/** Máquina, operador, supervisor de electrocontrol y supervisor mecánico con alcance en la planta. */
async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `RC${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `TPM-${n}`, nombre: `TPM ${n}` })).json();
  const alcance = [{ planta_id: e.planta.id }];
  const op = await clienteCon(app, ['OPERADOR'], { alcances: alcance });
  const supElec = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alcance, especialidad: 'ELEC' });
  const supMec = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alcance, especialidad: 'MEC' });
  return { ...e, maquina, op: op.c, supElec, supMec };
}

/** Falla con la máquina operando restringida (cada reporte es una repetición distinta, no la misma detención). */
const reportar = async (c: Cliente, maquina_id: string, descripcion: string, codigoTipo = 'F-ELEC') =>
  c.post('/api/fallas', { maquina_id, tipo_detencion_id: await tipo(codigoTipo), descripcion, prioridad: 'MEDIA', estado_maquina: 'OPERANDO_RESTRINGIDA' });

const avisosDe = async (usuarioId: string) =>
  app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as n', 'n.id', 'nd.notificacion_id')
    .select(['n.titulo', 'n.cuerpo', 'n.falla_recurrente_id']).where('nd.usuario_id', '=', usuarioId).where('n.tipo', '=', 'FALLA_RECURRENTE').execute();

describe('Asociación de palabras', () => {
  const grupos = prepararGrupos([
    { id: 'cal', nombre: 'Calefactor', palabras: ['calefactor', 'resistencia', 'calefacción'] },
    { id: 'ter', nombre: 'Termocupla', palabras: ['termocupla', 'sensor temperatura'] },
  ]);
  const claves = (t: string, ign: string[] = []) => terminosDeTexto(t, grupos, ign).map((x) => x.clave);

  it('reconoce la misma pieza escrita de distintas formas', () => {
    expect(claves('Falla de calefactor')).toEqual(['g:cal']);
    expect(claves('calefactor dañado')).toEqual(['g:cal']);
    expect(claves('CALEFACTORES MALOS')).toEqual(['g:cal']);
    expect(claves('Resistencia quemada, no calienta')).toEqual(['g:cal', 'calienta']);
    expect(claves('calefator no funciona')).toEqual(['g:cal']); // error de tipeo
    expect(claves('Sensor de temperatura con falla')).toContain('g:ter');
  });

  it('ignora las palabras genéricas y las del nombre de la máquina', () => {
    expect(claves('Falla eléctrica, máquina detenida, no funciona')).toEqual([]);
    expect(claves('Hartmann 2 cadena suelta', ['Hartmann', '2'])).toEqual(['cadena']);
  });

  it('singular, raíz común y tipeo', () => {
    expect(singular('sensores')).toBe('sensor');
    expect(singular('fusibles')).toBe('fusible');
    expect(singular('bombas')).toBe('bomba');
    expect(parecidas('calefactor', 'calefaccion')).toBe(true);
    expect(parecidas('rodamiento', 'rodamineto')).toBe(true);
    expect(parecidas('motor', 'rotor')).toBe(false);
    expect(parecidas('electrovalvula', 'electrico')).toBe(false);
  });
});

describe('Fallas recurrentes (v0.14.0)', () => {
  it('a la sexta falla parecida en 3 días avisa al supervisor eléctrico (no al mecánico)', async () => {
    const s = await escenario();
    const textos = ['Falla de calefactor', 'calefactor dañado', 'Calefactores no calientan', 'Resistencia del calefactor quemada', 'calefator malo'];
    for (const t of textos) {
      const r = await reportar(s.op, s.maquina.id, t);
      expect(r.statusCode).toBe(201);
      expect(r.json().recurrencia.creados).toEqual([]);
    }
    // Otra falla distinta no suma.
    await reportar(s.op, s.maquina.id, 'Sensor inductivo no detecta');
    expect(await avisosDe(s.supElec.id)).toHaveLength(0);

    const sexta = await reportar(s.op, s.maquina.id, 'otra vez falla calefactor zona 2');
    expect(sexta.json().recurrencia.creados).toHaveLength(1);
    const avisos = await avisosDe(s.supElec.id);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.titulo).toContain('Calefactor');
    expect(avisos[0]!.cuerpo).toContain('6 veces');
    expect(await avisosDe(s.supMec.id)).toHaveLength(0);

    const det = (await s.supElec.c.get(`/api/fallas-recurrentes/${avisos[0]!.falla_recurrente_id}`)).json();
    expect(det.estado).toBe('ABIERTA');
    expect(det.cantidad).toBe(6);
    expect(det.fallas).toHaveLength(6);
    expect(det.palabras).toEqual(expect.arrayContaining(['calefactor', 'resistencia']));

    // La séptima se suma al mismo aviso, sin volver a notificar.
    const septima = await reportar(s.op, s.maquina.id, 'calefactor');
    expect(septima.json().recurrencia.actualizados).toEqual([det.id]);
    expect((await s.supElec.c.get(`/api/fallas-recurrentes/${det.id}`)).json().cantidad).toBe(7);
    expect(await avisosDe(s.supElec.id)).toHaveLength(1);
  });

  it('las fallas mecánicas avisan al supervisor mecánico', async () => {
    const s = await escenario();
    for (let i = 0; i < 6; i++) await reportar(s.op, s.maquina.id, i % 2 ? 'rodamiento con ruido' : 'falla en rodamientos', 'F-MEC');
    expect(await avisosDe(s.supMec.id)).toHaveLength(1);
    expect(await avisosDe(s.supElec.id)).toHaveLength(0);
  });

  it('no cuenta los reportes fuera de la ventana, ni los de otra especialidad, ni los de una misma detención', async () => {
    const s = await escenario();
    // 3 reportes de hace 4 días (fuera de la ventana de 72 h).
    for (let i = 0; i < 3; i++) await reportar(s.op, s.maquina.id, 'falla de calefactor');
    await sql`ALTER TABLE falla DISABLE TRIGGER falla_inmutable`.execute(app.db);
    await sql`UPDATE falla SET reportado_en = now() - interval '4 days' WHERE maquina_id = ${s.maquina.id}`.execute(app.db);
    await sql`ALTER TABLE falla ENABLE TRIGGER falla_inmutable`.execute(app.db);
    // 2 mecánicas con la misma palabra (otra especialidad).
    for (let i = 0; i < 2; i++) await reportar(s.op, s.maquina.id, 'calefactor', 'F-MEC');
    // 3 reportes de la misma detención cuentan una vez.
    for (let i = 0; i < 3; i++) {
      await s.op.post('/api/fallas', { maquina_id: s.maquina.id, tipo_detencion_id: await tipo('F-ELEC'), descripcion: 'calefactor', prioridad: 'MEDIA', estado_maquina: 'DETENIDA' });
    }
    for (let i = 0; i < 4; i++) await reportar(s.op, s.maquina.id, 'calefactor dañado');
    // Dentro de la ventana y eléctricas: 1 (detención) + 4 = 5 → no supera 5.
    expect(await avisosDe(s.supElec.id)).toHaveLength(0);
    const r = await reportar(s.op, s.maquina.id, 'calefactor');
    expect(r.json().recurrencia.creados).toHaveLength(1);
  });

  it('el supervisor revisa, lleva a la carta Gantt con una orden y cierra; después se cuenta desde cero', async () => {
    const s = await escenario();
    for (let i = 0; i < 6; i++) await reportar(s.op, s.maquina.id, 'Termocupla marca mal');
    const id = (await avisosDe(s.supElec.id))[0]!.falla_recurrente_id!;
    const sup = s.supElec.c;

    // El operador no ve la lista; el supervisor de turno solo la consulta.
    expect((await s.op.get('/api/fallas-recurrentes')).statusCode).toBe(403);
    const turno = await clienteCon(app, ['SUPERVISOR_TURNO'], { alcances: [{ planta_id: s.planta.id }] });
    expect((await turno.c.get('/api/fallas-recurrentes')).json().map((x: { id: string }) => x.id)).toContain(id);
    expect((await turno.c.post(`/api/fallas-recurrentes/${id}/revisar`, { nota: 'x revisar' })).statusCode).toBe(403);

    expect((await sup.post(`/api/fallas-recurrentes/${id}/revisar`, { nota: 'Medir termocupla y cableado' })).json().estado).toBe('EN_REVISION');
    const prg = (await sup.post('/api/programas', { titulo: 'Detención TPM', fecha: '2027-01-10' })).json();
    const orden = await sup.post('/api/ordenes', { maquina_id: s.maquina.id, titulo: 'Revisión a fondo termocupla', fecha_programada: '2027-01-10',
      duracion_estimada_min: 120, requiere_loto: true, programa_id: prg.id, falla_recurrente_id: id });
    expect(orden.statusCode).toBe(201);
    const det = (await sup.get(`/api/fallas-recurrentes/${id}`)).json();
    expect(det.estado).toBe('EN_CARTA_GANTT');
    expect(det.orden_codigo).toBe(orden.json().codigo);
    expect(det.programa_codigo).toBe(prg.codigo);

    expect((await sup.post(`/api/fallas-recurrentes/${id}/cerrar`, { motivo: '' })).statusCode).toBe(400);
    expect((await sup.post(`/api/fallas-recurrentes/${id}/cerrar`, { motivo: 'Se cambió la termocupla' })).json().estado).toBe('CERRADA');
    expect((await sup.post(`/api/fallas-recurrentes/${id}/cerrar`, { motivo: 'de nuevo' })).statusCode).toBe(409);

    // Tras el cierre, una falla más no reabre el aviso: se vuelve a contar desde cero.
    expect((await reportar(s.op, s.maquina.id, 'termocupla')).json().recurrencia).toEqual({ creados: [], actualizados: [] });
    const eventos = await app.db.selectFrom('evento').select('tipo').where('entidad_id', '=', id).execute();
    expect(eventos.map((e) => e.tipo)).toEqual(expect.arrayContaining(['FALLA_RECURRENTE_DETECTADA', 'FALLA_RECURRENTE_EN_REVISION', 'FALLA_RECURRENTE_EN_CARTA_GANTT', 'FALLA_RECURRENTE_CERRADA']));
  });

  it('el supervisor agrega palabras asociadas y cambia el umbral', async () => {
    const s = await escenario();
    const sup = s.supElec.c;
    const conf = (await sup.get('/api/fallas-recurrentes/configuracion')).json();
    expect(conf.repeticiones_permitidas).toBe(5);
    expect(conf.ventana_horas).toBe(72);
    expect(conf.grupos.map((g: { nombre: string }) => g.nombre)).toContain('Calefactor');

    const g = await sup.post('/api/fallas-recurrentes/grupos', { nombre: 'Stacker', palabras: ['stacker', 'apilador'] });
    expect(g.statusCode).toBe(201);
    const probar = (await sup.post('/api/fallas-recurrentes/probar', { texto: 'Apiladores trabados', maquina_id: s.maquina.id })).json();
    expect(probar.terminos).toEqual([{ nombre: 'Stacker', grupo: true, palabras: ['apilador'] }]);

    try {
      expect((await sup.put('/api/fallas-recurrentes/configuracion', { activo: true, ventana_horas: 72, repeticiones_permitidas: 2, palabras_ignoradas: ['cambio formato'] })).statusCode).toBe(200);
      await reportar(s.op, s.maquina.id, 'stacker atascado');
      await reportar(s.op, s.maquina.id, 'apilador no baja');
      expect(await avisosDe(s.supElec.id)).toHaveLength(0);
      expect((await reportar(s.op, s.maquina.id, 'falla en el apilador')).json().recurrencia.creados).toHaveLength(1);
    } finally {
      await sup.put('/api/fallas-recurrentes/configuracion', { activo: true, ventana_horas: 72, repeticiones_permitidas: 5, palabras_ignoradas: [] });
      await sup.post(`/api/fallas-recurrentes/grupos/${g.json().id}/desactivar`);
    }
  });
});
