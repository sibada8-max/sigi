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
  const e = await crearEstructura(admin, `LTC${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `LC-${n}`, nombre: `Laminadora ${n}` })).json();
  const alc = [{ planta_id: e.planta.id }];
  const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
  const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const tec2 = await clienteCon(app, ['TECNICO_ELECTRICO_ADM'], { alcances: alc, especialidad: 'ELEC' });
  const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const mec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
  return { ...e, maquina, prev, tec, tec2, sup, mec };
}

const punto = { codigo: 'P1', parte: 'Contactores', ubicacion: 'Tablero TF-1', descripcion: 'Interruptor principal', tipo_energia: 'ELECTRICA', dispositivo: 'Q1',
  instrucciones: 'Abrir Q1 y colocar pinza', metodo_verificacion: 'Detector de tensión' };

describe('LOTO por punto, candado personal y retiro excepcional (etapa 5, decisiones de planta)', () => {
  it('ficha obligatoria exige todos los puntos; cada trabajador pone su candado; no se cierra con candados puestos; retiro excepcional con dos aprobaciones', async () => {
    const x = await escenario();
    // Prevención registra la ficha obligatoria con un punto.
    const pa = (await x.prev.c.post(`/api/maquinas/${x.maquina.id}/seguridad/puntos`, punto)).json();
    expect((await x.prev.c.put(`/api/maquinas/${x.maquina.id}/seguridad/ficha`, { energias: ['ELECTRICA'], obligatoria: true })).statusCode).toBe(200);
    const r = await x.sup.c.post('/api/ordenes', { maquina_id: x.maquina.id, titulo: 'Cambio de contactores', fecha_programada: '2030-02-01', duracion_estimada_min: 60,
      requiere_loto: true, responsable_id: x.tec.id, ejecutores_ids: [x.tec2.id] });
    expect(r.statusCode).toBe(201);
    const oid = r.json().id;
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', oid).execute();
    const pl = (await x.tec.c.post(`/api/ordenes/${oid}/loto/iniciar`, {})).json();
    const terminar = { candados: 'Pinza PZ-1', candado_personal: 'CP-ROJO-07', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK };
    // Ficha obligatoria: sin los puntos de la parte que interviene el trabajo ("contactores") no se terminan los bloqueos.
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, terminar)).json().error.codigo).toBe('PUNTOS_PENDIENTES');
    expect((await x.tec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1' })).statusCode).toBe(400); // sin energía cero
    expect((await x.sup.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1', energia_cero: true })).statusCode).toBe(403); // no es técnico de turno
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1', energia_cero: true })).json().error.codigo).toBe('NO_TURNO'); // horario administrativo
    expect((await x.mec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1', energia_cero: true })).json().error.codigo).toBe('OTRA_ESPECIALIDAD'); // punto eléctrico
    await expect(sql`INSERT INTO loto_punto_bloqueo (permiso_loto_id, punto_id, candado, energia_cero, registrado_por) VALUES (${pl.id}, ${pa.id}, 'PZ-1', true, ${x.mec.id})`.execute(app.db)).rejects.toThrow();
    expect((await x.tec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1', energia_cero: true, verificacion: 'Sin tensión en bornes' })).statusCode).toBe(201);
    const t = await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, terminar);
    expect(t.statusCode).toBe(200);
    expect(t.json().advertencia).toBeNull();
    expect((await x.tec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-2', energia_cero: true })).statusCode).toBe(409);
    // El ejecutor pone su candado personal; quien no trabaja en la orden no puede.
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-AZUL-03' })).statusCode).toBe(201);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-AZUL-04' })).statusCode).toBe(409);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-9' })).statusCode).toBe(403);
    // Preventivo: primero en poner. Sin el candado del supervisor en las argollas de la caja, prevención no firma.
    const sinSup = await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true });
    expect(sinSup.statusCode).toBe(400);
    expect(sinSup.json().error.mensaje).toMatch(/supervisor/);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'SUP-1' })).statusCode).toBe(403);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'SUP-ELEC-1' })).statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    const det = (await x.prev.c.get(`/api/loto/${pl.id}/candados`)).json();
    expect(det.puntos[0]).toMatchObject({ codigo: 'P1', candado: 'PZ-1', verificacion: 'Sin tensión en bornes' });
    expect(det.candados.map((c: { candado: string; tipo: string }) => `${c.tipo}:${c.candado}`)).toEqual(['PERSONAL:CP-ROJO-07', 'PERSONAL:CP-AZUL-03', 'SUPERVISOR:SUP-ELEC-1']);
    expect(det.yo.exige_supervisor).toBe(true);
    // Técnicos de turno y de horario administrativo ven el equipo bloqueado y quién responde por cada candado.
    for (const t of [x.tec, x.tec2, x.mec]) {
      const bloqueado = ((await t.c.get('/api/loto/pendientes')).json() as { id: string; puntos: { candado: string; responsable: string }[]; candados_puestos: { candado: string; tipo: string; responsable: string }[] }[])
        .find((p) => p.id === pl.id)!;
      expect(bloqueado.puntos).toEqual([expect.objectContaining({ punto: 'P1', candado: 'PZ-1', responsable: expect.stringMatching(/Prueba Usuario/) })]);
      expect(bloqueado.candados_puestos.map((c) => `${c.tipo}:${c.candado}`)).toEqual(['PERSONAL:CP-ROJO-07', 'PERSONAL:CP-AZUL-03', 'SUPERVISOR:SUP-ELEC-1']);
      expect(bloqueado.candados_puestos.every((c) => /Prueba Usuario/.test(c.responsable))).toBe(true);
    }
    // No se cierra el trabajo mientras el ejecutor tenga su candado puesto; nada queda a medias.
    const fin = { credencial: cred, trabajo_realizado: 'Contactores reemplazados', retiro_candados: true };
    const bloqueado = await x.tec.c.post(`/api/ordenes/${oid}/terminar`, fin);
    expect(bloqueado.json().error.codigo).toBe('CANDADOS_ACTIVOS');
    expect(bloqueado.json().error.mensaje).toMatch(/Prueba Usuario/);
    expect((await x.tec.c.get(`/api/loto/${pl.id}/candados`)).json().candados.filter((c: { retirado_en: string | null }) => !c.retirado_en)).toHaveLength(3);
    await expect(app.db.updateTable('permiso_loto').set({ retiro_declarado_en: new Date(), retiro_declarado_por: x.tec.id }).where('id', '=', pl.id).execute()).rejects.toThrow(/Quedan candados en la caja/);

    // Retiro excepcional del candado del ejecutor: dos aprobaciones de personas distintas.
    const cid = det.candados.find((c: { candado: string }) => c.candado === 'CP-AZUL-03').id;
    const solicitud = { motivo: 'El trabajador terminó su turno y se retiró de la planta', intento_ubicacion: 'Llamado a su celular y por radio sin respuesta', area_verificada: true };
    expect((await x.tec.c.post(`/api/loto/candados/${cid}/retiro-excepcional`, solicitud)).statusCode).toBe(403);
    expect((await x.prev.c.post(`/api/loto/candados/${cid}/retiro-excepcional`, { ...solicitud, area_verificada: false })).statusCode).toBe(400);
    const ret = await x.prev.c.post(`/api/loto/candados/${cid}/retiro-excepcional`, solicitud);
    expect(ret.statusCode).toBe(201);
    const rid = ret.json().id;
    expect((await x.prev.c.post(`/api/loto/retiros/${rid}/aprobar`, { credencial: cred })).json()).toMatchObject({ estado: 'SOLICITADO' });
    expect((await x.prev.c.post(`/api/loto/retiros/${rid}/aprobar`, { credencial: cred })).json().error.codigo).toBe('YA_APROBO');
    expect((await x.prev.c.post(`/api/loto/retiros/${rid}/ejecutar`, { credencial: cred, retiro_confirmado: true })).statusCode).toBe(409);
    expect((await x.sup.c.post(`/api/loto/retiros/${rid}/aprobar`, { credencial: cred })).json()).toMatchObject({ estado: 'APROBADO' });
    // SIGI no retira el candado por sí solo: sigue puesto hasta que quien aprobó registra el retiro hecho.
    expect((await app.db.selectFrom('loto_candado_personal').select('retirado_en').where('id', '=', cid).executeTakeFirstOrThrow()).retirado_en).toBeNull();
    expect((await x.sup.c.post(`/api/loto/retiros/${rid}/ejecutar`, { credencial: cred })).statusCode).toBe(400); // sin confirmar el retiro físico
    expect((await x.sup.c.post(`/api/loto/retiros/${rid}/ejecutar`, { credencial: cred, retiro_confirmado: true, observaciones: 'Retirado frente a ambos' })).statusCode).toBe(200);
    const c = await app.db.selectFrom('loto_candado_personal').selectAll().where('id', '=', cid).executeTakeFirstOrThrow();
    expect(c).toMatchObject({ retiro_modo: 'EXCEPCIONAL', retiro_excepcional_id: rid });
    const avisos = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as no', 'no.id', 'nd.notificacion_id')
      .select('no.tipo').where('no.orden_id', '=', oid).where('nd.usuario_id', '=', x.tec2.id).where('no.tipo', '=', 'RETIRO_EXCEPCIONAL').execute();
    expect(avisos.length).toBeGreaterThanOrEqual(2);
    // La base de datos impide marcar un retiro excepcional sin el proceso completo.
    const mio = (await app.db.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', pl.id).where('usuario_id', '=', x.tec.id).executeTakeFirstOrThrow()).id;
    await expect(app.db.updateTable('loto_candado_personal').set({ retirado_en: new Date(), retiro_modo: 'EXCEPCIONAL', retiro_excepcional_id: rid }).where('id', '=', mio).execute()).rejects.toThrow(/dos aprobaciones/);
    await expect(app.db.insertInto('loto_retiro_excepcional').values({ codigo: `RET-X-${n}`, candado_id: mio, solicitado_por: x.prev.id, motivo: 'Prueba directa',
      intento_ubicacion: 'Prueba directa', area_verificada: true, aprobado_prevencion_por: x.tec.id }).execute()).rejects.toThrow(/dueño/);
    // Ahora sí: el responsable retira su propio candado al terminar y se cierra el permiso.
    // Último en sacar: el supervisor no retira el suyo mientras quede un candado personal.
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).json().error.codigo).toBe('SUPERVISOR_ULTIMO');
    const term = await x.tec.c.post(`/api/ordenes/${oid}/terminar`, fin);
    expect(term.statusCode).toBe(200);
    expect(term.json().advertencia).toMatch(/sigue vigente/);
    expect((await x.tec.c.get(`/api/loto/${pl.id}/candados`)).json().permiso.retiro_declarado_en).toBeNull();
    const sale = await x.sup.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true });
    expect(sale.json().permiso_cerrado).toBe(true);
    const final = (await x.tec.c.get(`/api/loto/${pl.id}/candados`)).json();
    expect(final.permiso.retiro_declarado_en).not.toBeNull();
    expect(final.candados.map((k: { retiro_modo: string }) => k.retiro_modo)).toEqual(['PROPIO', 'EXCEPCIONAL', 'PROPIO']);
    const ev = await app.db.selectFrom('evento').select('tipo').where('maquina_id', '=', x.maquina.id).execute();
    expect(ev.map((e) => e.tipo)).toEqual(expect.arrayContaining(['LOTO_PUNTO_BLOQUEADO', 'LOTO_CANDADO_PERSONAL_COLOCADO', 'LOTO_RETIRO_EXCEPCIONAL_SOLICITADO',
      'LOTO_RETIRO_EXCEPCIONAL_APROBADO', 'LOTO_RETIRO_EXCEPCIONAL_EJECUTADO', 'LOTO_CANDADO_PERSONAL_RETIRADO']));
  });

  it('el ejecutor declara él mismo el retiro de su candado con su clave; sin ficha el bloqueo se registra con advertencia', async () => {
    const x = await escenario();
    const r = await x.sup.c.post('/api/ordenes', { maquina_id: x.maquina.id, titulo: 'Inspección', fecha_programada: '2030-02-01', duracion_estimada_min: 30,
      requiere_loto: true, responsable_id: x.tec.id, ejecutores_ids: [x.tec2.id] });
    const oid = r.json().id;
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', oid).execute();
    const pl = (await x.tec.c.post(`/api/ordenes/${oid}/loto/iniciar`, {})).json();
    const t = await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, { candados: 'C-1', candado_personal: 'CP-1', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK });
    expect(t.json().advertencia).toMatch(/no tiene ficha/);
    // El ejecutor de horario administrativo no declara los bloqueos: los hace el técnico de turno.
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-2' })).statusCode).toBe(201);
    await x.sup.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'SUP-2' });
    expect((await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: { password: 'mala-clave-123' }, confirma_retiro: true })).statusCode).toBe(401);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).statusCode).toBe(200);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).statusCode).toBe(409);
    expect((await x.tec.c.post(`/api/ordenes/${oid}/terminar`, { credencial: cred, trabajo_realizado: 'Sin novedades', retiro_candados: true })).statusCode).toBe(200);
    await x.sup.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true });
    expect((await app.db.selectFrom('permiso_loto').select('retiro_declarado_en').where('id', '=', pl.id).executeTakeFirstOrThrow()).retiro_declarado_en).not.toBeNull();
  });

  it('bloqueo grupal antiguo de la carta Gantt: sigue funcionando hasta cerrarse; cada ejecutor pone y saca su candado', async () => {
    const x = await escenario();
    const otra = (await admin.post('/api/admin/maquinas', { area_id: x.area.id, codigo: `LCB-${n}`, nombre: `Bobinadora ${n}` })).json();
    const prog = await x.sup.c.post('/api/programas', { titulo: 'Detención Laminadora', fecha: '2030-02-01' });
    expect(prog.statusCode).toBe(201);
    const pid = prog.json().id;
    for (const t of [
      { maquina_id: x.maquina.id, titulo: 'Cambio de rodamientos', requiere_loto: true, responsable_id: x.tec2.id },
      { maquina_id: x.maquina.id, titulo: 'Revisión de motor', requiere_loto: true, responsable_id: x.tec.id },
      { maquina_id: x.maquina.id, titulo: 'Limpieza exterior', requiere_loto: false, responsable_id: x.tec.id },
      { maquina_id: otra.id, titulo: 'Tensado de correa', requiere_loto: true, responsable_id: x.tec.id },
    ]) expect((await x.sup.c.post('/api/ordenes', { ...t, fecha_programada: '2030-02-01', duracion_estimada_min: 60, programa_id: pid })).statusCode).toBe(201);
    const ords = (await x.sup.c.get(`/api/programas/${pid}`)).json().ordenes as { id: string; titulo: string; codigo: string }[];
    const o = (t: string) => ords.find((k) => k.titulo === t)!.id;
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('programa_id', '=', pid).execute();
    // v0.17.0: la carta Gantt ya no crea bloqueos grupales (cada trabajo lleva el suyo). Un grupal que ya exista sigue funcionando:
    // se crea aquí directo en la base para comprobar que se puede terminar y cerrar.
    const codigoG = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('LOTO') AS c`.execute(app.db)).rows[0]!.c;
    const pl = await app.db.insertInto('permiso_loto').values({ codigo: codigoG, maquina_id: x.maquina.id, grupal: true, programa_id: pid, iniciado_por: x.sup.id, prevencionistas_avisados: 1 })
      .returningAll().executeTakeFirstOrThrow();
    for (const t of ['Cambio de rodamientos', 'Revisión de motor']) await app.db.insertInto('permiso_loto_orden').values({ permiso_loto_id: pl.id, orden_id: o(t), agregado_por: x.sup.id }).execute();
    await app.db.updateTable('orden_trabajo').set({ estado: 'ESPERA_BLOQUEO' }).where('id', 'in', [o('Cambio de rodamientos'), o('Revisión de motor')]).execute();
    expect(pl.grupal).toBe(true);
    // La orden cubierta no abre otro permiso.
    expect((await x.tec.c.post(`/api/ordenes/${o('Revisión de motor')}/loto/iniciar`, {})).json().error.codigo).toBe('ESTADO');
    const detOrden = (await x.tec2.c.get(`/api/ordenes/${o('Cambio de rodamientos')}`)).json();
    expect(detOrden.estado).toBe('ESPERA_BLOQUEO');
    expect(detOrden.loto[0].ordenes_cubiertas).toHaveLength(2);
    // Los bloqueos los declara el técnico de turno (no el ejecutor de horario administrativo).
    const terminar = { candados: 'C-10', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK };
    expect((await x.tec2.c.post(`/api/ordenes/${o('Cambio de rodamientos')}/loto/terminar`, terminar)).json().error.codigo).toBe('NO_TURNO');
    expect((await x.tec.c.post(`/api/ordenes/${o('Cambio de rodamientos')}/loto/terminar`, terminar)).statusCode).toBe(200);
    // Cada ejecutor pone su candado; el supervisor el suyo; prevención firma una vez y ambas órdenes pasan a ejecución.
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-A' })).statusCode).toBe(201);
    expect((await x.tec.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-B' })).statusCode).toBe(201);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'SUP-G' })).statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/ordenes/${o('Revisión de motor')}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    const estados = await app.db.selectFrom('orden_trabajo').select(['id', 'estado']).where('programa_id', '=', pid).execute();
    expect(estados.filter((k) => k.estado === 'EN_EJECUCION').map((k) => k.id).sort()).toEqual([o('Cambio de rodamientos'), o('Revisión de motor')].sort());
    // Una orden termina con su propio candado retirado; la otra sigue protegida por el mismo bloqueo.
    const fin = { credencial: cred, trabajo_realizado: 'Listo', retiro_candados: true };
    const t1 = await x.tec.c.post(`/api/ordenes/${o('Revisión de motor')}/terminar`, fin);
    expect(t1.statusCode).toBe(200);
    expect(t1.json().advertencia).toMatch(/sigue vigente/);
    expect((await app.db.selectFrom('permiso_loto').select('retiro_declarado_en').where('id', '=', pl.id).executeTakeFirstOrThrow()).retiro_declarado_en).toBeNull();
    // Retirar un candado del grupo antes de terminar su orden está permitido (se declara), pero el permiso no se cierra con órdenes abiertas.
    expect((await x.tec2.c.post(`/api/ordenes/${o('Cambio de rodamientos')}/terminar`, { ...fin, retiro_candados: false })).statusCode).toBe(400);
    expect((await x.tec2.c.post(`/api/ordenes/${o('Cambio de rodamientos')}/terminar`, fin)).statusCode).toBe(200);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).json().permiso_cerrado).toBe(true);
    const prog2 = (await x.sup.c.get(`/api/programas/${pid}`)).json();
    expect(prog2.bloqueos).toHaveLength(1);
    expect(prog2.bloqueos[0].retiro_declarado_en).not.toBeNull();
  });
  it('carta Gantt v0.17.0: un bloqueo y una caja departamental por trabajo, según procedimiento o lo que decide el técnico', async () => {
    const x = await escenario();
    const otra = (await admin.post('/api/admin/maquinas', { area_id: x.area.id, codigo: `LCT-${n}`, nombre: `Secador ${n}` })).json();
    const pid = (await x.sup.c.post('/api/programas', { titulo: 'Detención por trabajo', fecha: '2030-02-02' })).json().id;
    for (const t of [
      { maquina_id: x.maquina.id, titulo: 'Lubricación estaciones', requiere_loto: true, responsable_id: x.tec2.id },
      { maquina_id: x.maquina.id, titulo: 'Revisión sensores puertas', requiere_loto: true, responsable_id: x.tec2.id },
      { maquina_id: x.maquina.id, titulo: 'Limpieza tablero exterior', requiere_loto: false, responsable_id: x.tec2.id },
      { maquina_id: otra.id, titulo: 'Cambio flexible regadera', requiere_loto: true, responsable_id: x.tec2.id },
    ]) expect((await x.sup.c.post('/api/ordenes', { ...t, fecha_programada: '2030-02-02', duracion_estimada_min: 60, programa_id: pid })).statusCode).toBe(201);
    const ords = (await x.sup.c.get(`/api/programas/${pid}`)).json().ordenes as { id: string; titulo: string; codigo: string }[];
    const o = (t: string) => ords.find((k) => k.titulo === t)!.id;
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('programa_id', '=', pid).execute();
    // Un trabajo que no interviene el equipo no pide bloqueo, y nada se crea si uno falla.
    expect((await x.sup.c.post(`/api/programas/${pid}/bloqueos`, { ordenes_ids: [o('Lubricación estaciones'), o('Limpieza tablero exterior')] })).statusCode).toBe(400);
    expect(await app.db.selectFrom('permiso_loto').select('id').where('orden_id', '=', o('Lubricación estaciones')).executeTakeFirst()).toBeUndefined();
    const r = await x.sup.c.post(`/api/programas/${pid}/bloqueos`, { ordenes_ids: [o('Lubricación estaciones'), o('Revisión sensores puertas'), o('Cambio flexible regadera')] });
    expect(r.statusCode).toBe(201);
    const permisos = r.json().permisos as { id: string; codigo: string; orden_id: string }[];
    expect(permisos).toHaveLength(3);
    expect(new Set(permisos.map((k) => k.codigo)).size).toBe(3);
    // Cada orden tiene SU permiso (no grupal) y queda esperando su bloqueo.
    for (const k of permisos) {
      const pl = await app.db.selectFrom('permiso_loto').selectAll().where('id', '=', k.id).executeTakeFirstOrThrow();
      expect(pl).toMatchObject({ grupal: false, orden_id: k.orden_id, programa_id: pid });
      expect((await app.db.selectFrom('orden_trabajo').select('estado').where('id', '=', k.orden_id).executeTakeFirstOrThrow()).estado).toBe('ESPERA_BLOQUEO');
    }
    // Prevención recibe un solo aviso con la lista de permisos.
    const avisos = await app.db.selectFrom('notificacion as no').innerJoin('notificacion_destinatario as nd', 'nd.notificacion_id', 'no.id').select(['no.titulo', 'no.cuerpo'])
      .where('nd.usuario_id', '=', x.prev.id).where('no.tipo', '=', 'SOLICITUD_BLOQUEO').where('no.titulo', 'like', '%programa%').execute();
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.cuerpo).toContain('caja departamental');
    // v0.17.2 (Luis): las cajas no tienen número; SIGI ya no la pide. Si alguien la indica por la API, se guarda.
    const sinCaja = { candados: 'C-1', llaves_en_caja: true, metodologia: METODOLOGIA_OK };
    expect((await x.tec.c.post(`/api/ordenes/${o('Lubricación estaciones')}/loto/terminar`, sinCaja)).statusCode).toBe(200);
    expect((await x.tec.c.post(`/api/ordenes/${o('Revisión sensores puertas')}/loto/terminar`, { ...sinCaja, candados: 'C-2', caja_departamental: 'Caja 2 · puertas' })).statusCode).toBe(200);
    const cajas = await app.db.selectFrom('permiso_loto').select(['orden_id', 'caja_departamental']).where('programa_id', '=', pid).execute();
    expect(cajas.find((k) => k.orden_id === o('Lubricación estaciones'))!.caja_departamental).toBeNull();
    expect(cajas.find((k) => k.orden_id === o('Revisión sensores puertas'))!.caja_departamental).toBe('Caja 2 · puertas');
    // Los candados de un trabajo no se mezclan con los del otro: cada caja tiene los suyos.
    const p1 = permisos.find((k) => k.orden_id === o('Lubricación estaciones'))!; const p2 = permisos.find((k) => k.orden_id === o('Revisión sensores puertas'))!;
    // v0.17.3 (Luis): para firmar basta el bloqueo del técnico de turno; los candados personales van después, en las argollas.
    expect((await x.sup.c.post(`/api/loto/${p1.id}/candado-supervisor`, { candado: 'SUP-1' })).statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/ordenes/${o('Lubricación estaciones')}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    expect((await x.tec2.c.post(`/api/loto/${p1.id}/candados`, { candado: 'CP-A' })).statusCode).toBe(201);
    // Verificador: II = técnico de turno que bloqueó (no quien pidió), IV = quienes ejecutan la tarea, V = supervisor y prevención.
    const nombre = async (id: string) => { const q = await app.db.selectFrom('usuario').select(['nombres', 'apellidos']).where('id', '=', id).executeTakeFirstOrThrow(); return `${q.nombres} ${q.apellidos}`; };
    const v = (await x.prev.c.get(`/api/loto/${p1.id}/verificador`)).json();
    expect(v.ejecutantes.map((q: { nombre: string }) => q.nombre)).toEqual([await nombre(x.tec.id)]);
    expect(v.ejecutantes[0].candados).toEqual(['C-1']);
    expect(v.autorizacion.supervisor_trabajo.nombre).toBe(await nombre(x.sup.id));
    expect(v.autorizacion.prevencion.nombre).toBe(await nombre(x.prev.id));
    expect(v.trabajadores).toMatchObject([{ nombre: await nombre(x.tec2.id), candado: 'CP-A' }]);
    // En el otro trabajo aún nadie pone su candado: igual aparece quien ejecuta y, como supervisor, quien pidió el bloqueo.
    const v2 = (await x.prev.c.get(`/api/loto/${p2.id}/verificador`)).json();
    expect(v2.trabajadores).toMatchObject([{ nombre: await nombre(x.tec2.id), candado: null }]);
    expect(v2.autorizacion.supervisor_trabajo.nombre).toBe(await nombre(x.sup.id));
    expect(v2.encabezado.supervisor).toBe(await nombre(x.sup.id));
    // Firmar un trabajo no inicia los demás.
    const est = await app.db.selectFrom('orden_trabajo').select(['id', 'estado']).where('programa_id', '=', pid).execute();
    expect(est.find((k) => k.id === o('Lubricación estaciones'))!.estado).toBe('EN_EJECUCION');
    expect(est.find((k) => k.id === o('Revisión sensores puertas'))!.estado).toBe('ESPERA_BLOQUEO');
    expect((await x.tec2.c.get(`/api/loto/${p2.id}/candados`)).json().candados).toHaveLength(0);
    // El programa lista un bloqueo por trabajo con su caja.
    const prog = (await x.sup.c.get(`/api/programas/${pid}`)).json();
    expect(prog.bloqueos).toHaveLength(3);
    expect(prog.bloqueos.find((k: { orden_id: string }) => k.orden_id === o('Revisión sensores puertas')).caja_departamental).toBe('Caja 2 · puertas');
  });
  it('v0.17.0: sin procedimiento se bloquea solo la parte de la máquina que se interviene, no la máquina entera', async () => {
    const x = await escenario();
    const base = { tipo_energia: 'ELECTRICA', dispositivo: 'Interruptor', instrucciones: 'Abrir y bloquear', metodo_verificacion: 'Detector de tensión' };
    const pS = (await x.prev.c.post(`/api/maquinas/${x.maquina.id}/seguridad/puntos`, { ...base, codigo: 'S1', parte: 'Stacker', ubicacion: 'TG-5', descripcion: 'Motor del stacker' })).json();
    const pM = (await x.prev.c.post(`/api/maquinas/${x.maquina.id}/seguridad/puntos`, { ...base, codigo: 'M1', parte: 'Moldeadora', ubicacion: 'TG-1', descripcion: 'Motor de la moldeadora' })).json();
    expect(pS.parte).toBe('Stacker');
    expect((await x.prev.c.put(`/api/maquinas/${x.maquina.id}/seguridad/ficha`, { energias: ['ELECTRICA'], obligatoria: true })).statusCode).toBe(200);
    const pid = (await x.sup.c.post('/api/programas', { titulo: 'Detención partes', fecha: '2030-02-03' })).json().id;
    const oid = (await x.sup.c.post('/api/ordenes', { maquina_id: x.maquina.id, titulo: 'Revisión de reductor del stacker', requiere_loto: true, responsable_id: x.tec2.id,
      fecha_programada: '2030-02-03', duracion_estimada_min: 60, programa_id: pid })).json().id;
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', oid).execute();
    expect((await x.sup.c.post(`/api/programas/${pid}/bloqueos`, { ordenes_ids: [oid] })).statusCode).toBe(201);
    // El técnico ve que se interviene solo el stacker: su punto es obligatorio, el de la moldeadora no.
    const bp = (await x.tec.c.get(`/api/ordenes/${oid}`)).json().bloqueo_pedido;
    expect(bp.partes).toEqual(['Stacker']);
    expect(bp.puntos.find((q: { id: string }) => q.id === pS.id)).toMatchObject({ de_la_parte: true, obligatorio: true });
    expect(bp.puntos.find((q: { id: string }) => q.id === pM.id)).toMatchObject({ de_la_parte: false, obligatorio: false });
    const url = `/api/ordenes/${oid}/loto/candados-bloqueo`;
    expect((await x.tec.c.post(url, { puntos: [{ punto_id: pM.id, candado: '9' }], caja_departamental: 'Caja stacker', confirmado: true })).json().error.mensaje).toMatch(/S1/);
    // Basta el stacker: la moldeadora no se bloquea y los bloqueos quedan terminados.
    const r = (await x.tec.c.post(url, { puntos: [{ punto_id: pS.id, candado: '5' }], caja_departamental: 'Caja stacker', confirmado: true })).json();
    expect(r).toMatchObject({ terminado: true });
    expect(r.advertencia).toBeNull();
  });
});
