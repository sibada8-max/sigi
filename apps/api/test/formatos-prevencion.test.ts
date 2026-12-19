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
  const e = await crearEstructura(admin, `FMP${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `FP-${n}`, nombre: `Hartmann ${n}` })).json();
  const alc = [{ planta_id: e.planta.id }];
  const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
  const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const tec2 = await clienteCon(app, ['TECNICO_ELECTRICO_ADM'], { alcances: alc, especialidad: 'ELEC' });
  const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const turno = await clienteCon(app, ['SUPERVISOR_TURNO'], { alcances: alc });
  return { ...e, maquina, prev, tec, tec2, sup, turno };
}
const tipo = async (codigo: string) => (await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', codigo).executeTakeFirstOrThrow());
const enHoras = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const todasSi = (t: { requisitos: string[] }) => t.requisitos.map((requisito, i) => ({ requisito, respuesta: i % 3 === 0 ? 'NA' : 'SI' }));

describe('Permisos de trabajo según los formatos de prevención (0.11.0)', () => {
  it('los tipos traen las preguntas reales del papel; las dos versiones (permiso CHIMOLSA y verificador CMPC) existen', async () => {
    const alt = await tipo('ALTURA');
    expect(alt.requisitos).toHaveLength(17);
    expect(alt.examen_trabajador).toBe('Examen altura física');
    expect(alt.formato).toMatch(/V3/);
    const conf = await tipo('CONFINADO');
    expect(conf.mediciones_atmosfera).toBe(true);
    expect(conf.declaracion_trabajador).toMatch(/DS 40/);
    expect((await tipo('CALIENTE')).vigilancia_minutos).toBe(60);
    expect((await tipo('INCENDIO_VO')).vigilancia_minutos).toBe(30);
    expect((await tipo('SUSPEL')).firmas).toEqual([{ rol: 'SOLICITANTE', etiqueta: 'Solicitante del servicio' }, { rol: 'ENCARGADO_AREA', etiqueta: 'Toma conocimiento: encargado del área' }]);
    expect((await tipo('BLOQUEO')).exige_loto).toBe(true);
    expect((await tipo('IZAJE')).requisitos).toHaveLength(11);
    expect((await tipo('ALTURA_VO')).requisitos).toHaveLength(16);
  });

  it('espacio confinado: N/A, examen, declaración del trabajador, firmas que se anulan al corregir, atmósfera y verificación final', async () => {
    const x = await escenario();
    const conf = await tipo('CONFINADO');
    const base = { tipo_id: conf.id, maquina_id: x.maquina.id, descripcion: 'Limpieza interior del estanque de pulpa', ubicacion: 'Estanque TK-2',
      inicio_previsto: new Date().toISOString(), fin_previsto: enHoras(4), trabajadores_ids: [x.tec2.id], examenes: { [x.tec2.id]: true },
      requisitos: todasSi(conf), n_apts: 'APTS-118', departamento_solicitante: 'Mantención eléctrica', personal: 'PROPIO' };
    const r = await x.tec.c.post('/api/permisos-trabajo', base);
    expect(r.statusCode).toBe(201);
    const pid = r.json().id;
    let det = (await x.tec2.c.get(`/api/permisos-trabajo/${pid}`)).json();
    expect(det.requisitos[0]).toMatchObject({ respuesta: 'NA', cumple: true });
    expect(det.n_apts).toBe('APTS-118');
    expect(det.trabajadores[0]).toMatchObject({ examen: true, firmado_en: null });
    expect(det.yo.puede_firmar_trabajador).toBe(true);
    expect(det.faltantes_autorizacion).toEqual(expect.arrayContaining([expect.stringMatching(/firma de/), 'firma: Autorización supervisor Chimolsa SpA', 'medición de atmósfera']));
    // El trabajador firma aceptando la declaración del DS 40.
    expect((await x.tec2.c.post(`/api/permisos-trabajo/${pid}/firma-trabajador`, { credencial: cred, conoce_riesgos: true })).json().error.mensaje).toMatch(/DS 40/);
    expect((await x.tec2.c.post(`/api/permisos-trabajo/${pid}/firma-trabajador`, { credencial: cred, conoce_riesgos: true, declaracion: true })).statusCode).toBe(200);
    // Firma del supervisor CHIMOLSA (el supervisor de turno no tiene ese permiso).
    expect((await x.turno.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'SUPERVISOR', credencial: cred, conforme: true })).statusCode).toBe(403);
    expect((await x.sup.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'ENCARGADO_AREA', credencial: cred, conforme: true })).statusCode).toBe(400);
    expect((await x.sup.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'SUPERVISOR', credencial: cred, conforme: true })).statusCode).toBe(201);
    expect((await x.sup.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'SUPERVISOR', credencial: cred, conforme: true })).json().error.codigo).toBe('YA_FIRMADO');
    // Prevención pide corregir; la corrección anula la firma del supervisor (se firma lo corregido).
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/correccion`, { motivo: 'Indique el N° de APTS vigente' })).statusCode).toBe(200);
    expect((await x.tec.c.put(`/api/permisos-trabajo/${pid}`, { ...base, n_apts: 'APTS-119' })).statusCode).toBe(200);
    det = (await x.prev.c.get(`/api/permisos-trabajo/${pid}`)).json();
    expect(det.firmas).toHaveLength(0);
    expect(det.trabajadores[0].firmado_en).toBeTruthy();
    expect((await x.sup.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'SUPERVISOR', credencial: cred, conforme: true })).statusCode).toBe(201);
    // Atmósfera: fuera de límites avisa y no deja autorizar.
    const fuera = await x.tec.c.post(`/api/permisos-trabajo/${pid}/mediciones`, { medido_en: new Date().toISOString(), o2: 17.9, lie: 0, co: 0, h2s: 0 });
    expect(fuera.json().dentro_limites).toBe(false);
    const aviso = await app.db.selectFrom('notificacion').select(['prioridad', 'titulo']).where('permiso_trabajo_id', '=', pid).where('titulo', 'like', 'Atmósfera%').executeTakeFirstOrThrow();
    expect(aviso.prioridad).toBe('CRITICA');
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, { credencial: cred, revisado: true })).json().error.codigo).toBe('FORMATO_INCOMPLETO');
    await expect(sql`UPDATE permiso_trabajo SET estado = 'AUTORIZADO', autorizado_por = ${x.prev.id}, autorizado_en = now(), autorizado_hasta = now() + interval '1 hour' WHERE id = ${pid}`
      .execute(app.db)).rejects.toThrow(/atmósfera/);
    expect((await x.tec.c.post(`/api/permisos-trabajo/${pid}/mediciones`, { medido_en: new Date().toISOString(), o2: 20.9, lie: 0, co: 0, h2s: 0 })).statusCode).toBe(201);
    // Quien firmó otro rol no autoriza como prevención (aquí, prevención autoriza normalmente).
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    // Durante el trabajo se siguen registrando mediciones.
    expect((await x.tec2.c.post(`/api/permisos-trabajo/${pid}/mediciones`, { medido_en: new Date().toISOString(), o2: 20.8, lie: 0, co: 0, h2s: 0 })).statusCode).toBe(201);
    expect((await x.tec2.c.post(`/api/permisos-trabajo/${pid}/cerrar`, { credencial: cred, area_normalizada: true,
      cierre_respuestas: [{ pregunta: 'La faena finalizó sin incidentes', respuesta: 'SI' }] })).statusCode).toBe(200);
    expect((await x.prev.c.get(`/api/permisos-trabajo/${pid}`)).json().mediciones).toHaveLength(3);
  });

  it('riesgo de incendio: el cierre exige la vigilancia mínima posterior al trabajo', async () => {
    const x = await escenario();
    const inc = await tipo('CALIENTE');
    const pid = (await x.tec.c.post('/api/permisos-trabajo', { tipo_id: inc.id, maquina_id: x.maquina.id, descripcion: 'Soldadura de soporte', inicio_previsto: new Date().toISOString(),
      fin_previsto: enHoras(3), requisitos: todasSi(inc) })).json().id;
    expect((await x.tec.c.post(`/api/permisos-trabajo/${pid}/firmar`, { rol: 'SOLICITANTE', credencial: cred, conforme: true })).statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pid}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    const preguntas = inc.cierre_preguntas.map((pregunta) => ({ pregunta, respuesta: 'SI' }));
    const cierre = { credencial: cred, area_normalizada: true, cierre_respuestas: preguntas };
    expect((await x.tec.c.post(`/api/permisos-trabajo/${pid}/cerrar`, cierre)).json().error.mensaje).toMatch(/vigilancia/);
    const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const corta = await x.tec.c.post(`/api/permisos-trabajo/${pid}/cerrar`, { ...cierre, termino_faena: hace(40), vigilancia_inicio: hace(40), vigilancia_termino: hace(1) });
    expect(corta.json().error.codigo).toBe('VIGILANCIA');
    const ok = await x.tec.c.post(`/api/permisos-trabajo/${pid}/cerrar`, { ...cierre, termino_faena: hace(70), vigilancia_inicio: hace(70), vigilancia_termino: hace(5) });
    expect(ok.statusCode).toBe(200);
  });
});

describe('Verificador LOTO (formato de prevención V 0.2)', () => {
  it('metodología obligatoria al terminar bloqueos, firmas de supervisor y solicitante, y cierre después del retiro', async () => {
    const x = await escenario();
    const oid = (await x.sup.c.post('/api/ordenes', { maquina_id: x.maquina.id, titulo: 'Cambio de contactor', fecha_programada: '2030-02-01', duracion_estimada_min: 30,
      requiere_loto: true, responsable_id: x.tec.id })).json().id;
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', oid).execute();
    const pl = (await x.tec.c.post(`/api/ordenes/${oid}/loto/iniciar`, {})).json();
    const term = { candados: 'C-1', candado_personal: 'CP-1', llaves_en_caja: true, caja_departamental: 'Caja 1', area_solicitante: 'Producción Nave 1', empresa: 'PLANTA' };
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, term)).statusCode).toBe(400);
    const conNo = METODOLOGIA_OK.map((m) => (m.n === 2 ? { ...m, respuesta: 'NO' } : m));
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, { ...term, metodologia: conNo })).json().error.campos.metodologia).toMatch(/Pregunta 2 en NO/);
    const sinTryOut = METODOLOGIA_OK.map((m) => (m.n === 6 ? { ...m, respuesta: 'NA', observacion: 'x' } : m));
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, { ...term, metodologia: sinTryOut })).json().error.campos.metodologia).toMatch(/energía cero/);
    const naSinObs = METODOLOGIA_OK.map((m) => (m.n === 5 ? { ...m, respuesta: 'NA' } : m));
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, { ...term, metodologia: naSinObs })).json().error.campos.metodologia).toMatch(/no aplica/);
    // La base de datos también lo exige.
    await expect(sql`UPDATE permiso_loto SET terminado_en = now(), candados = 'x', llaves_en_caja = true WHERE id = ${pl.id}`.execute(app.db)).rejects.toThrow(/metodología/);
    const metodologia = METODOLOGIA_OK.map((m) => (m.n === 5 ? { ...m, respuesta: 'NA', observacion: 'Sin energía almacenada' } : m));
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, { ...term, metodologia })).statusCode).toBe(200);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'S-1' })).statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    // V. Autorización: supervisor de trabajo y solicitante del servicio; prevención no firma otro rol.
    expect((await x.prev.c.post(`/api/loto/${pl.id}/firmas`, { rol: 'SUPERVISOR_TRABAJO', credencial: cred })).statusCode).toBe(409);
    expect((await x.tec.c.post(`/api/loto/${pl.id}/firmas`, { rol: 'SUPERVISOR_TRABAJO', credencial: cred })).statusCode).toBe(403);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/firmas`, { rol: 'SUPERVISOR_TRABAJO', credencial: cred })).statusCode).toBe(201);
    expect((await x.turno.c.post(`/api/loto/${pl.id}/firmas`, { rol: 'SOLICITANTE_SERVICIO', credencial: cred })).statusCode).toBe(201);
    let v = (await x.tec.c.get(`/api/loto/${pl.id}/verificador`)).json();
    expect(v.encabezado).toMatchObject({ area_solicitante: 'Producción Nave 1', empresa: 'PLANTA' });
    expect(v.metodologia[4]).toMatchObject({ n: 5, respuesta: 'NA', observacion: 'Sin energía almacenada' });
    expect(v.trabajadores.map((t: { candado: string }) => t.candado)).toEqual(['CP-1']);
    expect(v.autorizacion.supervisor_trabajo.candado.candado).toBe('S-1');
    expect(v.autorizacion.solicitante_servicio.firma.nombre).toBeTruthy();
    expect(v.autorizacion.prevencion.nombre).toBeTruthy();
    expect(v.yo.puede_cerrar).toBe(false);
    // VI. Cierre: solo después del retiro de todos los candados.
    const cierre = { credencial: cred, respuestas: [{ n: 2, respuesta: 'SI' }, { n: 3, respuesta: 'SI' }] };
    expect((await x.tec.c.post(`/api/loto/${pl.id}/cierre`, cierre)).json().error.codigo).toBe('ESTADO');
    expect((await x.tec.c.post(`/api/ordenes/${oid}/terminar`, { credencial: cred, trabajo_realizado: 'Contactor cambiado', retiro_candados: true })).statusCode).toBe(200);
    await x.sup.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true });
    expect((await x.tec.c.get('/api/loto/verificadores/por-cerrar')).json().map((p: { id: string }) => p.id)).toContain(pl.id);
    expect((await x.tec.c.post(`/api/loto/${pl.id}/cierre`, { ...cierre, respuestas: [{ n: 2, respuesta: 'SI' }, { n: 3, respuesta: 'NO' }] })).statusCode).toBe(400);
    expect((await x.tec.c.post(`/api/loto/${pl.id}/cierre`, cierre)).statusCode).toBe(200);
    expect((await x.tec.c.post(`/api/loto/${pl.id}/cierre`, cierre)).json().error.codigo).toBe('YA_CERRADO');
    v = (await x.prev.c.get(`/api/loto/${pl.id}/verificador`)).json();
    expect(v.cierre.preguntas.map((p: { respuesta: string }) => p.respuesta)).toEqual(['SI', 'SI', 'SI']);
    expect(v.cierre.responsable).toBeTruthy();
  });
});
