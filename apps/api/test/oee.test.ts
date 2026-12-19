import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
let n = 0;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const cerca = (a: unknown, b: number, tol = 0.01) => expect(Math.abs(Number(a) - b)).toBeLessThanOrEqual(tol);

/** Componentes del OEE de los últimos 90 minutos de una máquina. */
async function componentes(maquina: string) {
  return (await sql<Record<string, string>>`SELECT * FROM sigi_oee_componentes(${maquina}::uuid, now() - interval '90 minutes', now())`.execute(app.db)).rows[0]!;
}

/** Máquina GPM (4 moldes, 60 GPM nominal) con 60 min de registro a 50 GPM, limpieza de 10 min y falla mecánica de 5 min. */
async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `OEE${n}`);
  const r = await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `HO-${n}`, nombre: `Hartmann O${n}`, produccion_por_gpm: 'true', piezas_por_golpe: '4', gpm_nominal: '60' });
  expect(r.statusCode).toBe(201);
  const maquina = r.json();
  const alcances = [{ planta_id: e.planta.id, nave_id: e.nave.id, area_id: e.area.id }];
  const op = await clienteCon(app, ['OPERADOR'], { alcances });
  const sup = await clienteCon(app, ['SUPERVISOR_TURNO'], { alcances });
  const reg = (await op.c.post('/api/produccion/registros', { maquina_id: maquina.id, hora_inicio: hace(60), gpm: 50 })).json();
  const tipo = async (c: string) => (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', c).executeTakeFirstOrThrow()).id;
  const detener = async (codigoTipo: string, desdeMin: number, hastaMin: number) => {
    const f = (await op.c.post('/api/fallas', { maquina_id: maquina.id, tipo_detencion_id: await tipo(codigoTipo), descripcion: 'Detención de prueba', prioridad: 'MEDIA', estado_maquina: 'DETENIDA' })).json();
    await sql`UPDATE detencion SET inicio = now() - make_interval(mins => ${desdeMin}), fin = now() - make_interval(mins => ${hastaMin}), cerrada_por = ${op.id}::uuid WHERE id = ${f.detencion.id}`.execute(app.db);
  };
  await detener('F-MEC', 50, 45);
  await detener('D-LIMP', 20, 10);
  return { ...e, maquina, op, sup, reg };
}

describe('OEE e indicadores de mantenimiento (BEST / Plan K2)', () => {
  it('calcula disponibilidad, rendimiento, calidad, MTBF y MTTR con las detenciones, el GPM y el rechazo', async () => {
    const x = await escenario();
    // Solo control de calidad registra el rechazo, y solo con el registro cerrado.
    const calidad = await clienteCon(app, ['CONTROL_CALIDAD']);
    expect((await calidad.c.post(`/api/calidad/registros/${x.reg.id}/rechazo`, { piezas_rechazadas: 900 })).statusCode).toBe(409);
    expect((await x.op.c.post(`/api/produccion/registros/${x.reg.id}/cerrar`, {})).statusCode).toBe(200);
    expect((await x.op.c.post(`/api/calidad/registros/${x.reg.id}/rechazo`, { piezas_rechazadas: 900 })).statusCode).toBe(403);
    expect((await x.sup.c.post(`/api/calidad/registros/${x.reg.id}/rechazo`, { piezas_rechazadas: 900 })).statusCode).toBe(403);
    expect((await admin.post(`/api/calidad/registros/${x.reg.id}/rechazo`, { piezas_rechazadas: 900 })).statusCode).toBe(403);
    expect((await calidad.c.post(`/api/calidad/registros/${x.reg.id}/rechazo`, { piezas_rechazadas: 99_999 })).statusCode).toBe(400);
    expect((await calidad.c.post(`/api/calidad/registros/${x.reg.id}/rechazo`, { piezas_rechazadas: 500, causa_rechazo: 'Humedad' })).statusCode).toBe(200);
    const corr = await calidad.c.post(`/api/calidad/registros/${x.reg.id}/rechazo`, { piezas_rechazadas: 900, causa_rechazo: 'Bandejas deformes' });
    expect(corr.statusCode).toBe(200);
    expect(Number(corr.json().piezas_rechazadas)).toBe(900);
    expect(corr.json().rechazo_registrado_por).toBe(calidad.id);
    const ev = await app.db.selectFrom('evento').select(['tipo', 'datos']).where('entidad_id', '=', x.reg.id).where('tipo', 'like', 'RECHAZO_%').orderBy('ocurrido_en').execute();
    expect(ev.map((e) => e.tipo)).toEqual(['RECHAZO_REGISTRADO', 'RECHAZO_CORREGIDO']);
    const lista = (await calidad.c.get(`/api/calidad/registros?fecha=${x.reg.fecha_turno}`)).json();
    const fila = lista.find((r: { id: string }) => r.id === x.reg.id);
    expect(fila.unidad).toBe('bandejas');
    expect(fila.causa_rechazo).toBe('Bandejas deformes');

    const c = await componentes(x.maquina.id);
    cerca(c.seg_calendario, 5400, 2);
    cerca(c.seg_planificadas, 0);
    cerca(c.seg_no_planificadas, 900, 2);     // 5 min falla + 10 min limpieza
    cerca(c.seg_tecnicas, 300, 2);
    expect(c.fallas_tecnicas).toBe(1);
    cerca(c.seg_sin_registro, 1800, 2);       // 30 min antes de abrir el registro
    cerca(c.seg_marcha_gpm, 2700, 2);         // 60 − 15 min
    cerca(c.golpes, 2250, 2);                 // 50 GPM × 45 min
    cerca(c.golpes_nominales, 2700, 2);       // 60 GPM × 45 min
    cerca(c.piezas, 9000, 8);
    cerca(c.piezas_rechazadas, 900, 2);

    // Endpoint: hoy, solo esta máquina.
    const r = await x.sup.c.get(`/api/supervision/indicadores/oee?maquina_id=${x.maquina.id}`);
    expect(r.statusCode).toBe(200);
    const i = r.json();
    expect(i.base).toBe('CALENDARIO');
    expect(i.sin_velocidad_nominal).toEqual([]);
    const m = i.por_maquina[0];
    expect(m.aplica_oee).toBe(true);
    cerca(m.mes.rendimiento, 50 / 60, 0.002);
    cerca(m.mes.calidad, 0.9, 0.002);
    expect(m.mes.fallas_tecnicas).toBe(1);
    cerca(m.mes.mttr_seg, 300, 2);
    expect(m.mes.mtbf_seg).toBe(m.mes.seg_operativo);
    cerca(m.mes.oee, m.mes.disponibilidad * m.mes.rendimiento * m.mes.calidad, 0.001);
    expect(i.mes.oee).not.toBeNull();
    expect(i.serie.at(-1).fecha).toBe(i.fecha);
    // Un operador no ve indicadores.
    expect((await x.op.c.get('/api/supervision/indicadores/oee')).statusCode).toBe(403);
  });

  it('las detenciones planificadas salen del tiempo planificado y la base puede ser el tiempo con registro', async () => {
    const x = await escenario();
    await x.op.c.post(`/api/produccion/registros/${x.reg.id}/cerrar`, {});
    const limp = await app.db.selectFrom('tipo_detencion').selectAll().where('codigo', '=', 'D-LIMP').executeTakeFirstOrThrow();
    // Una falla técnica nunca es planificada.
    const mec = await app.db.selectFrom('tipo_detencion').selectAll().where('codigo', '=', 'F-MEC').executeTakeFirstOrThrow();
    expect((await admin.put(`/api/admin/tipos-detencion/${mec.id}`, { ...mec, especialidad_id: mec.especialidad_id ?? '', planificada: 'true' })).statusCode).toBe(400);
    const ok = await admin.put(`/api/admin/tipos-detencion/${limp.id}`, { ...limp, especialidad_id: null, planificada: 'true' });
    expect(ok.statusCode, ok.body).toBe(200);
    try {
      let c = await componentes(x.maquina.id);
      cerca(c.seg_planificadas, 600, 2);
      cerca(c.seg_no_planificadas, 300, 2);
      // Base = tiempo con registro de producción abierto (60 min).
      expect((await admin.put(`/api/admin/plantas/${x.planta.id}`, { ...x.planta, oee_base: 'REGISTRO' })).statusCode).toBe(200);
      c = await componentes(x.maquina.id);
      cerca(c.seg_base, 3600, 2);
      cerca(c.seg_planificadas, 600, 2);
      cerca(c.seg_no_planificadas, 300, 2);
      cerca(c.seg_sin_registro, 0, 1);
      const i = (await x.sup.c.get(`/api/supervision/indicadores/oee?maquina_id=${x.maquina.id}`)).json();
      expect(i.base).toBe('REGISTRO');
      // Sin rechazo informado la calidad es 100 %.
      expect(i.por_maquina[0].mes.calidad).toBe(1);
    } finally {
      await admin.put(`/api/admin/tipos-detencion/${limp.id}`, { ...limp, especialidad_id: null, planificada: 'false' });
    }
  });

  it('sin velocidad nominal no hay rendimiento ni OEE, pero sí disponibilidad, MTBF y MTTR', async () => {
    const x = await escenario();
    await admin.put(`/api/admin/maquinas/${x.maquina.id}`, { ...x.maquina, produccion_por_gpm: 'true', piezas_por_golpe: '4', gpm_nominal: '' });
    const i = (await x.sup.c.get(`/api/supervision/indicadores/oee?maquina_id=${x.maquina.id}`)).json();
    expect(i.sin_velocidad_nominal).toEqual([x.maquina.nombre]);
    const m = i.por_maquina[0];
    expect(m.aplica_oee).toBe(false);
    expect(m.mes.oee).toBeNull();
    expect(m.mes.rendimiento).toBeNull();
    expect(m.mes.disponibilidad).toBeGreaterThan(0);
    expect(m.mes.mttr_seg).not.toBeNull();
    // Un formato con su propia velocidad nominal habilita el OEE de la máquina.
    const f = await x.sup.c.post('/api/produccion/formatos', { nombre: `Ovo OEE ${n}`, gpm_nominal: 55, maquinas: [x.maquina.id] });
    expect(f.statusCode).toBe(201);
    expect(Number(f.json().gpm_nominal)).toBe(55);
    const j = (await x.sup.c.get(`/api/supervision/indicadores/oee?maquina_id=${x.maquina.id}`)).json();
    expect(j.por_maquina[0].aplica_oee).toBe(true);
  });
});
