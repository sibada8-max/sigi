import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, PASS, clienteCon, crearEstructura, nuevaApp } from './ayudas';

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
  return { ...e, maquina, prev, tec, tec2, sup };
}

const punto = { codigo: 'P1', ubicacion: 'Tablero TF-1', descripcion: 'Interruptor principal', tipo_energia: 'ELECTRICA', dispositivo: 'Q1',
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
    const terminar = { candados: 'Pinza PZ-1', candado_personal: 'CP-ROJO-07', llaves_en_caja: true };
    // Ficha obligatoria: sin el punto no se terminan los bloqueos (API y base de datos).
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, terminar)).json().error.codigo).toBe('PUNTOS_PENDIENTES');
    await expect(app.db.updateTable('permiso_loto').set({ terminado_en: new Date(), candados: 'x', llaves_en_caja: true }).where('id', '=', pl.id).execute()).rejects.toThrow(/obligatoria/);
    expect((await x.tec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1' })).statusCode).toBe(400); // sin energía cero
    expect((await x.sup.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1', energia_cero: true })).statusCode).toBe(403); // no trabaja en la orden
    expect((await x.tec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-1', energia_cero: true, verificacion: 'Sin tensión en bornes' })).statusCode).toBe(201);
    const t = await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, terminar);
    expect(t.statusCode).toBe(200);
    expect(t.json().advertencia).toBeNull();
    expect((await x.tec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: pa.id, candado: 'PZ-2', energia_cero: true })).statusCode).toBe(409);
    // El ejecutor pone su candado personal; quien no trabaja en la orden no puede.
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-AZUL-03' })).statusCode).toBe(201);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-AZUL-04' })).statusCode).toBe(409);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-9' })).statusCode).toBe(403);
    expect((await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    const det = (await x.prev.c.get(`/api/loto/${pl.id}/candados`)).json();
    expect(det.puntos[0]).toMatchObject({ codigo: 'P1', candado: 'PZ-1', verificacion: 'Sin tensión en bornes' });
    expect(det.candados.map((c: { candado: string }) => c.candado)).toEqual(['CP-ROJO-07', 'CP-AZUL-03']);
    // No se cierra el trabajo mientras el ejecutor tenga su candado puesto; nada queda a medias.
    const fin = { credencial: cred, trabajo_realizado: 'Contactores reemplazados', retiro_candados: true };
    const bloqueado = await x.tec.c.post(`/api/ordenes/${oid}/terminar`, fin);
    expect(bloqueado.json().error.codigo).toBe('CANDADOS_ACTIVOS');
    expect(bloqueado.json().error.mensaje).toMatch(/Prueba Usuario/);
    expect((await x.tec.c.get(`/api/loto/${pl.id}/candados`)).json().candados.filter((c: { retirado_en: string | null }) => !c.retirado_en)).toHaveLength(2);
    await expect(app.db.updateTable('permiso_loto').set({ retiro_declarado_en: new Date(), retiro_declarado_por: x.tec.id }).where('id', '=', pl.id).execute()).rejects.toThrow(/candados personales/);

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
    expect((await x.tec.c.post(`/api/ordenes/${oid}/terminar`, fin)).statusCode).toBe(200);
    const final = (await x.tec.c.get(`/api/loto/${pl.id}/candados`)).json();
    expect(final.permiso.retiro_declarado_en).not.toBeNull();
    expect(final.candados.map((k: { retiro_modo: string }) => k.retiro_modo)).toEqual(['PROPIO', 'EXCEPCIONAL']);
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
    const t = await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, { candados: 'C-1', candado_personal: 'CP-1', llaves_en_caja: true });
    expect(t.json().advertencia).toMatch(/no tiene ficha/);
    await x.tec2.c.post(`/api/loto/${pl.id}/candados`, { candado: 'CP-2' });
    await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true });
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: { password: 'mala-clave-123' }, confirma_retiro: true })).statusCode).toBe(401);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).statusCode).toBe(200);
    expect((await x.tec2.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).statusCode).toBe(409);
    expect((await x.tec.c.post(`/api/ordenes/${oid}/terminar`, { credencial: cred, trabajo_realizado: 'Sin novedades', retiro_candados: true })).statusCode).toBe(200);
  });
});
