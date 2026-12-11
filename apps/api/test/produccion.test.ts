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

const tipo = async (codigo: string) => (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', codigo).executeTakeFirstOrThrow()).id;

/** Planta con una máquina y un operador cuyo alcance es esa área. */
async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `PR${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `HARTMANN-${n}`, nombre: `Hartmann ${n}` })).json();
  const op = await clienteCon(app, ['OPERADOR'], { alcances: [{ planta_id: e.planta.id, nave_id: e.nave.id, area_id: e.area.id }] });
  return { ...e, maquina, op: op.c, opId: op.id };
}

const falla = (c: Cliente, maquina_id: string, extra: Record<string, unknown>) =>
  c.post('/api/fallas', { maquina_id, descripcion: 'Motor principal no arranca', prioridad: 'ALTA', estado_maquina: 'DETENIDA', ...extra });

describe('Registro de producción (5.2)', () => {
  it('inicia y cierra un registro calculando el volumen por contadores', async () => {
    const { maquina, op } = await escenario();
    const ini = await op.post('/api/produccion/registros', { maquina_id: maquina.id, contador_inicial: 1000 });
    expect(ini.statusCode).toBe(201);
    expect(ini.json().fecha_turno).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await op.post('/api/produccion/registros', { maquina_id: maquina.id })).statusCode).toBe(409);
    const cierre = await op.post(`/api/produccion/registros/${ini.json().id}/cerrar`, { contador_final: 1450 });
    expect(cierre.statusCode).toBe(200);
    expect(Number(cierre.json().volumen_producido)).toBe(450);
    expect(cierre.json().hora_fin).toBeTruthy();
    expect((await op.post(`/api/produccion/registros/${ini.json().id}/cerrar`, { contador_final: 1500 })).statusCode).toBe(409);
  });

  it('rechaza contador final menor y volumen que no coincide con los contadores', async () => {
    const { maquina, op } = await escenario();
    const id = (await op.post('/api/produccion/registros', { maquina_id: maquina.id, contador_inicial: 500 })).json().id;
    expect((await op.post(`/api/produccion/registros/${id}/cerrar`, { contador_final: 400 })).statusCode).toBe(400);
    expect((await op.post(`/api/produccion/registros/${id}/cerrar`, { contador_final: 600, volumen_producido: 50 })).statusCode).toBe(400);
    expect((await op.post(`/api/produccion/registros/${id}/cerrar`, { contador_final: 600, volumen_producido: 100 })).statusCode).toBe(200);
  });

  it('sin contadores exige el volumen producido', async () => {
    const { maquina, op } = await escenario();
    const id = (await op.post('/api/produccion/registros', { maquina_id: maquina.id })).json().id;
    expect((await op.post(`/api/produccion/registros/${id}/cerrar`, {})).statusCode).toBe(400);
    expect(Number((await op.post(`/api/produccion/registros/${id}/cerrar`, { volumen_producido: 320 })).json().volumen_producido)).toBe(320);
  });

  it('rechaza horas de inicio futuras o demasiado antiguas', async () => {
    const { maquina, op } = await escenario();
    const futuro = new Date(Date.now() + 3600_000).toISOString();
    const viejo = new Date(Date.now() - 13 * 3600_000).toISOString();
    expect((await op.post('/api/produccion/registros', { maquina_id: maquina.id, hora_inicio: futuro })).statusCode).toBe(400);
    expect((await op.post('/api/produccion/registros', { maquina_id: maquina.id, hora_inicio: viejo })).statusCode).toBe(400);
  });

  it('el operador no puede registrar en máquinas fuera de su alcance', async () => {
    const a = await escenario();
    const b = await escenario();
    expect((await a.op.post('/api/produccion/registros', { maquina_id: b.maquina.id })).statusCode).toBe(404);
    expect((await a.op.post('/api/fallas', { maquina_id: b.maquina.id, tipo_detencion_id: await tipo('F-MEC'), descripcion: 'x falla', prioridad: 'ALTA', estado_maquina: 'DETENIDA' })).statusCode).toBe(404);
  });

  it('el tiempo efectivo descuenta el tiempo detenido', async () => {
    const { maquina, op } = await escenario();
    const inicio = new Date(Date.now() - 3600_000).toISOString();
    const reg = (await op.post('/api/produccion/registros', { maquina_id: maquina.id, hora_inicio: inicio, contador_inicial: 0 })).json();
    const f = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('D-LIMP') })).json();
    // Simula que la limpieza empezó hace 20 minutos.
    await sql`UPDATE detencion SET inicio = now() - interval '20 minutes' WHERE id = ${f.detencion.id}`.execute(app.db);
    await op.post(`/api/detenciones/${f.detencion.id}/reanudar`, {});
    const cerrado = (await op.post(`/api/produccion/registros/${reg.id}/cerrar`, { contador_final: 100 })).json();
    expect(cerrado.segundos_totales).toBeGreaterThanOrEqual(3599);
    expect(Math.abs(cerrado.segundos_detenido - 1200)).toBeLessThanOrEqual(3);
  });
});

describe('NOTIFICAR FALLA (5.3)', () => {
  it('una falla técnica genera identificador, detención y solicitud con hora del servidor', async () => {
    const { maquina, op } = await escenario();
    const antes = Date.now();
    const r = await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-ELEC'), prioridad: 'CRITICA' });
    expect(r.statusCode).toBe(201);
    const { falla: f, detencion, solicitud } = r.json();
    expect(f.codigo).toMatch(/^FAL-\d{4}-\d{6}$/);
    expect(solicitud.codigo).toMatch(/^SOL-\d{4}-\d{6}$/);
    expect(solicitud.estado).toBe('FALLA_REPORTADA');
    expect(detencion.categoria).toBe('TECNICA');
    expect(Math.abs(new Date(f.reportado_en).getTime() - antes)).toBeLessThan(60_000);
    const esp = await app.db.selectFrom('solicitud_especialidad as se').innerJoin('especialidad as e', 'e.id', 'se.especialidad_id')
      .select('e.codigo').where('se.solicitud_id', '=', solicitud.id).execute();
    expect(esp.map((x) => x.codigo)).toEqual(['ELEC']);
    const ev = await app.db.selectFrom('evento').select('tipo').where('maquina_id', '=', maquina.id).orderBy('id').execute();
    expect(ev.map((e) => e.tipo)).toEqual(expect.arrayContaining(['DETENCION_INICIADA', 'FALLA_REGISTRADA', 'SOLICITUD_CREADA']));
    const evSol = await app.db.selectFrom('evento').select('tipo').where('solicitud_id', '=', solicitud.id).execute();
    expect(evSol.map((e) => e.tipo)).toEqual(expect.arrayContaining(['SOLICITUD_CREADA']));
  });

  it('una detención operacional no crea solicitud y el operador puede reanudar', async () => {
    const { maquina, op } = await escenario();
    const r = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('D-MP'), descripcion: 'Sin materia prima' })).json();
    expect(r.solicitud).toBeNull();
    expect(r.detencion.categoria).toBe('OPERACIONAL');
    const panel = (await op.get('/api/produccion/panel')).json();
    expect(panel.maquinas.find((m: { id: string }) => m.id === maquina.id).estado).toBe('DETENIDA');
    const rea = await op.post(`/api/detenciones/${r.detencion.id}/reanudar`, { observaciones: 'Llegó el material' });
    expect(rea.statusCode).toBe(200);
    const panel2 = (await op.get('/api/produccion/panel')).json();
    expect(panel2.maquinas.find((m: { id: string }) => m.id === maquina.id).estado).toBe('SIN_REGISTRO');
    expect((await op.post(`/api/detenciones/${r.detencion.id}/reanudar`, {})).statusCode).toBe(409);
  });

  it('una detención técnica no se puede cerrar con "reanudar" (requiere reparación y puesta en marcha)', async () => {
    const { maquina, op } = await escenario();
    const r = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-MEC') })).json();
    const rea = await op.post(`/api/detenciones/${r.detencion.id}/reanudar`, {});
    expect(rea.statusCode).toBe(409);
    expect(rea.json().error.codigo).toBe('REQUIERE_REPARACION');
  });

  it('dos reportes sobre una máquina detenida comparten la detención (sin doble conteo)', async () => {
    const { maquina, op } = await escenario();
    const a = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('D-AJUS') })).json();
    const b = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-MEC') })).json();
    expect(b.detencion.id).toBe(a.detencion.id);
    expect(b.detencion.categoria).toBe('TECNICA'); // se recategoriza: ahora requiere reparación
    const abiertas = await app.db.selectFrom('detencion').select('id').where('maquina_id', '=', maquina.id).where('fin', 'is', null).execute();
    expect(abiertas).toHaveLength(1);
    // Aunque se inserten periodos superpuestos, la función une los rangos.
    await sql`UPDATE detencion SET inicio = now() - interval '10 minutes' WHERE id = ${a.detencion.id}`.execute(app.db);
    const s = await sql<{ s: number }>`SELECT sigi_segundos_detenido(${maquina.id}::uuid, now() - interval '1 hour', now()) AS s`.execute(app.db);
    expect(Math.abs(Number(s.rows[0]!.s) - 600)).toBeLessThanOrEqual(3);
  });

  it('una máquina que opera con restricción genera solicitud sin detención', async () => {
    const { maquina, op } = await escenario();
    const r = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-INST'), estado_maquina: 'OPERANDO_RESTRINGIDA' })).json();
    expect(r.detencion).toBeNull();
    expect(r.solicitud).not.toBeNull();
    const panel = (await op.get('/api/produccion/panel')).json();
    expect(panel.maquinas.find((m: { id: string }) => m.id === maquina.id).estado).toBe('RESTRINGIDA');
  });

  it('"Otros" deja decidir si requiere mantenimiento', async () => {
    const { maquina, op } = await escenario();
    const con = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('OTROS'), requiere_mantenimiento: true, estado_maquina: 'OPERANDO_RESTRINGIDA' })).json();
    expect(con.solicitud).not.toBeNull();
    const sin = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('OTROS'), requiere_mantenimiento: false })).json();
    expect(sin.solicitud).toBeNull();
  });

  it('la falla registrada es inmutable', async () => {
    const { maquina, op } = await escenario();
    const r = (await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-MEC') })).json();
    await expect(sql`UPDATE falla SET descripcion = 'alterada' WHERE id = ${r.falla.id}`.execute(app.db)).rejects.toThrow(/solo inserción/);
  });

  it('valida los datos del formulario', async () => {
    const { maquina, op } = await escenario();
    const r = await op.post('/api/fallas', { maquina_id: maquina.id, tipo_detencion_id: await tipo('F-MEC'), descripcion: '', prioridad: 'URGENTE', estado_maquina: 'DETENIDA' });
    expect(r.statusCode).toBe(400);
    expect(Object.keys(r.json().error.campos)).toEqual(expect.arrayContaining(['descripcion', 'prioridad']));
  });

  it('un técnico ve las solicitudes ordenadas por prioridad y antigüedad; el operador no administra solicitudes', async () => {
    const { planta, maquina, op } = await escenario();
    await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-MEC'), prioridad: 'MEDIA', estado_maquina: 'OPERANDO_RESTRINGIDA' });
    await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-ELEC'), prioridad: 'CRITICA' });
    const tec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: [{ planta_id: planta.id }] });
    const lista = (await tec.c.get(`/api/solicitudes?maquina_id=${maquina.id}`)).json() as { prioridad: string; segundos_desde_reporte: number }[];
    expect(lista.map((s) => s.prioridad)).toEqual(['CRITICA', 'MEDIA']);
    expect(lista[0]!.segundos_desde_reporte).toBeGreaterThanOrEqual(0);
    expect((await op.get('/api/solicitudes')).statusCode).toBe(403);
    expect((await tec.c.post('/api/fallas', {})).statusCode).toBe(403);
  });

  it('la ficha de la máquina muestra fallas, detenciones y tiempo detenido', async () => {
    const { maquina, op } = await escenario();
    await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-MEC') });
    const f = (await admin.get(`/api/maquinas/${maquina.id}`)).json();
    expect(f.fallas).toHaveLength(1);
    expect(f.fallas[0].solicitud_estado).toBe('Falla reportada');
    expect(f.detenciones).toHaveLength(1);
    expect(f.resumen.fallas_30d).toBe(1);
  });
});

describe('Fotografía de la falla', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5f0000000049454e44ae426082', 'hex');
  const subir = (c: Cliente, contenido: Buffer, nombre: string) => {
    const limite = '----sigi';
    const cuerpo = Buffer.concat([
      Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="archivo"; filename="${nombre}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      contenido, Buffer.from(`\r\n--${limite}--\r\n`),
    ]);
    return app.inject({ method: 'POST', url: '/api/archivos', payload: cuerpo, headers: { cookie: c.cookie, 'x-sigi': '1', 'content-type': `multipart/form-data; boundary=${limite}` } });
  };

  it('acepta una imagen real, la asocia a la falla y controla el acceso', async () => {
    const { maquina, op } = await escenario();
    const up = await subir(op, png, 'foto.png');
    expect(up.statusCode).toBe(201);
    expect(up.json().tipo_mime).toBe('image/png');
    const r = await falla(op, maquina.id, { tipo_detencion_id: await tipo('F-MEC'), foto_id: up.json().id });
    expect(r.statusCode).toBe(201);
    expect((await op.get(`/api/archivos/${up.json().id}`)).statusCode).toBe(200);
    const otro = await escenario();
    expect((await otro.op.get(`/api/archivos/${up.json().id}`)).statusCode).toBe(404);
    expect((await admin.get(`/api/archivos/${up.json().id}`)).statusCode).toBe(200);
  });

  it('rechaza archivos que no son imágenes aunque digan .jpg', async () => {
    const { op } = await escenario();
    const r = await subir(op, Buffer.from('#!/bin/sh\necho hola'), 'foto.jpg');
    expect(r.statusCode).toBe(400);
  });

  it('no permite usar la foto subida por otra persona', async () => {
    const a = await escenario();
    const b = await escenario();
    const up = (await subir(a.op, png, 'a.png')).json();
    const r = await falla(b.op, b.maquina.id, { tipo_detencion_id: await tipo('F-MEC'), foto_id: up.id });
    expect(r.statusCode).toBe(400);
  });
});

describe('Configuración de tipos de detención', () => {
  it('el administrador crea tipos; una falla técnica no puede quedar sin solicitud', async () => {
    const mal = await admin.post('/api/admin/tipos-detencion', { codigo: 'F-HID', nombre: 'Falla hidráulica', categoria: 'TECNICA', solicitud_modo: 'NUNCA' });
    expect(mal.statusCode).toBe(400);
    const ok = await admin.post('/api/admin/tipos-detencion', { codigo: 'F-HID', nombre: 'Falla hidráulica', categoria: 'TECNICA', solicitud_modo: 'SIEMPRE' });
    expect(ok.statusCode).toBe(201);
  });
});
