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

async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `PVN${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `PR-${n}`, nombre: `Prensa ${n}` })).json();
  const alc = [{ planta_id: e.planta.id }];
  const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
  const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
  return { ...e, maquina, prev, tec, sup };
}

const peligro = { peligro: 'Energía eléctrica en tablero', riesgo: 'Electrocución', probabilidad: 3, consecuencia: 5, controles: 'Bloqueo LOTO y verificación de energía cero' };

describe('Matrices de riesgo con versiones (9.1)', () => {
  it('borrador editable, publicación, nueva versión con motivo y versión anterior obsoleta e inmutable', async () => {
    const x = await escenario();
    expect((await x.tec.c.post('/api/matrices', { titulo: 'Tablero', peligros: [peligro] })).statusCode).toBe(403);
    const r = await x.prev.c.post('/api/matrices', { titulo: 'Mantención tablero eléctrico', actividad: 'Cambio de contactores', maquinas: [x.maquina.id], peligros: [] });
    expect(r.statusCode).toBe(201);
    const v1 = r.json();
    expect(v1).toMatchObject({ version: 1, estado: 'BORRADOR' });
    // Sin peligros no se publica.
    expect((await x.prev.c.post(`/api/matrices/${v1.id}/publicar`, {})).statusCode).toBe(400);
    // El técnico no ve borradores.
    expect((await x.tec.c.get(`/api/matrices/${v1.id}`)).statusCode).toBe(404);
    const ed = await x.prev.c.put(`/api/matrices/${v1.id}`, { titulo: 'Mantención tablero eléctrico', maquinas: [x.maquina.id], peligros: [peligro, { ...peligro, peligro: 'Arco eléctrico', probabilidad: 2 }] });
    expect(ed.statusCode).toBe(200);
    expect(ed.json().peligros.map((p: { nivel: number }) => p.nivel)).toEqual([15, 10]);
    expect((await x.prev.c.post(`/api/matrices/${v1.id}/publicar`, {})).json()).toMatchObject({ estado: 'VIGENTE' });
    // Vigente: no se edita (API y base de datos).
    expect((await x.prev.c.put(`/api/matrices/${v1.id}`, { titulo: 'Otro', peligros: [peligro] })).statusCode).toBe(409);
    await expect(app.db.updateTable('matriz_riesgo').set({ titulo: 'Alterada' }).where('id', '=', v1.id).execute()).rejects.toThrow(/no se modifica/);
    await expect(app.db.updateTable('matriz_peligro').set({ controles: 'Ninguno' }).where('matriz_id', '=', v1.id).execute()).rejects.toThrow(/borrador/);
    await expect(app.db.deleteFrom('matriz_riesgo').where('id', '=', v1.id).execute()).rejects.toThrow(/no se eliminan/);
    // El técnico ve la vigente y la encuentra por máquina.
    expect((await x.tec.c.get(`/api/matrices?maquina_id=${x.maquina.id}`)).json().map((m: { id: string }) => m.id)).toEqual([v1.id]);

    const nv = await x.prev.c.post(`/api/matrices/${v1.id}/nueva-version`);
    expect(nv.statusCode).toBe(201);
    expect(nv.json()).toMatchObject({ version: 2, estado: 'BORRADOR', codigo: v1.codigo });
    expect((await x.prev.c.post(`/api/matrices/${v1.id}/nueva-version`)).statusCode).toBe(409);
    expect((await x.prev.c.post(`/api/matrices/${nv.json().id}/publicar`, {})).statusCode).toBe(400); // falta motivo
    const pub = await x.prev.c.post(`/api/matrices/${nv.json().id}/publicar`, { motivo_cambio: 'Se agrega control de arco eléctrico' });
    expect(pub.json().versiones.map((v: { version: number; estado: string }) => `${v.version}:${v.estado}`)).toEqual(['2:VIGENTE', '1:OBSOLETA']);
    expect(pub.json().peligros).toHaveLength(2);
    const ev = await app.db.selectFrom('evento').select('tipo').where('entidad', '=', 'matriz_riesgo').where('entidad_id', 'in', [v1.id, nv.json().id]).execute();
    expect(ev.map((e) => e.tipo)).toEqual(expect.arrayContaining(['MATRIZ_CREADA', 'MATRIZ_PUBLICADA', 'MATRIZ_NUEVA_VERSION']));
  });
});

describe('Procedimientos de trabajo (9.2)', () => {
  it('se publica con secuencia o PDF, se asocia a máquinas y a su matriz', async () => {
    const x = await escenario();
    const m = (await x.prev.c.post('/api/matrices', { titulo: 'Matriz prensa', maquinas: [x.maquina.id], peligros: [peligro] })).json();
    const base = { nombre_actividad: 'Cambio de rodamientos', equipos: 'Prensa', herramientas: 'Extractor', epp: 'Casco, guantes, lentes',
      riesgos: 'Atrapamiento', medidas_preventivas: 'LOTO', condiciones_seguridad: 'Máquina detenida', responsables: 'Técnico mecánico', maquinas: [x.maquina.id], matriz_familia_id: m.familia_id };
    const p = await x.prev.c.post('/api/procedimientos', base);
    expect(p.statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/procedimientos/${p.json().id}/publicar`, {})).statusCode).toBe(400);
    await x.prev.c.put(`/api/procedimientos/${p.json().id}`, { ...base, secuencia: ['Bloquear según LOTO', 'Verificar energía cero', 'Retirar rodamiento'] });
    const pub = await x.prev.c.post(`/api/procedimientos/${p.json().id}/publicar`, {});
    expect(pub.json()).toMatchObject({ estado: 'VIGENTE', secuencia: ['Bloquear según LOTO', 'Verificar energía cero', 'Retirar rodamiento'], matriz_nombre: expect.stringContaining('Matriz prensa') });
    expect((await x.tec.c.get(`/api/procedimientos?maquina_id=${x.maquina.id}`)).json()).toHaveLength(1);
    await expect(app.db.updateTable('procedimiento_trabajo').set({ epp: 'Ninguno' }).where('id', '=', p.json().id).execute()).rejects.toThrow(/no se modifica/);
  });
});

describe('Ficha de energías y puntos de aislamiento (10)', () => {
  it('registra energías y puntos; los cambios de otros quedan pendientes de revisión de prevención', async () => {
    const x = await escenario();
    expect((await x.tec.c.put(`/api/maquinas/${x.maquina.id}/seguridad/ficha`, { energias: ['ELECTRICA'] })).statusCode).toBe(403);
    // Obligatoria sin puntos: no.
    expect((await x.prev.c.put(`/api/maquinas/${x.maquina.id}/seguridad/ficha`, { energias: ['ELECTRICA', 'NEUMATICA'], obligatoria: true })).statusCode).toBe(400);
    const punto = { codigo: 'E-01', ubicacion: 'Tablero TG-1', descripcion: 'Interruptor general', tipo_energia: 'ELECTRICA', dispositivo: 'Seccionador con porta candado',
      instrucciones: 'Abrir seccionador y colocar candado y tarjeta', metodo_verificacion: 'Probar arranque y medir tensión cero con multímetro' };
    const p1 = await x.prev.c.post(`/api/maquinas/${x.maquina.id}/seguridad/puntos`, punto);
    expect(p1.statusCode).toBe(201);
    expect((await x.prev.c.post(`/api/maquinas/${x.maquina.id}/seguridad/puntos`, { ...punto, codigo: 'e-01' })).statusCode).toBe(409);
    expect((await x.prev.c.put(`/api/maquinas/${x.maquina.id}/seguridad/ficha`, { energias: ['ELECTRICA', 'NEUMATICA'], obligatoria: true })).statusCode).toBe(200);
    let f = (await x.tec.c.get(`/api/maquinas/${x.maquina.id}/seguridad`)).json();
    expect(f.ficha).toMatchObject({ obligatoria: true, energias: ['ELECTRICA', 'NEUMATICA'] });
    expect(f.ficha.revisada_por).toBe(x.prev.id);
    expect(f.puntos).toHaveLength(1);
    // No se puede dejar sin puntos una ficha obligatoria.
    expect((await x.prev.c.put(`/api/seguridad/puntos/${p1.json().id}`, { ...punto, activo: false })).statusCode).toBe(409);
    // El administrador (sin loto.autorizar) puede cargar puntos, pero la ficha vuelve a quedar pendiente de revisión.
    expect((await admin.post(`/api/maquinas/${x.maquina.id}/seguridad/puntos`, { ...punto, codigo: 'N-01', tipo_energia: 'NEUMATICA', descripcion: 'Válvula de corte de aire' })).statusCode).toBe(201);
    f = (await x.tec.c.get(`/api/maquinas/${x.maquina.id}/seguridad`)).json();
    expect(f.ficha.revisada_por).toBeNull();
    expect(f.puntos.map((p: { codigo: string }) => p.codigo)).toEqual(['E-01', 'N-01']);
    await expect(app.db.deleteFrom('punto_aislamiento').where('id', '=', p1.json().id).execute()).rejects.toThrow();
    const ev = Number((await sql<{ n: string }>`SELECT count(*) AS n FROM evento WHERE maquina_id = ${x.maquina.id} AND tipo LIKE 'PUNTO_AISLAMIENTO%'`.execute(app.db)).rows[0]!.n);
    expect(ev).toBe(2);
  });
});

describe('Ejecutores de la orden con su matriz y procedimiento (pedido de planta)', () => {
  it('cada ejecutor recibe el aviso, ve la orden como propia con la matriz y el procedimiento vigentes, y se congela la versión al iniciar', async () => {
    const x = await escenario();
    const alc = [{ planta_id: x.planta.id }];
    const tec2 = await clienteCon(app, ['TECNICO_MECANICO_ADM'], { alcances: alc, especialidad: 'MEC' });
    const op = await clienteCon(app, ['OPERADOR'], { alcances: alc });
    const m = (await x.prev.c.post('/api/matrices', { titulo: 'Matriz stacker', maquinas: [x.maquina.id], peligros: [peligro] })).json();
    const proc = (await x.prev.c.post('/api/procedimientos', { nombre_actividad: 'Cambio de rodillos', secuencia: ['Bloquear', 'Verificar energía cero', 'Cambiar'], epp: 'Guantes', maquinas: [x.maquina.id] })).json();
    const orden = { maquina_id: x.maquina.id, titulo: 'Cambio de rodillos stacker', fecha_programada: '2030-01-15', duracion_estimada_min: 120, requiere_loto: false,
      responsable_id: x.tec.id, ejecutores_ids: [tec2.id], matriz_familia_id: m.familia_id, procedimiento_familia_id: proc.familia_id };
    // Solo se asocian documentos publicados.
    expect((await x.sup.c.post('/api/ordenes', orden)).statusCode).toBe(400);
    await x.prev.c.post(`/api/matrices/${m.id}/publicar`, {});
    await x.prev.c.post(`/api/procedimientos/${proc.id}/publicar`, {});
    // Un ejecutor sin permiso para ejecutar órdenes se rechaza.
    expect((await x.sup.c.post('/api/ordenes', { ...orden, ejecutores_ids: [op.id] })).statusCode).toBe(400);
    const r = await x.sup.c.post('/api/ordenes', orden);
    expect(r.statusCode).toBe(201);
    const id = r.json().id;
    for (const t of [x.tec, tec2]) {
      const n = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as no', 'no.id', 'nd.notificacion_id')
        .select('no.tipo').where('no.orden_id', '=', id).where('nd.usuario_id', '=', t.id).execute();
      expect(n.map((z) => z.tipo)).toContain('ORDEN_ASIGNADA');
    }
    const mias = (await tec2.c.get('/api/ordenes?mias=true&desde=2030-01-01&hasta=2030-01-31')).json();
    expect(mias.map((o: { id: string }) => o.id)).toContain(id);
    const det = (await tec2.c.get(`/api/ordenes/${id}`)).json();
    expect(det.soy_ejecutor).toBe(true);
    expect(det.ejecutores_lista.map((e: { id: string }) => e.id)).toEqual([tec2.id]);
    expect(det.matriz).toMatchObject({ titulo: 'Matriz stacker', version: 1 });
    expect(det.matriz.peligros[0]).toMatchObject({ riesgo: 'Electrocución', nivel: 15 });
    expect(det.procedimiento).toMatchObject({ nombre_actividad: 'Cambio de rodillos', secuencia: ['Bloquear', 'Verificar energía cero', 'Cambiar'] });
    // Al iniciar se registra la versión vigente; una nueva versión posterior no cambia lo que se aplicó.
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', id).execute();
    expect((await tec2.c.post(`/api/ordenes/${id}/iniciar`)).statusCode).toBe(200);
    const v2 = (await x.prev.c.post(`/api/matrices/${m.id}/nueva-version`)).json();
    await x.prev.c.put(`/api/matrices/${v2.id}`, { titulo: 'Matriz stacker v2', peligros: [peligro], maquinas: [x.maquina.id] });
    await x.prev.c.post(`/api/matrices/${v2.id}/publicar`, { motivo_cambio: 'Actualización' });
    const det2 = (await tec2.c.get(`/api/ordenes/${id}`)).json();
    expect(det2.matriz).toMatchObject({ id: m.id, version: 1, estado: 'OBSOLETA' });
    // Cambio de ejecutores solo antes de iniciar.
    expect((await x.sup.c.put(`/api/ordenes/${id}/ejecutores`, { ejecutores_ids: [] })).statusCode).toBe(409);
  });
});
