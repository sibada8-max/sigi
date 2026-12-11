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
const cerca = (a: unknown, b: number, tol = 3) => expect(Math.abs(Number(a) - b)).toBeLessThanOrEqual(tol);

/** Máquina con producción por GPM (4 moldes), operador y jefe de turno con alcance en su área. */
async function escenario(moldes = 4) {
  n += 1;
  const e = await crearEstructura(admin, `GPM${n}`);
  const r = await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `HG-${n}`, nombre: `Hartmann G${n}`, produccion_por_gpm: 'true', piezas_por_golpe: String(moldes) });
  expect(r.statusCode).toBe(201);
  const maquina = r.json();
  const alcances = [{ planta_id: e.planta.id, nave_id: e.nave.id, area_id: e.area.id }];
  const op = (await clienteCon(app, ['OPERADOR'], { alcances })).c;
  const jefe = (await clienteCon(app, ['SUPERVISOR_TURNO'], { alcances })).c;
  return { ...e, maquina, op, jefe };
}

describe('Producción bruta por golpes por minuto', () => {
  it('la migración activa GPM y moldes en Hartmann 1-3 y Keyes 2 de la estructura de planta', async () => {
    const filas = await app.db.selectFrom('maquina as m').innerJoin('area as a', 'a.id', 'm.area_id').innerJoin('nave as nv', 'nv.id', 'a.nave_id')
      .innerJoin('planta as p', 'p.id', 'nv.planta_id').where('p.codigo', '=', 'P1')
      .select(['m.codigo', 'm.produccion_por_gpm', 'm.piezas_por_golpe'])
      .where('m.codigo', 'in', ['HARTMANN-1', 'HARTMANN-2', 'HARTMANN-3', 'KEYES-2', 'TPM-1']).execute();
    const por = Object.fromEntries(filas.map((f) => [f.codigo, f]));
    if (por['HARTMANN-1']) {
      expect(por['HARTMANN-1']!.produccion_por_gpm).toBe(true);
      expect(Number(por['HARTMANN-1']!.piezas_por_golpe)).toBe(3);
      expect(Number(por['HARTMANN-2']!.piezas_por_golpe)).toBe(4);
      expect(por['KEYES-2']!.produccion_por_gpm).toBe(true);
      expect(por['TPM-1']!.produccion_por_gpm).toBe(false);
    }
    const formatos = await app.db.selectFrom('formato_fabricacion').select(['codigo', 'colores']).where('codigo', 'like', 'OVO-%').execute();
    expect(formatos.map((f) => f.codigo).sort()).toEqual(['OVO-20', 'OVO-30']);
    expect(formatos[0]!.colores).toEqual(['Gris', 'Verde', 'Violeta']);
  });

  it('exige GPM al iniciar y calcula golpes y bandejas por tramo descontando detenciones', async () => {
    const { maquina, op } = await escenario(4);
    const sinGpm = await op.post('/api/produccion/registros', { maquina_id: maquina.id });
    expect(sinGpm.statusCode).toBe(400);
    expect(sinGpm.json().error.campos.gpm).toBeTruthy();

    const reg = (await op.post('/api/produccion/registros', { maquina_id: maquina.id, hora_inicio: hace(60), gpm: 60 })).json();
    // Cambio de GPM informado tarde: rige desde hace 30 minutos.
    const cambio = await op.post(`/api/produccion/registros/${reg.id}/gpm`, { gpm: 50, desde: hace(30), observaciones: 'ajuste de velocidad' });
    expect(cambio.statusCode).toBe(201);
    // Detención operacional de 10 minutos dentro del segundo tramo.
    const tipo = (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', 'D-LIMP').executeTakeFirstOrThrow()).id;
    const f = (await op.post('/api/fallas', { maquina_id: maquina.id, tipo_detencion_id: tipo, descripcion: 'Limpieza de moldes', prioridad: 'MEDIA', estado_maquina: 'DETENIDA' })).json();
    await sql`UPDATE detencion SET inicio = now() - interval '20 minutes' WHERE id = ${f.detencion.id}`.execute(app.db);
    await sql`UPDATE detencion SET fin = now() - interval '10 minutes', cerrada_por = ${(await app.db.selectFrom('falla').select('reportado_por').where('id', '=', f.falla.id).executeTakeFirstOrThrow()).reportado_por} WHERE id = ${f.detencion.id}`.execute(app.db);

    const panel = (await op.get('/api/produccion/panel')).json();
    const enPanel = panel.maquinas.find((m: { id: string }) => m.id === maquina.id);
    expect(Number(enPanel.registro_abierto.gpm_actual)).toBe(50);
    expect(Number(enPanel.registro_abierto.piezas_actual)).toBe(4);

    const cierre = await op.post(`/api/produccion/registros/${reg.id}/cerrar`, {});
    expect(cierre.statusCode).toBe(200);
    const c = cierre.json();
    // 60 GPM × 30 min + 50 GPM × (30 − 10) min = 1800 + 1000 = 2800 golpes; × 4 moldes = 11 200 bandejas.
    cerca(c.golpes_brutos, 2800, 5);
    cerca(c.produccion_bruta, 11200, 20);
    expect(Number(c.volumen_producido)).toBe(Number(c.produccion_bruta));
    cerca(c.segundos_marcha, 50 * 60, 5);

    const informe = (await op.get(`/api/produccion/bruta?desde=${reg.fecha_turno}&hasta=${reg.fecha_turno}`)).json();
    const fila = informe.registros.find((r: { id: string }) => r.id === reg.id);
    expect(fila.tramos).toHaveLength(2);
    cerca(fila.tramos[0].golpes, 1800, 3);
    expect(fila.tramos[1].segundos_detenido).toBe(600);
    cerca(fila.golpes, 2800, 5);
  });

  it('valida los cambios de GPM: orden, horas y máquina', async () => {
    const { maquina, op, area } = await escenario();
    const reg = (await op.post('/api/produccion/registros', { maquina_id: maquina.id, hora_inicio: hace(30), gpm: 40 })).json();
    expect((await op.post(`/api/produccion/registros/${reg.id}/gpm`, { gpm: 45, desde: hace(40) })).statusCode).toBe(400); // antes del inicio
    expect((await op.post(`/api/produccion/registros/${reg.id}/gpm`, { gpm: 45, desde: new Date(Date.now() + 3600_000).toISOString() })).statusCode).toBe(400);
    expect((await op.post(`/api/produccion/registros/${reg.id}/gpm`, { gpm: 0 })).statusCode).toBe(400);
    expect((await op.post(`/api/produccion/registros/${reg.id}/gpm`, { gpm: 45, desde: hace(10) })).statusCode).toBe(201);
    expect((await op.post(`/api/produccion/registros/${reg.id}/gpm`, { gpm: 48, desde: hace(20) })).statusCode).toBe(400); // antes del último cambio
    // Los GPM informados no se pueden modificar ni borrar.
    await expect(sql`UPDATE registro_gpm SET gpm = 1 WHERE registro_produccion_id = ${reg.id}`.execute(app.db)).rejects.toThrow();
    await expect(sql`DELETE FROM registro_gpm WHERE registro_produccion_id = ${reg.id}`.execute(app.db)).rejects.toThrow();
    // Una máquina sin GPM no acepta cambios de GPM.
    const otra = (await admin.post('/api/admin/maquinas', { area_id: area.id, codigo: `TPMX-${n}`, nombre: 'TPM X' })).json();
    const r2 = (await op.post('/api/produccion/registros', { maquina_id: otra.id })).json();
    expect((await op.post(`/api/produccion/registros/${r2.id}/gpm`, { gpm: 10 })).statusCode).toBe(409);
    const ev = await app.db.selectFrom('evento').select('tipo').where('entidad_id', '=', reg.id).execute();
    expect(ev.map((e) => e.tipo)).toEqual(expect.arrayContaining(['PRODUCCION_INICIADA', 'GPM_CAMBIADO']));
  });

  it('no deja cerrar un registro de máquina GPM sin golpes por minuto informados', async () => {
    const { maquina, op } = await escenario();
    await admin.put(`/api/admin/maquinas/${maquina.id}`, { ...maquina, produccion_por_gpm: 'false', piezas_por_golpe: '4' });
    const reg = (await op.post('/api/produccion/registros', { maquina_id: maquina.id })).json();
    await admin.put(`/api/admin/maquinas/${maquina.id}`, { ...maquina, produccion_por_gpm: 'true', piezas_por_golpe: '4' });
    expect((await op.post(`/api/produccion/registros/${reg.id}/cerrar`, {})).statusCode).toBe(400);
    expect((await op.post(`/api/produccion/registros/${reg.id}/gpm`, { gpm: 30 })).statusCode).toBe(201);
    expect((await op.post(`/api/produccion/registros/${reg.id}/cerrar`, {})).statusCode).toBe(200);
  });

  it('el jefe de turno crea formatos y los asigna: el cambio de formato abre un tramo con sus bandejas por golpe', async () => {
    const { maquina, op, jefe } = await escenario(1);
    // El operador no crea ni asigna formatos.
    expect((await op.post('/api/produccion/formatos', { nombre: 'MZ calibre 1', piezas_por_golpe: 6 })).statusCode).toBe(403);
    const mz = await jefe.post('/api/produccion/formatos', { nombre: 'MZ calibre 1', piezas_por_golpe: 6, maquinas: [maquina.id] });
    expect(mz.statusCode).toBe(201);
    expect(mz.json().codigo).toBe('MZ-CALIBRE-1');
    const palta = (await jefe.post('/api/produccion/formatos', { nombre: 'Bandeja palta', piezas_por_golpe: 2, colores: ['verde', 'Gris'], maquinas: [maquina.id] })).json();
    const ajeno = (await jefe.post('/api/produccion/formatos', { nombre: 'Otro formato', piezas_por_golpe: 9 })).json();

    expect((await op.post(`/api/produccion/maquinas/${maquina.id}/formato`, { formato_id: mz.json().id })).statusCode).toBe(403);
    expect((await jefe.post(`/api/produccion/maquinas/${maquina.id}/formato`, { formato_id: ajeno.id })).statusCode).toBe(400); // no habilitado
    expect((await jefe.post(`/api/produccion/maquinas/${maquina.id}/formato`, { formato_id: mz.json().id })).statusCode).toBe(201);

    const reg = (await op.post('/api/produccion/registros', { maquina_id: maquina.id, hora_inicio: hace(20), gpm: 30 })).json();
    // Formato con colores: el color es obligatorio y debe ser uno de los del formato.
    expect((await jefe.post(`/api/produccion/maquinas/${maquina.id}/formato`, { formato_id: palta.id })).statusCode).toBe(400);
    expect((await jefe.post(`/api/produccion/maquinas/${maquina.id}/formato`, { formato_id: palta.id, color: 'Rojo' })).statusCode).toBe(400);
    const asig = await jefe.post(`/api/produccion/maquinas/${maquina.id}/formato`, { formato_id: palta.id, color: 'verde', observaciones: 'Cambio de pedido' });
    expect(asig.statusCode).toBe(201);
    expect(asig.json().tramo.color).toBe('Verde');
    expect(Number(asig.json().tramo.gpm)).toBe(30);

    const panel = (await op.get('/api/produccion/panel')).json().maquinas.find((m: { id: string }) => m.id === maquina.id);
    expect(panel.formato_actual.nombre).toBe('Bandeja palta');
    expect(Number(panel.registro_abierto.piezas_actual)).toBe(2);

    const c = (await op.post(`/api/produccion/registros/${reg.id}/cerrar`, {})).json();
    // 20 min × 30 GPM = 600 golpes; MZ (6) los primeros ~20 min, palta (2) los últimos segundos.
    cerca(c.golpes_brutos, 600, 3);
    cerca(c.produccion_bruta, 3600, 25);
    const informe = (await op.get(`/api/produccion/bruta?desde=${reg.fecha_turno}`)).json().registros.find((r: { id: string }) => r.id === reg.id);
    expect(informe.tramos.map((t: { formato: string }) => t.formato)).toEqual(['MZ calibre 1', 'Bandeja palta']);
  });
});
