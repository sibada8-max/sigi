import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp, PASS, METODOLOGIA_OK } from './ayudas';
import { procesarAlertas } from '../src/modules/notificaciones/servicio';

let app: FastifyInstance;
let admin: Cliente;
let n = 0;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

const tipo = async (codigo: string) => (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', codigo).executeTakeFirstOrThrow()).id;
const cred = { password: PASS };

/** Planta con una máquina, un operador, dos técnicos eléctricos, un mecánico, un supervisor y un prevencionista. */
async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `MT${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `TPM-${n}`, nombre: `TPM ${n}` })).json();
  const alc = [{ planta_id: e.planta.id }];
  const op = await clienteCon(app, ['OPERADOR'], { alcances: alc });
  const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const tec2 = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const mec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
  const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const prev = await clienteCon(app, ['PREVENCIONISTA']);
  const r = await admin.post('/api/admin/responsabilidades', { usuario_id: sup.id, tipo: 'SUPERVISOR_ELECTRICO', planta_id: e.planta.id });
  expect(r.statusCode).toBe(201);
  return { ...e, maquina, op, tec, tec2, mec, sup, prev };
}

async function notificar(x: Awaited<ReturnType<typeof escenario>>, extra: Record<string, unknown> = {}) {
  const r = await x.op.c.post('/api/fallas', { maquina_id: x.maquina.id, tipo_detencion_id: await tipo('F-ELEC'), descripcion: 'Motor no arranca',
    prioridad: 'ALTA', estado_maquina: 'DETENIDA', ...extra });
  expect(r.statusCode).toBe(201);
  return r.json().solicitud.id as string;
}
const destinatarios = async (solicitudId: string) => (await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as n', 'n.id', 'nd.notificacion_id')
  .select(['nd.usuario_id', 'n.tipo', 'nd.motivo', 'nd.reconocida_en']).where('n.solicitud_id', '=', solicitudId).execute());
const estado = async (id: string) => (await app.db.selectFrom('solicitud_mantenimiento').select(['estado', 'cerrada_en']).where('id', '=', id).executeTakeFirstOrThrow());

/** Lleva una solicitud desde el reporte hasta "Trabajo en ejecución". */
async function hastaEjecucion(x: Awaited<ReturnType<typeof escenario>>, id: string) {
  expect((await x.tec.c.post(`/api/solicitudes/${id}/aceptar`)).statusCode).toBe(200);
  expect((await x.tec.c.post(`/api/solicitudes/${id}/en-camino`)).statusCode).toBe(200);
  expect((await x.tec.c.post(`/api/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: x.maquina.id, confirma_ubicacion: true })).statusCode).toBe(200);
  expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'DIAGNOSTICO' })).statusCode).toBe(200);
  await conLoto(x, id);
}

/** Bloqueos LOTO completos: inicio, término con llaves en la caja y firma de prevención (deja el trabajo en ejecución). */
async function conLoto(x: Awaited<ReturnType<typeof escenario>>, id: string) {
  expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/iniciar`, {})).statusCode).toBe(201);
  expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/terminar`, { candados: 'C-1', candado_personal: 'CP-C-1', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK })).statusCode).toBe(200);
  expect((await x.prev.c.post(`/api/solicitudes/${id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
}

const permisoDe = async (id: string) => (await app.db.selectFrom('permiso_loto').select('id').where('solicitud_id', '=', id).orderBy('iniciado_en', 'desc').executeTakeFirstOrThrow()).id;
/** El supervisor pone su candado en las argollas de la caja departamental (primero en poner). */
async function supervisorPone(x: Awaited<ReturnType<typeof escenario>>, id: string) {
  expect((await x.sup.c.post(`/api/loto/${await permisoDe(id)}/candado-supervisor`, { candado: 'SUP-1' })).statusCode).toBe(201);
}
/** El supervisor retira su candado al final (último en sacar): cierra el permiso. */
async function supervisorRetira(x: Awaited<ReturnType<typeof escenario>>, id: string) {
  const r = await x.sup.c.post(`/api/loto/${await permisoDe(id)}/candados/retirar`, { credencial: cred, confirma_retiro: true });
  expect(r.statusCode).toBe(200);
  return r.json();
}

const finalizar = (c: Cliente, id: string, extra: Record<string, unknown> = {}) => c.post(`/api/solicitudes/${id}/finalizar`, {
  credencial: cred, diagnostico: 'Contactor quemado', causa: 'Desgaste', trabajo_realizado: 'Reemplazo de contactor', estado_final: 'REPARADA', ...extra });

describe('Alertas a técnicos (5.3 y 6.2)', () => {
  it('una falla eléctrica alerta solo a técnicos eléctricos con alcance y avisa al supervisor', async () => {
    const x = await escenario();
    const id = await notificar(x);
    const d = await destinatarios(id);
    const alertados = d.filter((z) => z.motivo === 'ESPECIALIDAD').map((z) => z.usuario_id);
    expect(alertados).toEqual(expect.arrayContaining([x.tec.id, x.tec2.id]));
    expect(alertados).not.toContain(x.mec.id);
    expect(d.some((z) => z.usuario_id === x.sup.id)).toBe(true);
    expect((await estado(id)).estado).toBe('TECNICO_NOTIFICADO');
    const lista = (await x.tec.c.get('/api/notificaciones')).json();
    expect(lista.notificaciones[0].alerta_activa).toBe(true);
    expect(lista.notificaciones[0].titulo).toContain(x.maquina.nombre);
  });

  it('se repite hasta que se reconoce y escala al supervisor si nadie responde', async () => {
    const x = await escenario();
    const id = await notificar(x, { prioridad: 'CRITICA' });
    // Simula el paso del tiempo retrocediendo la hora de envío (la política crítica escala a los 120 s).
    await sql`UPDATE notificacion SET creada_en = creada_en - interval '3 minutes' WHERE solicitud_id = ${id}`.execute(app.db);
    await sql`UPDATE notificacion_destinatario SET enviada_en = enviada_en - interval '3 minutes' WHERE notificacion_id IN (SELECT id FROM notificacion WHERE solicitud_id = ${id})`.execute(app.db);
    const r = await procesarAlertas(app.db, app.config);
    expect(r.repeticiones).toBeGreaterThanOrEqual(2);
    expect(r.escaladas).toBeGreaterThanOrEqual(1);
    const esc = (await destinatarios(id)).filter((z) => z.tipo === 'SIN_RESPUESTA');
    expect(esc.map((z) => z.usuario_id)).toContain(x.sup.id);
    expect((await app.db.selectFrom('evento').select('tipo').where('solicitud_id', '=', id).execute()).map((e) => e.tipo)).toContain('SOLICITUD_ESCALADA');
    // No se escala dos veces.
    expect((await procesarAlertas(app.db, app.config)).escaladas).toBe(0);
    // Al reconocer, la alerta deja de estar activa para todos.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/reconocer`)).statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('SOLICITUD_RECONOCIDA');
    expect((await x.tec2.c.get('/api/notificaciones?solo_pendientes=true')).json().notificaciones).toHaveLength(0);
  });

  it('estilo WhatsApp: lo que falta reconocer va arriba y lo reconocido queda abajo (✓), aunque sea más nuevo', async () => {
    const x = await escenario();
    const otra = (await admin.post('/api/admin/maquinas', { area_id: x.area.id, codigo: `TPM-${n}-B`, nombre: `TPM ${n} B` })).json();
    const pendiente = await notificar(x);
    const reconocida = await notificar(x, { maquina_id: otra.id });
    expect((await x.tec.c.post(`/api/solicitudes/${reconocida}/reconocer`)).statusCode).toBe(200);
    const lista = (await x.tec.c.get('/api/notificaciones')).json().notificaciones as { solicitud_id: string; reconocida_en: string | null; lista: boolean }[];
    const iPend = lista.findIndex((z) => z.solicitud_id === pendiente);
    const iRec = lista.findIndex((z) => z.solicitud_id === reconocida);
    expect(iPend).toBeGreaterThanOrEqual(0);
    expect(iRec).toBeGreaterThan(iPend);
    expect(lista[iRec]!.reconocida_en).not.toBeNull();
    expect(lista[iRec]!.lista).toBe(false); // reconocida, pero el trabajo sigue en curso: un solo visto
  });

  it('rechazar con motivo detiene su alerta; derivar alerta a la otra especialidad', async () => {
    const x = await escenario();
    const id = await notificar(x);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/rechazar`, { motivo: '' })).statusCode).toBe(400);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/rechazar`, { motivo: 'Estoy en otra intervención crítica' })).statusCode).toBe(200);
    expect((await x.tec2.c.get('/api/notificaciones?solo_pendientes=true')).json().notificaciones).toHaveLength(0);
    const mec = (await app.db.selectFrom('especialidad').select('id').where('codigo', '=', 'MEC').executeTakeFirstOrThrow()).id;
    expect((await x.tec.c.post(`/api/solicitudes/${id}/derivar`, { especialidad_id: mec, motivo: 'Es un rodamiento, no eléctrico' })).statusCode).toBe(200);
    expect((await x.mec.c.get('/api/notificaciones?solo_pendientes=true')).json().notificaciones.length).toBe(1);
    expect((await x.tec.c.get('/api/notificaciones?solo_pendientes=true')).json().notificaciones).toHaveLength(0);
    expect((await estado(id)).estado).toBe('TECNICO_NOTIFICADO');
  });
});

describe('Intervención del técnico (6.3 a 6.5) y puesta en marcha', () => {
  it('flujo completo con tiempos separados, repuestos y cierre de la detención solo con la puesta en marcha', async () => {
    const x = await escenario();
    const id = await notificar(x);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: x.maquina.id, confirma_ubicacion: true })).statusCode).toBe(403);
    await x.tec.c.post(`/api/solicitudes/${id}/aceptar`);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/aceptar`)).json().error.codigo).toBe('YA_ASIGNADA');
    // La llegada exige identificarse de nuevo.
    const mala = await x.tec.c.post(`/api/solicitudes/${id}/llegada`, { credencial: { password: 'incorrecta-123' }, maquina_id: x.maquina.id, confirma_ubicacion: true });
    expect(mala.statusCode).toBe(401);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: x.maquina.id, confirma_ubicacion: true })).statusCode).toBe(200);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'DIAGNOSTICO' })).statusCode).toBe(200);
    // Una espera sin motivo se rechaza (16.2).
    expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'ESPERA_REPUESTOS' })).statusCode).toBe(400);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'ESPERA_REPUESTOS', motivo: 'Contactor en bodega central' })).statusCode).toBe(200);
    await sql`SELECT pg_sleep(0.3)`.execute(app.db);
    // El LOTO es obligatorio: sin permiso firmado no se puede pasar a ejecución.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'TRABAJO_EN_EJECUCION' })).json().error.codigo).toBe('LOTO_REQUERIDO');
    await conLoto(x, id);
    await sql`SELECT pg_sleep(0.2)`.execute(app.db);
    const rep = (await admin.post('/api/admin/repuestos', { codigo: `CT-${n}`, nombre: 'Contactor 25A', unidad: 'unidad' })).json();
    // En fallas el candado del supervisor no se exige (decisión de Luis Sibada), pero si lo pone rige "último en sacar".
    await supervisorPone(x, id);
    const antes = await x.sup.c.post(`/api/loto/${await permisoDe(id)}/candados/retirar`, { credencial: cred, confirma_retiro: true });
    expect(antes.json().error.codigo).toBe('SUPERVISOR_ULTIMO');
    const fin = await finalizar(x.tec.c, id, { repuestos: [{ repuesto_id: rep.id, cantidad: 1 }, { descripcion: 'Terminales', cantidad: 4, unidad: 'unidad' }], retiro_candados: true });
    expect(fin.statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('REPARACION_TERMINADA');
    // La reparación terminada NO reanuda producción: la detención sigue abierta.
    const det = async () => (await app.db.selectFrom('falla as f').innerJoin('detencion as d', 'd.id', 'f.detencion_id').select(['d.fin'])
      .innerJoin('solicitud_mantenimiento as s', 's.falla_id', 'f.id').where('s.id', '=', id).executeTakeFirstOrThrow()).fin;
    expect(await det()).toBeNull();
    expect((await x.op.c.post(`/api/solicitudes/${id}/puesta-en-marcha`, {})).json().error.codigo).toBe('ESTADO');
    // Sin el retiro del candado del supervisor la máquina no se entrega.
    expect(fin.json().advertencia).toMatch(/supervisor/);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/entregar`, { credencial: cred })).json().error.codigo).toBe('CANDADOS_EN_CAJA');
    expect((await supervisorRetira(x, id)).permiso_cerrado).toBe(true);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/entregar`, { credencial: cred })).statusCode).toBe(200);
    const pm = await x.op.c.post(`/api/solicitudes/${id}/puesta-en-marcha`, { observaciones: 'Produciendo normal' });
    expect(pm.statusCode).toBe(200);
    expect(pm.json().detencion_cerrada).toMatch(/^DET-/);
    expect(await det()).not.toBeNull();
    const s = await estado(id);
    expect(s.estado).toBe('SOLICITUD_CERRADA');
    expect(s.cerrada_en).not.toBeNull();
    // Estilo WhatsApp: con la solicitud cerrada, sus notificaciones quedan "listas" (✓✓).
    const mias = (await x.tec.c.get('/api/notificaciones')).json().notificaciones.filter((z: { solicitud_id: string }) => z.solicitud_id === id);
    expect(mias.length).toBeGreaterThan(0);
    expect(mias.every((z: { lista: boolean }) => z.lista)).toBe(true);

    const detalle = (await x.tec.c.get(`/api/solicitudes/${id}`)).json();
    expect(detalle.tiempos.ESPERA).toBeGreaterThanOrEqual(0);
    expect(detalle.tiempos.REPARACION).toBeGreaterThanOrEqual(0);
    expect(detalle.repuestos).toHaveLength(2);
    expect(detalle.tramos.map((t: { estado: string }) => t.estado)).toEqual(['FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'TECNICO_ASIGNADO', 'TECNICO_EN_LUGAR',
      'DIAGNOSTICO', 'ESPERA_REPUESTOS', 'ESPERA_BLOQUEO', 'TRABAJO_EN_EJECUCION', 'REPARACION_TERMINADA', 'PENDIENTE_PUESTA_EN_MARCHA', 'MAQUINA_OPERATIVA']);
    expect(detalle.tramos.find((t: { estado: string }) => t.estado === 'ESPERA_REPUESTOS').motivo).toBe('Contactor en bodega central');
    // La espera no se suma a la reparación efectiva: tramos separados y sin solaparse.
    const tramos = await app.db.selectFrom('solicitud_tramo').select(['estado', 'inicio', 'fin']).where('solicitud_id', '=', id).orderBy('inicio').execute();
    for (let i = 1; i < tramos.length; i++) expect(new Date(tramos[i]!.inicio).getTime()).toBeGreaterThanOrEqual(new Date(tramos[i - 1]!.fin!).getTime());
    // Eventos con estado anterior y nuevo.
    const ev = await app.db.selectFrom('evento').select(['tipo', 'estado_anterior', 'estado_nuevo']).where('solicitud_id', '=', id).where('tipo', '=', 'SOLICITUD_ESTADO').execute();
    expect(ev.length).toBeGreaterThanOrEqual(9);
    // Acciones sobre una solicitud cerrada se rechazan.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'DIAGNOSTICO' })).json().error.codigo).toBe('SOLICITUD_CERRADA');
  });

  it('los tramos no se pueden alterar ni saltar transiciones directamente en la base', async () => {
    const x = await escenario();
    const id = await notificar(x);
    await expect(sql`UPDATE solicitud_mantenimiento SET estado = 'SOLICITUD_CERRADA' WHERE id = ${id}`.execute(app.db)).rejects.toThrow(/Transición no permitida/);
    await expect(sql`UPDATE solicitud_tramo SET inicio = inicio - interval '1 hour' WHERE solicitud_id = ${id}`.execute(app.db)).rejects.toThrow();
    await expect(sql`DELETE FROM solicitud_tramo WHERE solicitud_id = ${id}`.execute(app.db)).rejects.toThrow();
  });

  it('apoyo: otro técnico se suma y debe finalizar su parte antes del cierre; PIN válido como identificación', async () => {
    const x = await escenario();
    const id = await notificar(x);
    await hastaEjecucion(x, id);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/unirse`)).json().error.codigo).toBe('SIN_APOYO');
    expect((await x.tec.c.post(`/api/solicitudes/${id}/apoyo`, { motivo: 'Se necesita una persona más para levantar el motor' })).statusCode).toBe(200);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/unirse`)).statusCode).toBe(200);
    // PIN: trivial rechazado, válido aceptado como identificación.
    expect((await x.tec2.c.post('/api/auth/pin', { password: PASS, pin: '1234' })).statusCode).toBe(400);
    expect((await x.tec2.c.post('/api/auth/pin', { password: PASS, pin: '4815' })).statusCode).toBe(200);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/llegada`, { credencial: { pin: '4815' }, maquina_id: x.maquina.id, confirma_ubicacion: true })).statusCode).toBe(200);
    expect((await finalizar(x.tec.c, id)).json().error.codigo).toBe('APOYOS_ABIERTOS');
    expect((await finalizar(x.tec2.c, id, { credencial: { pin: '4815' } })).statusCode).toBe(200);
    expect((await finalizar(x.tec.c, id, { retiro_candados: true })).statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('REPARACION_TERMINADA');
  });

  it('el panel del técnico muestra pendientes de su especialidad y sus intervenciones', async () => {
    const x = await escenario();
    const id = await notificar(x);
    const p1 = (await x.tec.c.get('/api/mantenimiento/panel')).json();
    expect(p1.pendientes.map((s: { id: string }) => s.id)).toContain(id);
    expect((await x.mec.c.get('/api/mantenimiento/panel')).json().pendientes.map((s: { id: string }) => s.id)).not.toContain(id);
    await x.tec.c.post(`/api/solicitudes/${id}/aceptar`);
    const p2 = (await x.tec.c.get('/api/mantenimiento/panel')).json();
    expect(p2.mias.map((s: { id: string }) => s.id)).toContain(id);
    expect(p2.pendientes.map((s: { id: string }) => s.id)).not.toContain(id);
    expect((await x.op.c.get('/api/mantenimiento/panel')).statusCode).toBe(403);
  });
});

describe('Permiso LOTO por trabajo (flujo definido por el cliente)', () => {
  it('inicio de bloqueos avisa a prevención; sin firma no hay trabajo; la firma inicia el trabajo y avisa a los ejecutores', async () => {
    const x = await escenario();
    const id = await notificar(x);
    await x.tec.c.post(`/api/solicitudes/${id}/aceptar`);
    await x.tec.c.post(`/api/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: x.maquina.id, confirma_ubicacion: true });
    const ini = await x.tec.c.post(`/api/solicitudes/${id}/loto/iniciar`, { observaciones: 'Tablero TG-3' });
    expect(ini.statusCode).toBe(201);
    expect(ini.json().codigo).toMatch(/^LOTO-/);
    expect((await estado(id)).estado).toBe('ESPERA_BLOQUEO');
    // Prevención recibe el aviso apenas comienzan los bloqueos.
    const avisoPrev = (await destinatarios(id)).find((d) => d.usuario_id === x.prev.id && d.tipo === 'SOLICITUD_BLOQUEO');
    expect(avisoPrev).toBeDefined();
    // Sin firma, el técnico no puede pasar a ejecución, ni por la API ni directamente en la base.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'TRABAJO_EN_EJECUCION' })).json().error.codigo).toBe('LOTO_PENDIENTE');
    await expect(sql`UPDATE solicitud_mantenimiento SET estado = 'TRABAJO_EN_EJECUCION' WHERE id = ${id}`.execute(app.db)).rejects.toThrow(/firma del permiso LOTO/);
    expect((await x.prev.c.post(`/api/solicitudes/${id}/loto/en-camino`)).statusCode).toBe(200);
    // No se puede firmar antes de que terminen los bloqueos.
    const firma = { credencial: cred, bloqueos_revisados: true };
    expect((await x.prev.c.post(`/api/solicitudes/${id}/loto/firmar`, firma)).json().error.codigo).toBe('BLOQUEOS_EN_CURSO');
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/terminar`, { candados: 'C-12, C-13', llaves_en_caja: false })).statusCode).toBe(400);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/terminar`, { candados: 'C-12, C-13', candado_personal: 'CP-C-12, C-13', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK })).statusCode).toBe(200);
    // El técnico (sin permiso loto.autorizar) no puede firmar; el administrador tampoco.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/firmar`, firma)).statusCode).toBe(403);
    expect((await admin.post(`/api/solicitudes/${id}/loto/firmar`, firma)).statusCode).toBe(403);
    // Corrección pedida por prevención: vuelve a "en curso".
    expect((await x.prev.c.post(`/api/solicitudes/${id}/loto/rechazar`, { motivo: 'Falta candado en válvula neumática' })).statusCode).toBe(200);
    expect((await x.prev.c.post(`/api/solicitudes/${id}/loto/firmar`, firma)).json().error.codigo).toBe('BLOQUEOS_EN_CURSO');
    await x.tec.c.post(`/api/solicitudes/${id}/loto/terminar`, { candados: 'C-12, C-13, C-14', candado_personal: 'CP-C-12, C-13, C-14', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK });
    // Quien no es supervisor no pone el candado de supervisor (en fallas no se exige para la firma).
    expect((await x.tec2.c.post(`/api/loto/${await permisoDe(id)}/candado-supervisor`, { candado: 'X' })).statusCode).toBe(403);
    const ok = await x.prev.c.post(`/api/solicitudes/${id}/loto/firmar`, firma);
    expect(ok.statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('TRABAJO_EN_EJECUCION');
    const autorizados = (await destinatarios(id)).filter((d) => d.tipo === 'TRABAJO_AUTORIZADO').map((d) => d.usuario_id);
    expect(autorizados).toContain(x.tec.id);
    // El permiso firmado no se altera.
    await expect(sql`UPDATE permiso_loto SET candados = 'otro' WHERE solicitud_id = ${id}`.execute(app.db)).rejects.toThrow();
    // Al finalizar, el técnico declara el retiro de sus candados (el software no los retira).
    expect((await finalizar(x.tec.c, id)).json().error.codigo).toBe('VALIDACION');
    expect((await finalizar(x.tec.c, id, { retiro_candados: true })).statusCode).toBe(200);
    const lp = () => app.db.selectFrom('permiso_loto').select(['retiro_declarado_en', 'firmado_por']).where('solicitud_id', '=', id).executeTakeFirstOrThrow();
    const p = await lp();
    expect(p.retiro_declarado_en).not.toBeNull();
    expect(p.firmado_por).toBe(x.prev.id);
    const ev = (await app.db.selectFrom('evento').select('tipo').where('solicitud_id', '=', id).execute()).map((e) => e.tipo);
    expect(ev).toEqual(expect.arrayContaining(['LOTO_BLOQUEOS_INICIADOS', 'LOTO_PREVENCION_EN_CAMINO', 'LOTO_BLOQUEOS_TERMINADOS', 'LOTO_CORRECCION_SOLICITADA', 'LOTO_FIRMADO', 'LOTO_RETIRO_DECLARADO']));
  });
});

describe('Resuelta al llegar', () => {
  it('el técnico informa y cierra la reparación apenas llega, sin LOTO, cuando no intervino el equipo', async () => {
    const x = await escenario();
    const id = await notificar(x);
    await x.tec.c.post(`/api/solicitudes/${id}/aceptar`);
    expect((await finalizar(x.tec.c, id)).json().error.codigo).toBe('SIN_LLEGADA');
    await x.tec.c.post(`/api/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: x.maquina.id, confirma_ubicacion: true });
    const r = await finalizar(x.tec.c, id, { diagnostico: 'Protección térmica disparada', causa: 'Sobrecarga momentánea', trabajo_realizado: 'Rearme de la protección' });
    expect(r.statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('REPARACION_TERMINADA');
    const tramos = (await x.tec.c.get(`/api/solicitudes/${id}`)).json().tramos.map((t: { estado: string }) => t.estado);
    expect(tramos).toEqual(expect.arrayContaining(['TECNICO_EN_LUGAR', 'DIAGNOSTICO', 'REPARACION_TERMINADA']));
  });
});

describe('Aceptar e iniciar, trabajo finalizado con clave y toma de solicitud', () => {
  it('aceptar e iniciar deja la reparación en curso y "trabajo finalizado" con clave la entrega a producción', async () => {
    const x = await escenario();
    const id = await notificar(x);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/aceptar`, { iniciar: true })).statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('DIAGNOSTICO');
    const llegada = await app.db.selectFrom('evento').select('datos').where('solicitud_id', '=', id).where('tipo', '=', 'TECNICO_LLEGADA').executeTakeFirstOrThrow();
    expect((llegada.datos as { metodo: string }).metodo).toBe('sesion');
    // Intervenir el equipo sigue exigiendo LOTO.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/estado`, { estado: 'TRABAJO_EN_EJECUCION' })).json().error.codigo).toBe('LOTO_REQUERIDO');
    // Terminar exige la clave.
    expect((await finalizar(x.tec.c, id, { credencial: { password: 'incorrecta-123' }, entregar: true })).statusCode).toBe(401);
    expect((await finalizar(x.tec.c, id, { entregar: true })).statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('PENDIENTE_PUESTA_EN_MARCHA');
  });

  it('el técnico de turno toma una solicitud aceptada por alguien que no llegó; la intervención anterior queda registrada', async () => {
    const x = await escenario();
    const id = await notificar(x);
    await x.tec.c.post(`/api/solicitudes/${id}/aceptar`);
    expect((await x.tec2.c.get(`/api/solicitudes/${id}`)).json().responsable_sin_llegar).toBe(true);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/tomar`, { motivo: '' })).statusCode).toBe(400);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/tomar`, { motivo: 'Prueba' })).json().error.codigo).toBe('YA_RESPONSABLE');
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/tomar`, { motivo: 'El responsable no está en planta', iniciar: true })).statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('DIAGNOSTICO');
    const det = (await x.tec2.c.get(`/api/solicitudes/${id}`)).json();
    expect(det.mi_intervencion.rol).toBe('PRINCIPAL');
    const anterior = det.intervenciones.find((i: { tecnico_id: string }) => i.tecnico_id === x.tec.id);
    expect(anterior.reemplazada_en).toBeTruthy();
    expect(anterior.motivo_reemplazo).toBe('El responsable no está en planta');
    // El técnico reemplazado ya no actúa sobre la solicitud y queda avisado.
    expect((await x.tec.c.get(`/api/solicitudes/${id}`)).json().mi_intervencion).toBeNull();
    expect((await finalizar(x.tec.c, id)).json().error.codigo).toBe('NO_PARTICIPA');
    // Con el responsable ya en la máquina no se puede tomar.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/tomar`, { motivo: 'Intento' })).json().error.codigo).toBe('ESTADO');
    expect((await finalizar(x.tec2.c, id)).statusCode).toBe(200);
  });
});

describe('LOTO autoverificado sin prevencionista activo (decisión de planta)', () => {
  const fuera = { autoverificacion_activa: true, prevencion_dias: [], prevencion_desde: '08:30', prevencion_hasta: '17:30' };
  const dentro = { autoverificacion_activa: true, prevencion_dias: [1, 2, 3, 4, 5, 6, 7], prevencion_desde: '00:00', prevencion_hasta: '23:59' };
  const bloqueosListos = async (x: Awaited<ReturnType<typeof escenario>>) => {
    const id = await notificar(x);
    await x.tec.c.post(`/api/solicitudes/${id}/aceptar`);
    await x.tec.c.post(`/api/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: x.maquina.id, confirma_ubicacion: true });
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/iniciar`, {})).statusCode).toBe(201);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/terminar`, { candados: 'C-7', candado_personal: 'CP-C-7', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK })).statusCode).toBe(200);
    return id;
  };
  const auto = { credencial: cred, motivo: 'Turno de noche, sin prevencionista en planta', bloqueos_verificados: true };
  afterAll(async () => { await admin.put('/api/loto/configuracion', { ...fuera, prevencion_dias: [1, 2, 3, 4, 5] }); });

  it('fuera del horario de prevención el técnico autoriza su trabajo, queda marcado y prevención lo revisa después', async () => {
    expect((await admin.put('/api/loto/configuracion', fuera)).statusCode).toBe(200);
    const x = await escenario();
    const id = await bloqueosListos(x);
    expect((await x.tec.c.get(`/api/solicitudes/${id}`)).json().loto[0].autoverificacion_disponible).toBe(true);
    // Exige motivo, confirmación y re-identificación; otro técnico que no participa no puede.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/autoverificar`, { ...auto, motivo: '' })).statusCode).toBe(400);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/autoverificar`, { ...auto, bloqueos_verificados: false })).statusCode).toBe(400);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/autoverificar`, { ...auto, credencial: { password: 'incorrecta-123' } })).statusCode).toBe(401);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/loto/autoverificar`, auto)).json().error.codigo).toBe('NO_PARTICIPA');
    const ok = await x.tec.c.post(`/api/solicitudes/${id}/loto/autoverificar`, auto);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().modo).toBe('AUTOVERIFICADO');
    expect(ok.json().firmado_por).toBe(x.tec.id);
    expect((await estado(id)).estado).toBe('TRABAJO_EN_EJECUCION');
    expect((await destinatarios(id)).some((d) => d.usuario_id === x.prev.id && d.tipo === 'LOTO_AUTOVERIFICADO')).toBe(true);
    await expect(sql`UPDATE permiso_loto SET modo = 'PREVENCION' WHERE solicitud_id = ${id}`.execute(app.db)).rejects.toThrow();
    // Revisión posterior de prevención (una sola vez); el técnico no puede revisarse.
    const lista = (await x.prev.c.get('/api/loto/autoverificados')).json();
    const p = lista.find((l: { solicitud_id: string }) => l.solicitud_id === id);
    expect(p.revisado_en).toBeNull();
    expect((await x.tec.c.post(`/api/loto/${p.id}/revisar`, { resultado: 'CONFORME' })).statusCode).toBe(403);
    expect((await x.prev.c.post(`/api/loto/${p.id}/revisar`, { resultado: 'OBSERVADO' })).statusCode).toBe(400);
    expect((await x.prev.c.post(`/api/loto/${p.id}/revisar`, { resultado: 'OBSERVADO', observaciones: 'Faltó candado en neumática' })).statusCode).toBe(200);
    expect((await x.prev.c.post(`/api/loto/${p.id}/revisar`, { resultado: 'CONFORME' })).json().error.codigo).toBe('YA_REVISADO');
    expect((await finalizar(x.tec.c, id, { retiro_candados: true })).statusCode).toBe(200);
    const ev = (await app.db.selectFrom('evento').select('tipo').where('solicitud_id', '=', id).execute()).map((e) => e.tipo);
    expect(ev).toEqual(expect.arrayContaining(['LOTO_AUTOVERIFICADO', 'LOTO_REVISADO', 'LOTO_RETIRO_DECLARADO']));
  });

  it('con prevención activa en la planta la firma de prevención es obligatoria, sin plazo alternativo', async () => {
    expect((await admin.put('/api/loto/configuracion', dentro)).statusCode).toBe(200);
    const x = await escenario();
    const id = await bloqueosListos(x);
    expect((await x.tec.c.get(`/api/solicitudes/${id}`)).json().loto[0].autoverificacion_disponible).toBe(false);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/autoverificar`, auto)).json().error.codigo).toBe('PREVENCION_ACTIVA');
    // Aunque pase el tiempo, sigue exigiendo prevención.
    await sql`UPDATE permiso_loto SET iniciado_en = now() - interval '2 hours' WHERE solicitud_id = ${id}`.execute(app.db);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/autoverificar`, auto)).json().error.codigo).toBe('PREVENCION_ACTIVA');
    expect((await estado(id)).estado).toBe('ESPERA_BLOQUEO');
  });

  it('se puede desactivar, y solo prevención o el administrador cambian la configuración', async () => {
    const x = await escenario();
    expect((await x.tec.c.put('/api/loto/configuracion', fuera)).statusCode).toBe(403);
    expect((await x.prev.c.put('/api/loto/configuracion', { ...fuera, autoverificacion_activa: false })).statusCode).toBe(200);
    const id = await bloqueosListos(x);
    expect((await x.tec.c.post(`/api/solicitudes/${id}/loto/autoverificar`, auto)).json().error.codigo).toBe('AUTOVERIFICACION_DESACTIVADA');
    expect((await admin.put('/api/loto/configuracion', { ...fuera, prevencion_desde: '18:00', prevencion_hasta: '08:00' })).statusCode).toBe(400);
  });
});

describe('Configuración y estructura', () => {
  it('política de alertas configurable solo con permiso', async () => {
    const x = await escenario();
    const pol = (await admin.get('/api/admin/politica-alertas')).json();
    expect(pol).toHaveLength(4);
    const nuevas = pol.map((p: Record<string, unknown>) => ({ ...p, repetir_seg: 45 }));
    expect((await admin.put('/api/admin/politica-alertas', { politicas: nuevas })).statusCode).toBe(200);
    expect((await x.tec.c.put('/api/admin/politica-alertas', { politicas: nuevas })).statusCode).toBe(403);
    expect((await admin.put('/api/admin/politica-alertas', { politicas: nuevas.map((p: Record<string, unknown>) => ({ ...p, repetir_seg: 1 })) })).statusCode).toBe(400);
  });

  it('mueve varias máquinas a otra nave en una sola operación y lo registra', async () => {
    const e = await crearEstructura(admin, `MV${++n}`);
    const nave2 = (await admin.post('/api/admin/naves', { planta_id: e.planta.id, codigo: 'N2', nombre: 'Nave 2' })).json();
    const area2 = (await admin.post('/api/admin/areas', { nave_id: nave2.id, codigo: 'A2', nombre: 'Área 2' })).json();
    const ids = [];
    for (const k of [1, 2, 3]) ids.push((await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `M-${k}`, nombre: `M ${k}` })).json().id);
    const r = await admin.post('/api/admin/maquinas/mover', { maquina_ids: ids, area_id: area2.id });
    expect(r.json().movidas).toBe(3);
    const areas = await app.db.selectFrom('maquina').select('area_id').where('id', 'in', ids).execute();
    expect(areas.every((a) => a.area_id === area2.id)).toBe(true);
    expect((await app.db.selectFrom('evento').select('id').where('tipo', '=', 'MAQUINA_REUBICADA').where('entidad_id', 'in', ids).execute()).length).toBe(3);
    const otra = await crearEstructura(admin, `MV${++n}`);
    expect((await admin.post('/api/admin/maquinas/mover', { maquina_ids: ids, area_id: otra.area.id })).statusCode).toBe(400);
  });
});
