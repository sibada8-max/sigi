import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp, PASS, METODOLOGIA_OK } from './ayudas';
import { procesarPreventivo } from '../src/modules/preventivo/servicio';

let app: FastifyInstance;
let admin: Cliente;
let n = 0;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

const cred = { password: PASS };
const hoy = async () => (await sql<{ d: string }>`SELECT to_char((now() AT TIME ZONE 'America/Santiago')::date, 'YYYY-MM-DD') AS d`.execute(app.db)).rows[0]!.d;
const sumarDias = (f: string, d: number) => new Date(new Date(`${f}T12:00:00Z`).getTime() + d * 86400000).toISOString().slice(0, 10);

async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `SV${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `H-${n}`, nombre: `Hartmann ${n}` })).json();
  const alc = [{ planta_id: e.planta.id }];
  const op = await clienteCon(app, ['OPERADOR'], { alcances: alc });
  const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const tec2 = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const turno = await clienteCon(app, ['SUPERVISOR_TURNO'], { alcances: alc });
  const prev = await clienteCon(app, ['PREVENCIONISTA']);
  expect((await admin.post('/api/admin/responsabilidades', { usuario_id: sup.id, tipo: 'SUPERVISOR_ELECTRICO', planta_id: e.planta.id })).statusCode).toBe(201);
  return { ...e, maquina, op, tec, tec2, sup, turno, prev };
}
type Esc = Awaited<ReturnType<typeof escenario>>;

async function notificar(x: Esc) {
  const tipo = (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', 'F-ELEC').executeTakeFirstOrThrow()).id;
  const r = await x.op.c.post('/api/fallas', { maquina_id: x.maquina.id, tipo_detencion_id: tipo, descripcion: 'Motor no arranca', prioridad: 'MEDIA', estado_maquina: 'DETENIDA' });
  expect(r.statusCode).toBe(201);
  return r.json().solicitud.id as string;
}
const estado = async (id: string) => (await app.db.selectFrom('solicitud_mantenimiento').select(['estado', 'prioridad']).where('id', '=', id).executeTakeFirstOrThrow());

describe('Panel de supervisión (7)', () => {
  it('muestra máquinas, fallas activas, espera de técnico, detenciones y técnicos disponibles', async () => {
    const x = await escenario();
    const id = await notificar(x);
    const r = await x.turno.c.get('/api/supervision/panel');
    expect(r.statusCode).toBe(200);
    const p = r.json();
    const m = p.maquinas.find((z: { id: string }) => z.id === x.maquina.id);
    expect(m.detencion_categoria).toBe('TECNICA');
    expect(p.pendientes.map((s: { id: string }) => s.id)).toContain(id);
    expect(p.pendientes.find((s: { id: string }) => s.id === id).segundos_espera_tecnico).toBeGreaterThanOrEqual(0);
    expect(p.detenciones.some((d: { maquina_id: string }) => d.maquina_id === x.maquina.id)).toBe(true);
    const t = p.tecnicos.find((z: { id: string }) => z.id === x.tec.id);
    expect(t.disponible).toBe(true);
    // Un operador no ve el panel.
    expect((await x.op.c.get('/api/supervision/panel')).statusCode).toBe(403);
  });
});

describe('Asignación y prioridad por supervisión (8)', () => {
  it('el supervisor asigna, el técnico inicia; se reasigna con motivo solo antes de la llegada', async () => {
    const x = await escenario();
    const id = await notificar(x);
    // El supervisor de turno no asigna (no tiene solicitud.asignar).
    expect((await x.turno.c.post(`/api/solicitudes/${id}/asignar`, { tecnico_id: x.tec.id })).statusCode).toBe(403);
    const cand = (await x.sup.c.get(`/api/solicitudes/${id}/candidatos`)).json();
    expect(cand.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining([x.tec.id, x.tec2.id]));
    expect((await x.sup.c.post(`/api/solicitudes/${id}/asignar`, { tecnico_id: x.op.id })).statusCode).toBe(400);
    expect((await x.sup.c.post(`/api/solicitudes/${id}/asignar`, { tecnico_id: x.tec.id })).statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('TECNICO_ASIGNADO');
    const aviso = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as n', 'n.id', 'nd.notificacion_id')
      .select(['n.requiere_reconocimiento']).where('n.solicitud_id', '=', id).where('nd.usuario_id', '=', x.tec.id).where('n.titulo', 'like', 'Trabajo asignado%').executeTakeFirstOrThrow();
    expect(aviso.requiere_reconocimiento).toBe(true);
    // Reasignar exige motivo.
    expect((await x.sup.c.post(`/api/solicitudes/${id}/asignar`, { tecnico_id: x.tec2.id })).json().error.codigo).toBe('VALIDACION');
    expect((await x.sup.c.post(`/api/solicitudes/${id}/asignar`, { tecnico_id: x.tec2.id, motivo: 'Ana está en otra detención' })).statusCode).toBe(200);
    const intervs = await app.db.selectFrom('intervencion').select(['tecnico_id', 'reemplazada_en', 'asignada_por']).where('solicitud_id', '=', id).execute();
    expect(intervs.find((i) => i.tecnico_id === x.tec.id)!.reemplazada_en).not.toBeNull();
    expect(intervs.find((i) => i.tecnico_id === x.tec2.id)!.asignada_por).toBe(x.sup.id);
    // El asignado inicia su reparación (queda en diagnóstico); ya no se puede reasignar.
    expect((await x.tec.c.post(`/api/solicitudes/${id}/iniciar`)).statusCode).toBe(403);
    expect((await x.tec2.c.post(`/api/solicitudes/${id}/iniciar`)).statusCode).toBe(200);
    expect((await estado(id)).estado).toBe('DIAGNOSTICO');
    expect((await x.sup.c.post(`/api/solicitudes/${id}/asignar`, { tecnico_id: x.tec.id, motivo: 'Prueba' })).json().error.codigo).toBe('YA_LLEGO');
  });

  it('cambia la prioridad con motivo y lo deja en la línea de tiempo', async () => {
    const x = await escenario();
    const id = await notificar(x);
    expect((await x.sup.c.post(`/api/solicitudes/${id}/prioridad`, { prioridad: 'CRITICA', motivo: '' })).statusCode).toBe(400);
    expect((await x.sup.c.post(`/api/solicitudes/${id}/prioridad`, { prioridad: 'CRITICA', motivo: 'Línea principal sin respaldo' })).statusCode).toBe(200);
    expect((await estado(id)).prioridad).toBe('CRITICA');
    const ev = await app.db.selectFrom('evento').select(['datos']).where('solicitud_id', '=', id).where('tipo', '=', 'SOLICITUD_PRIORIDAD').executeTakeFirstOrThrow();
    expect(ev.datos).toMatchObject({ anterior: 'MEDIA', nueva: 'CRITICA' });
  });

  it('el Administrador General no acepta solicitudes de reparación (decisión de planta)', async () => {
    const x = await escenario();
    const id = await notificar(x);
    expect((await admin.post(`/api/solicitudes/${id}/aceptar`)).statusCode).toBe(403);
  });
});

describe('Mantenimiento preventivo (13) con LOTO completo', () => {
  const plan = (x: Esc, extra: Record<string, unknown> = {}) => ({ maquina_id: x.maquina.id, titulo: 'Lubricación moldeadora', especialidad_id: null, responsable_id: x.tec.id,
    frecuencia: 'MENSUAL', intervalo: 1, duracion_estimada_min: 60, requiere_loto: true, aviso_dias: 3, ...extra });

  it('el plan genera su orden; sin firma de prevención no inicia; con LOTO firmado se ejecuta con clave y se genera la siguiente', async () => {
    const x = await escenario();
    const f = await hoy();
    expect((await x.tec.c.post('/api/preventivo/planes', plan(x, { proxima_fecha: f }))).statusCode).toBe(403);
    const r = await x.sup.c.post('/api/preventivo/planes', plan(x, { proxima_fecha: f }));
    expect(r.statusCode).toBe(201);
    expect(r.json().ordenes_generadas).toBe(1);
    const [o] = (await x.tec.c.get(`/api/ordenes?maquina_id=${x.maquina.id}`)).json();
    expect(o.fecha_programada).toBe(f);
    // Requiere LOTO: no se inicia sin permiso.
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/iniciar`)).json().error.codigo).toBe('LOTO_REQUERIDO');
    await expect(app.db.updateTable('orden_trabajo').set({ estado: 'EN_EJECUCION', iniciada_por: x.tec.id, iniciada_en: new Date() }).where('id', '=', o.id).execute()).rejects.toThrow(/LOTO/);
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/loto/iniciar`, {})).statusCode).toBe(201);
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/loto/terminar`, { candados: 'C-31', candado_personal: 'CP-C-31', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK })).statusCode).toBe(200);
    // No hay autoverificación en el preventivo; el ejecutor no firma su permiso.
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/loto/autoverificar`, {})).statusCode).toBe(404);
    const firma = { credencial: cred, bloqueos_revisados: true };
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/loto/firmar`, firma)).statusCode).toBe(403);
    expect((await x.prev.c.get(`/api/ordenes/${o.id}`)).statusCode).toBe(200);
    const lid = (await x.prev.c.get(`/api/ordenes/${o.id}`)).json().loto[0].id;
    // Preventivo: el supervisor pone su candado en la caja antes de la firma (primero en poner).
    expect((await x.prev.c.post(`/api/ordenes/${o.id}/loto/firmar`, firma)).statusCode).toBe(400);
    expect((await x.sup.c.post(`/api/loto/${lid}/candado-supervisor`, { candado: 'SUP-31' })).statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/ordenes/${o.id}/loto/firmar`, firma)).statusCode).toBe(200);
    const det = (await x.tec.c.get(`/api/ordenes/${o.id}`)).json();
    expect(det.estado).toBe('EN_EJECUCION');
    expect(det.loto[0].firmado_por).toBe(x.prev.id);
    // Terminar exige clave y retiro de candados.
    const fin = { credencial: cred, trabajo_realizado: 'Lubricación completa y palanqueo de placas' };
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/terminar`, { ...fin, credencial: { password: 'mala-123456' } })).statusCode).toBe(401);
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/terminar`, fin)).json().error.codigo).toBe('VALIDACION');
    const ok = await x.tec.c.post(`/api/ordenes/${o.id}/terminar`, { ...fin, retiro_candados: true, repuestos: [{ descripcion: 'Grasa EP2', cantidad: 1, unidad: 'kg' }] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().siguiente).toBeTruthy();
    expect((await x.sup.c.post(`/api/loto/${lid}/candados/retirar`, { credencial: cred, confirma_retiro: true })).json().permiso_cerrado).toBe(true);
    const sig = await app.db.selectFrom('orden_trabajo').select(['fecha_programada', 'estado']).where('id', '=', ok.json().siguiente).executeTakeFirstOrThrow();
    expect(sig.estado).toBe('PROGRAMADA');
    expect(sig.fecha_programada > f).toBe(true);
  });

  it('técnico de horario administrativo: no recibe llamados por fallas, ve fallas, llamados y bloqueos, y ejecuta su preventivo con LOTO', async () => {
    const x = await escenario();
    const f = await hoy();
    const adm = await clienteCon(app, ['TECNICO_ELECTRICO_ADM'], { alcances: [{ planta_id: x.planta.id }], especialidad: 'ELEC' });
    const id = await notificar(x);
    // No recibe la alerta de la falla ni puede aceptarla, pero la ve.
    const notifs = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as n', 'n.id', 'nd.notificacion_id')
      .select('n.tipo').where('n.solicitud_id', '=', id).where('nd.usuario_id', '=', adm.id).execute();
    expect(notifs).toHaveLength(0);
    expect((await adm.c.post(`/api/solicitudes/${id}/aceptar`, { iniciar: true })).statusCode).toBe(403);
    expect((await adm.c.get(`/api/solicitudes/${id}`)).statusCode).toBe(200);
    expect((await adm.c.get('/api/mantenimiento/panel')).statusCode).toBe(403);
    // No figura entre los técnicos que atienden fallas, sí entre los que ejecutan órdenes.
    expect((await x.sup.c.get(`/api/solicitudes/${id}/candidatos`)).json().map((t: { id: string }) => t.id)).not.toContain(adm.id);
    expect((await x.sup.c.get(`/api/maquinas/${x.maquina.id}/tecnicos`)).json().map((t: { id: string }) => t.id)).toContain(adm.id);
    // Ejecuta su orden preventiva con el flujo LOTO completo.
    const r = await x.sup.c.post('/api/preventivo/planes', plan(x, { proxima_fecha: f, responsable_id: adm.id }));
    expect(r.statusCode).toBe(201);
    const [o] = (await adm.c.get(`/api/ordenes?maquina_id=${x.maquina.id}&mias=true`)).json();
    expect(o.responsable_id).toBe(adm.id);
    expect((await adm.c.post(`/api/ordenes/${o.id}/loto/iniciar`, {})).statusCode).toBe(201);
    // Los bloqueos los hace y declara el técnico de turno; el ejecutor de horario administrativo pone su candado personal.
    const term = { candados: 'C-50', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK };
    expect((await adm.c.post(`/api/ordenes/${o.id}/loto/terminar`, term)).json().error.codigo).toBe('NO_TURNO');
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/loto/terminar`, term)).statusCode).toBe(200);
    const lid = (await adm.c.get(`/api/ordenes/${o.id}`)).json().loto[0].id;
    expect((await adm.c.post(`/api/loto/${lid}/candados`, { candado: 'CP-C-50' })).statusCode).toBe(201);
    expect((await x.sup.c.post(`/api/loto/${lid}/candado-supervisor`, { candado: 'SUP-50' })).statusCode).toBe(201);
    // Ve los bloqueos activos (solo lectura): no puede firmar ni marcar "en camino".
    expect((await adm.c.get('/api/loto/pendientes')).json().some((p: { orden_id: string }) => p.orden_id === o.id)).toBe(true);
    expect((await adm.c.post(`/api/ordenes/${o.id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(403);
    expect((await x.prev.c.post(`/api/ordenes/${o.id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    const ok = await adm.c.post(`/api/ordenes/${o.id}/terminar`, { credencial: cred, trabajo_realizado: 'Revisión de tablero completa', retiro_candados: true });
    expect(ok.statusCode).toBe(200);
    expect((await x.sup.c.post(`/api/loto/${lid}/candados/retirar`, { credencial: cred, confirma_retiro: true })).json().permiso_cerrado).toBe(true);
  });

  it('una orden sin LOTO se inicia directo; reprogramar una atrasada deja el incumplimiento registrado', async () => {
    const x = await escenario();
    const f = await hoy();
    const r = await x.sup.c.post('/api/preventivo/planes', plan(x, { proxima_fecha: sumarDias(f, -2), requiere_loto: false, titulo: 'Inspección visual', frecuencia: 'SEMANAL' }));
    expect(r.statusCode).toBe(201);
    const [o] = (await x.sup.c.get(`/api/ordenes?maquina_id=${x.maquina.id}`)).json();
    expect(o.dias).toBe(-2);
    // Avisos: atrasada (una sola vez).
    await procesarPreventivo(app.db);
    await procesarPreventivo(app.db);
    const avisos = await app.db.selectFrom('notificacion').select('id').where('orden_id', '=', o.id).where('tipo', '=', 'PREVENTIVO_ATRASADO').execute();
    expect(avisos.length).toBe(1);
    const rep = await x.sup.c.post(`/api/ordenes/${o.id}/reprogramar`, { fecha_programada: sumarDias(f, 1), motivo: 'Máquina en producción prioritaria' });
    expect(rep.statusCode).toBe(200);
    const vieja = await app.db.selectFrom('orden_trabajo').select(['estado', 'motivo_cierre']).where('id', '=', o.id).executeTakeFirstOrThrow();
    expect(vieja.estado).toBe('INCUMPLIDA');
    const nueva = rep.json();
    expect(nueva.reprogramada_desde).toBe(o.id);
    expect((await x.tec.c.post(`/api/ordenes/${nueva.id}/iniciar`)).statusCode).toBe(200);
    expect((await x.tec.c.post(`/api/ordenes/${nueva.id}/terminar`, { credencial: cred, trabajo_realizado: 'Sin novedades' })).statusCode).toBe(200);
    const ind = (await x.sup.c.get(`/api/supervision/indicadores?desde=${sumarDias(f, -7)}&hasta=${sumarDias(f, 7)}`)).json();
    expect(ind.preventivo.incumplidas).toBeGreaterThanOrEqual(1);
    expect(ind.preventivo.ejecutadas).toBeGreaterThanOrEqual(1);
  });

  it('indicadores del día: la falla de hoy aparece en el día, en su hora y dentro del total del mes', async () => {
    const x = await escenario();
    const f = await hoy();
    await notificar(x);
    const r = await x.sup.c.get(`/api/supervision/indicadores/dia?fecha=${sumarDias(f, 5)}`);
    expect(r.statusCode).toBe(200);
    const d = r.json();
    expect(d.fecha).toBe(f); // una fecha futura se limita a hoy
    expect(d.serie).toHaveLength(Number(f.slice(8)));
    expect(d.serie.at(-1).fecha).toBe(f);
    expect(d.dia.fallas).toBeGreaterThanOrEqual(1);
    expect(d.mes.fallas).toBeGreaterThanOrEqual(d.dia.fallas);
    expect(d.por_hora).toHaveLength(24);
    expect(d.por_hora.reduce((a: number, h: { fallas: number }) => a + h.fallas, 0)).toBe(d.dia.fallas);
    const m = d.por_maquina.find((y: { maquina_id: string }) => y.maquina_id === x.maquina.id);
    expect(m.fallas_dia).toBe(1);
    expect(m.fallas_mes).toBe(1);
    expect(m.segundos_mes).toBeGreaterThanOrEqual(m.segundos_dia);
    // Un técnico no ve indicadores.
    expect((await x.tec.c.get('/api/supervision/indicadores/dia')).statusCode).toBe(403);
  });

  it('un plan por horas genera la orden cuando la lectura del horómetro alcanza el intervalo', async () => {
    const x = await escenario();
    expect((await x.tec.c.post('/api/preventivo/lecturas', { maquina_id: x.maquina.id, tipo: 'HORAS', valor: 1000 })).statusCode).toBe(201);
    const r = await x.sup.c.post('/api/preventivo/planes', plan(x, { frecuencia: 'HORAS', intervalo: 500, requiere_loto: false, titulo: 'Cambio de aceite reductor' }));
    expect(r.json().contador_base).toBe('1000.00');
    expect(r.json().ordenes_generadas).toBe(0);
    expect((await x.tec.c.post('/api/preventivo/lecturas', { maquina_id: x.maquina.id, tipo: 'HORAS', valor: 900 })).statusCode).toBe(400);
    const l = await x.tec.c.post('/api/preventivo/lecturas', { maquina_id: x.maquina.id, tipo: 'HORAS', valor: 1510 });
    expect(l.json().ordenes_generadas).toBe(1);
    const [o] = (await x.tec.c.get(`/api/ordenes?maquina_id=${x.maquina.id}`)).json();
    await x.tec.c.post(`/api/ordenes/${o.id}/iniciar`);
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/terminar`, { credencial: cred, trabajo_realizado: 'Cambio de aceite' })).json().error.codigo).toBe('VALIDACION');
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/terminar`, { credencial: cred, trabajo_realizado: 'Cambio de aceite', contador_valor: 1520 })).statusCode).toBe(200);
    const p = await app.db.selectFrom('plan_preventivo').select('contador_base').where('id', '=', r.json().id).executeTakeFirstOrThrow();
    expect(p.contador_base).toBe('1520.00');
  });

  it('programa de mantención (carta Gantt) con órdenes de la detención', async () => {
    const x = await escenario();
    const f = await hoy();
    const limite = '----sigi';
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    const cuerpo = Buffer.concat([Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="archivo"; filename="carta.pdf"\r\nContent-Type: application/octet-stream\r\n\r\n`), pdf, Buffer.from(`\r\n--${limite}--\r\n`)]);
    const up = await app.inject({ method: 'POST', url: '/api/archivos', payload: cuerpo, headers: { cookie: x.sup.c.cookie, 'x-sigi': '1', 'content-type': `multipart/form-data; boundary=${limite}` } });
    expect(up.statusCode).toBe(201);
    expect(up.json().tipo_mime).toBe('application/pdf');
    const pr = await x.sup.c.post('/api/programas', { titulo: 'Detención H2/H3', fecha: f, requisitos_produccion: ['Moldeadora limpia'], archivo_id: up.json().id });
    expect(pr.statusCode).toBe(201);
    const base = { maquina_id: x.maquina.id, titulo: 'Bloqueo stacker', fecha_programada: f, duracion_estimada_min: 60, requiere_loto: true, programa_id: pr.json().id,
      equipo: 'Stacker H2', ejecutores: 'Eléctrico de turno', hora_inicio: '08:00', hora_fin: '09:00' };
    expect((await x.sup.c.post('/api/ordenes', { ...base, fecha_programada: sumarDias(f, 1) })).statusCode).toBe(400);
    expect((await x.sup.c.post('/api/ordenes', base)).statusCode).toBe(201);
    const det = (await x.sup.c.get(`/api/programas/${pr.json().id}`)).json();
    expect(det.ordenes).toHaveLength(1);
    expect(det.ordenes[0]).toMatchObject({ equipo: 'Stacker H2', hora_inicio: '08:00' });
    // La carta Gantt adjunta la ve el técnico; el operador no.
    expect((await x.tec.c.get(`/api/archivos/${up.json().id}`)).statusCode).toBe(200);
    expect((await x.op.c.get(`/api/archivos/${up.json().id}`)).statusCode).toBe(404);
  });
});
