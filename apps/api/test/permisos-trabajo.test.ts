import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, PASS, clienteCon, crearEstructura, nuevaApp, METODOLOGIA_OK } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
let n = 0;
const cred = { password: PASS };
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `PTW${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `PW-${n}`, nombre: `Prensa ${n}` })).json();
  const alc = [{ planta_id: e.planta.id }];
  const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
  const prev2 = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
  const tec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
  const adm = await clienteCon(app, ['TECNICO_ELECTRICO_ADM'], { alcances: alc, especialidad: 'ELEC' });
  const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alc, especialidad: 'MEC' });
  return { ...e, maquina, prev, prev2, tec, adm, sup };
}
const tipo = async (codigo: string) => (await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', codigo).executeTakeFirstOrThrow());
const ahora = () => new Date();
const enHoras = (h: number) => new Date(Date.now() + h * 3600_000);

describe('Permisos de trabajo por tipo (9.3; decisión 4: solo prevención autoriza)', () => {
  it('tipos configurables solo por prevención; trabajo en altura: requisitos, corrección, autorización con firma, vigencia y cierre', async () => {
    const x = await escenario();
    // Tipos de base del documento maestro.
    const tipos = (await x.tec.c.get('/api/permisos-trabajo/tipos')).json().map((t: { codigo: string }) => t.codigo);
    expect(tipos).toEqual(expect.arrayContaining(['ELECTRICO', 'MECANICO', 'CALIENTE', 'ALTURA', 'CONFINADO', 'EXCAVACION', 'OTRO',
      'BLOQUEO', 'IZAJE', 'ANDAMIO', 'SUSPEL', 'ALTURA_VO', 'CONFINADO_VO', 'INCENDIO_VO', 'SUSPEL_VO']));
    expect((await x.sup.c.post('/api/permisos-trabajo/tipos', { codigo: `IZ${n}`, nombre: 'Izaje de cargas' })).statusCode).toBe(403);
    const izaje = await x.prev.c.post('/api/permisos-trabajo/tipos', { codigo: `iz${n}`, nombre: 'Izaje de cargas', requisitos: ['Rigger certificado'], vigencia_horas: 4 });
    expect(izaje.statusCode).toBe(201);
    expect(izaje.json().codigo).toBe(`IZ${n}`);

    const alt = await tipo('ALTURA');
    const doc = (await app.db.insertInto('archivo').values({ nombre_original: 'charla.pdf', tipo_mime: 'application/pdf', tamano_bytes: 10, sha256: 'a'.repeat(64), ruta: `pt-${n}`, subido_por: x.tec.id })
      .returning('id').executeTakeFirstOrThrow()).id;
    const base = { tipo_id: alt.id, maquina_id: x.maquina.id, descripcion: 'Cambio de luminaria sobre la prensa', ubicacion: 'Nave 1, 6 m de altura',
      inicio_previsto: ahora().toISOString(), fin_previsto: enHoras(3).toISOString(), trabajadores_ids: [x.adm.id],
      requisitos: alt.requisitos.slice(0, 2).map((r) => ({ requisito: r, cumple: true })), archivos: [{ archivo_id: doc, descripcion: 'Charla de seguridad firmada' }] };
    expect((await x.sup.c.post('/api/permisos-trabajo', { ...base, fin_previsto: ahora().toISOString() })).statusCode).toBe(400);
    const r = await x.tec.c.post('/api/permisos-trabajo', base);
    expect(r.statusCode).toBe(201);
    const pid = r.json().id;
    expect(r.json().codigo).toMatch(/^PTR-/);
    // Prevención recibe el aviso.
    const avisados = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as no', 'no.id', 'nd.notificacion_id')
      .select('nd.usuario_id').where('no.permiso_trabajo_id', '=', pid).execute();
    expect(avisados.map((a) => a.usuario_id)).toEqual(expect.arrayContaining([x.prev.id, x.prev2.id]));
    expect(avisados.map((a) => a.usuario_id)).not.toContain(x.sup.id);
    // Solo prevención decide; con requisitos sin confirmar no se autoriza: pide corrección.
    const firma = { credencial: cred, revisado: true };
    expect((await x.sup.c.post(`/api/permisos-trabajo/${pid}/autorizar`, firma)).statusCode).toBe(403);
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, firma)).json().error.codigo).toBe('REQUISITOS');
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/correccion`, { motivo: 'Confirme punto de anclaje y área delimitada' })).statusCode).toBe(200);
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, firma)).json().error.codigo).toBe('ESTADO');
    expect((await x.adm.c.put(`/api/permisos-trabajo/${pid}`, base)).statusCode).toBe(403);
    const corr = await x.tec.c.put(`/api/permisos-trabajo/${pid}`, { ...base, archivos: [], requisitos: alt.requisitos.map((q) => ({ requisito: q, cumple: true })) });
    expect(corr.statusCode).toBe(200);
    expect(corr.json().estado).toBe('SOLICITADO');
    // La base de datos impide que un no prevencionista autorice.
    await expect(sql`UPDATE permiso_trabajo SET estado = 'AUTORIZADO', autorizado_por = ${x.sup.id}, autorizado_en = now(), autorizado_hasta = now() + interval '1 hour' WHERE id = ${pid}`.execute(app.db)).rejects.toThrow(/prevención/);
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, { ...firma, credencial: { password: 'mala-clave-123' } })).statusCode).toBe(401);
    // Formato de prevención: firma del trabajador (nombre y firma) y del supervisor solicitante antes de la autorización.
    const falta = (await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, firma)).json().error;
    expect(falta.codigo).toBe('FORMATO_INCOMPLETO');
    expect(falta.mensaje).toMatch(/Supervisor solicitante/);
    expect((await x.sup.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'SOLICITANTE', credencial: cred, conforme: true })).statusCode).toBe(403);
    expect((await x.tec.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'SOLICITANTE', credencial: cred, conforme: true })).statusCode).toBe(201);
    expect((await x.tec.c.post(`/api/permisos-trabajo/${pid}/firma-trabajador`, { credencial: cred, conoce_riesgos: true })).json().error.codigo).toBe('NO_PARTICIPA');
    expect((await x.adm.c.post(`/api/permisos-trabajo/${pid}/firma-trabajador`, { credencial: cred, conoce_riesgos: true })).statusCode).toBe(200);
    const ok = await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, { ...firma, vigencia_horas: 100, observaciones: 'Revisado en terreno' });
    expect(ok.statusCode).toBe(200);
    const horas = (new Date(ok.json().autorizado_hasta).getTime() - new Date(ok.json().autorizado_en).getTime()) / 3600_000;
    expect(Math.round(horas)).toBe(alt.vigencia_horas); // tope del tipo
    await expect(sql`UPDATE permiso_trabajo SET descripcion = 'otro' WHERE id = ${pid}`.execute(app.db)).rejects.toThrow(/autorizado/);
    const det = (await x.adm.c.get(`/api/permisos-trabajo/${pid}`)).json();
    expect(det.archivos).toHaveLength(1);
    expect(det.trabajadores.map((t: { id: string }) => t.id)).toEqual([x.adm.id]);
    expect(det.yo.puede_cerrar).toBe(true);
    expect((await x.adm.c.post(`/api/permisos-trabajo/${pid}/cerrar`, { credencial: cred })).statusCode).toBe(400);
    expect((await x.adm.c.post(`/api/permisos-trabajo/${pid}/cerrar`, { credencial: cred, area_normalizada: true })).json().error.mensaje).toMatch(/verificación final/);
    const incidente = [{ pregunta: 'La faena finalizó sin incidentes', respuesta: 'NO' }];
    expect((await x.adm.c.post(`/api/permisos-trabajo/${pid}/cerrar`, { credencial: cred, area_normalizada: true, cierre_respuestas: incidente })).json().error.mensaje).toMatch(/informe/);
    expect((await x.adm.c.post(`/api/permisos-trabajo/${pid}/cerrar`, { credencial: cred, area_normalizada: true, cierre_respuestas: incidente,
      observaciones: 'Golpe leve en la mano, informado a prevención' })).statusCode).toBe(200);
    const cerrado = (await x.prev.c.get(`/api/permisos-trabajo/${pid}`)).json();
    expect(cerrado.cierre_respuestas).toEqual(incidente);
    expect(cerrado.trabajadores[0].firmado_en).toBeTruthy();
    expect(cerrado.firmas.map((f: { rol: string }) => f.rol)).toEqual(['SOLICITANTE']);
    const ev = cerrado.eventos.map((e: { tipo: string }) => e.tipo);
    expect(ev).toEqual(['PERMISO_TRABAJO_SOLICITADO', 'PERMISO_TRABAJO_CORRECCION', 'PERMISO_TRABAJO_CORREGIDO', 'PERMISO_TRABAJO_FIRMADO', 'PERMISO_TRABAJO_FIRMA_TRABAJADOR',
      'PERMISO_TRABAJO_AUTORIZADO', 'PERMISO_TRABAJO_CERRADO']);
  });

  it('un permiso que exige LOTO se asocia al trabajo, pone LOTO a la orden, se autoriza con el LOTO en curso y sin él la orden no inicia', async () => {
    const x = await escenario();
    const mec = await tipo('MECANICO');
    const ped = { tipo_id: mec.id, descripcion: 'Cambio de cilindro', inicio_previsto: ahora().toISOString(), fin_previsto: enHoras(2).toISOString(),
      requisitos: mec.requisitos.map((r) => ({ requisito: r, cumple: true })) };
    expect((await x.tec.c.post('/api/permisos-trabajo', { ...ped, maquina_id: x.maquina.id })).statusCode).toBe(400); // exige LOTO: sin trabajo asociado no
    const o = (await x.sup.c.post('/api/ordenes', { maquina_id: x.maquina.id, titulo: 'Cambio de cilindro', fecha_programada: '2030-01-01', duracion_estimada_min: 60,
      requiere_loto: false, responsable_id: x.tec.id })).json();
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', o.id).execute();
    const r = await x.tec.c.post('/api/permisos-trabajo', { ...ped, orden_id: o.id });
    expect(r.statusCode).toBe(201);
    const pid = r.json().id;
    expect((await app.db.selectFrom('orden_trabajo').select('requiere_loto').where('id', '=', o.id).executeTakeFirstOrThrow()).requiere_loto).toBe(true);
    // Sin LOTO en curso no se autoriza.
    const sin = await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, { credencial: cred, revisado: true });
    expect(sin.statusCode).toBe(400);
    expect(sin.json().error.mensaje).toMatch(/LOTO/);
    // LOTO completo, pero con el permiso de trabajo sin autorizar la firma LOTO no deja iniciar la orden.
    const pl = (await x.tec.c.post(`/api/ordenes/${o.id}/loto/iniciar`, {})).json();
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/loto/terminar`, { candados: 'C-1', candado_personal: 'CP-1', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK })).statusCode).toBe(200);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'S-1' })).statusCode).toBe(201);
    // Decisión de Luis Sibada: el supervisor ya no firma el LOTO; solo prevención.
    expect((await x.sup.c.post(`/api/ordenes/${o.id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(403);
    const bloqueada = await x.prev.c.post(`/api/ordenes/${o.id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true });
    expect(bloqueada.statusCode).toBe(400);
    expect(bloqueada.json().error.mensaje).toMatch(/permiso de trabajo/);
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    expect((await x.prev.c.post(`/api/ordenes/${o.id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    expect((await x.tec.c.get(`/api/ordenes/${o.id}`)).json().estado).toBe('EN_EJECUCION');
    // Listado por trabajo.
    expect((await x.tec.c.get(`/api/permisos-trabajo?orden_id=${o.id}`)).json()).toHaveLength(1);
  });

  it('el permiso rechazado o anulado no bloquea el trabajo; quien trabaja bajo el permiso no lo autoriza', async () => {
    const x = await escenario();
    const alt = await tipo('ALTURA');
    const o = (await x.sup.c.post('/api/ordenes', { maquina_id: x.maquina.id, titulo: 'Inspección de techumbre', fecha_programada: '2030-01-01', duracion_estimada_min: 30,
      requiere_loto: false, responsable_id: x.tec.id })).json();
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', o.id).execute();
    const ped = { tipo_id: alt.id, orden_id: o.id, descripcion: 'Inspección en altura', inicio_previsto: ahora().toISOString(), fin_previsto: enHoras(1).toISOString(),
      requisitos: alt.requisitos.map((r) => ({ requisito: r, cumple: true })), trabajadores_ids: [x.prev2.id] };
    const p1 = (await x.tec.c.post('/api/permisos-trabajo', ped)).json();
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/iniciar`)).statusCode).toBe(400);
    expect((await x.prev2.c.post(`/api/permisos-trabajo/${p1.id}/autorizar`, { credencial: cred, revisado: true })).json().error.codigo).toBe('FIRMA_PROPIA');
    expect((await x.prev.c.post(`/api/permisos-trabajo/${p1.id}/rechazar`, { motivo: 'Sin andamio certificado' })).statusCode).toBe(200);
    expect((await x.tec.c.post(`/api/permisos-trabajo/${p1.id}/anular`, { motivo: 'Ya no se necesita' })).statusCode).toBe(409);
    const p2 = (await x.tec.c.post('/api/permisos-trabajo', { ...ped, trabajadores_ids: [] })).json();
    expect((await x.tec.c.post(`/api/permisos-trabajo/${p2.id}/anular`, { motivo: 'Se hará con plataforma elevadora en otra fecha' })).statusCode).toBe(200);
    expect((await x.tec.c.post(`/api/ordenes/${o.id}/iniciar`)).statusCode).toBe(200);
  });
});
