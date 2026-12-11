import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Cliente, clienteCon, crearEstructura, nuevaApp } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
let n = 0;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

function rut(): string {
  const cuerpo = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
  let s = 0; let m = 2;
  for (let i = cuerpo.length - 1; i >= 0; i -= 1) { s += Number(cuerpo[i]) * m; m = m === 7 ? 2 : m + 1; }
  const x = 11 - (s % 11);
  return `${cuerpo}-${x === 11 ? '0' : x === 10 ? 'K' : x}`;
}

/** Cliente del portal externo: su propia cookie, sin sesión interna. */
class Portal {
  cookie = '';
  async pedir(method: 'GET' | 'POST', url: string, payload?: unknown) {
    const r = await app.inject({ method, url, payload: payload as never, headers: { cookie: this.cookie, 'x-sigi': '1' } });
    const c = r.cookies.find((x) => x.name === 'sigi_portal');
    if (c) this.cookie = `sigi_portal=${c.value}`;
    return r;
  }
}

async function escenario() {
  n += 1;
  const e = await crearEstructura(admin, `CTR${n}`);
  const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: `CT-${n}`, nombre: `Secador ${n}` })).json();
  const alc = [{ planta_id: e.planta.id }];
  const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
  const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alc, especialidad: 'MEC' });
  const tec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
  const emp = (await prev.c.post('/api/contratistas/empresas', { rut: rut(), razon_social: `Montajes ${n} SpA`, contacto_nombre: 'Pedro Soto' })).json();
  const alta = (r: string, nombres: string, ind: string | null) => prev.c.post(`/api/contratistas/empresas/${emp.id}/trabajadores`, { rut: r, nombres, apellidos: 'Contratista', induccion_vigente_hasta: ind });
  const resp = (await alta(rut(), 'Pedro', '2030-12-31')).json();
  const sold = (await alta(rut(), 'Jorge', '2030-12-31')).json();
  const vencido = (await alta(rut(), 'Luis', '2020-01-01')).json();
  return { ...e, maquina, prev, sup, tec, emp, resp, sold, vencido };
}
const tipo = async (codigo: string) => (await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', codigo).executeTakeFirstOrThrow());

describe('Portal de contratistas (etapa 6 parte 2: acceso por código del trabajo y solicitud 11.1)', () => {
  it('el supervisor programa el trabajo y entrega el código; el responsable ingresa con RUT + código, ve la seguridad y envía; prevención recibe el permiso', async () => {
    const x = await escenario();
    const cal = await tipo('CALIENTE');
    const inicio = new Date(Date.now() + 3600_000); const fin = new Date(Date.now() + 5 * 3600_000);
    const datos = { empresa_id: x.emp.id, responsable_id: x.resp.id, maquina_id: x.maquina.id, tipo_permiso_id: cal.id, titulo: 'Soldadura de soporte del secador',
      ubicacion: 'Costado norte', inicio_previsto: inicio.toISOString(), fin_previsto: fin.toISOString() };
    expect((await x.prev.c.post('/api/contratistas/trabajos', datos)).statusCode).toBe(403);
    expect((await x.tec.c.post('/api/contratistas/trabajos', datos)).statusCode).toBe(403);
    const r = await x.sup.c.post('/api/contratistas/trabajos', datos);
    expect(r.statusCode).toBe(201);
    const { id, codigo_acceso } = r.json();
    expect(codigo_acceso).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // El código no queda en claro en la base.
    const fila = await app.db.selectFrom('trabajo_contratista').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(fila.token_hash).not.toContain(codigo_acceso.replace('-', ''));
    const orden = await app.db.selectFrom('orden_trabajo').selectAll().where('id', '=', fila.orden_id).executeTakeFirstOrThrow();
    expect(orden).toMatchObject({ tipo: 'CONTRATISTA', estado: 'PROGRAMADA' });
    // Los técnicos no inician un trabajo de contratista.
    expect((await x.tec.c.post(`/api/ordenes/${orden.id}/iniciar`)).json().error.codigo).toBe('ORDEN_CONTRATISTA');

    const p = new Portal();
    expect((await p.pedir('GET', '/api/portal/trabajo')).statusCode).toBe(401);
    expect((await p.pedir('POST', '/api/portal/ingreso', { rut: x.resp.rut, codigo: 'AAAA-AAAA' })).statusCode).toBe(401);
    expect((await p.pedir('POST', '/api/portal/ingreso', { rut: x.sold.rut, codigo: codigo_acceso })).statusCode).toBe(401);
    const ing = await p.pedir('POST', '/api/portal/ingreso', { rut: x.resp.rut, codigo: codigo_acceso.toLowerCase() });
    expect(ing.statusCode).toBe(200);
    // La cookie del portal no abre la aplicación interna.
    expect((await app.inject({ method: 'GET', url: '/api/maquinas', headers: { cookie: p.cookie } })).statusCode).toBe(401);
    const t = (await p.pedir('GET', '/api/portal/trabajo')).json();
    expect(t).toMatchObject({ titulo: 'Soldadura de soporte del secador', maquina: x.maquina.nombre, tipo_permiso: cal.nombre, puede_enviar: true });
    expect(t.token_hash).toBeUndefined();
    expect(t.personal.find((w: { id: string }) => w.id === x.vencido.id).induccion_ok).toBe(false);
    // Sin declarar la instrucción o con personal sin inducción vigente no se envía.
    expect((await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id], instruccion_declarada: false })).statusCode).toBe(400);
    expect((await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id, x.vencido.id], instruccion_declarada: true })).statusCode).toBe(400);
    const env = await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id, x.sold.id], instruccion_declarada: true,
      requisitos: cal.requisitos.map((q) => ({ requisito: q, cumple: true })), observaciones: 'Llevamos extintor PQS' });
    expect(env.statusCode).toBe(200);
    expect(env.json().permiso).toMatch(/^PTR-/);
    expect((await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id], instruccion_declarada: true })).statusCode).toBe(409);
    // Prevención recibe el aviso con el permiso; el permiso lo solicita a nombre de la planta el supervisor que programó.
    const det = (await x.prev.c.get(`/api/contratistas/trabajos/${id}`)).json();
    expect(det).toMatchObject({ estado: 'ENVIADO', permiso_estado: 'SOLICITADO' });
    expect(det.personal).toHaveLength(2);
    const pt = await app.db.selectFrom('permiso_trabajo').selectAll().where('id', '=', det.permiso_trabajo_id).executeTakeFirstOrThrow();
    expect(pt.solicitado_por).toBe(x.sup.id);
    const avisados = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as no', 'no.id', 'nd.notificacion_id')
      .select('nd.usuario_id').where('no.trabajo_contratista_id', '=', id).execute();
    expect(avisados.map((a) => a.usuario_id)).toEqual(expect.arrayContaining([x.prev.id, x.sup.id]));
    // Prevención pide corregir: el contratista lo ve y reenvía.
    expect((await x.prev.c.post(`/api/permisos-trabajo/${pt.id}/correccion`, { motivo: 'Adjuntar el nombre del vigía de fuego' })).statusCode).toBe(200);
    const t2 = (await p.pedir('GET', '/api/portal/trabajo')).json();
    expect(t2).toMatchObject({ puede_enviar: true, correccion_motivo: 'Adjuntar el nombre del vigía de fuego' });
    expect((await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id], instruccion_declarada: true })).statusCode).toBe(409);
    const re = await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id, x.sold.id], instruccion_declarada: true,
      requisitos: cal.requisitos.map((q) => ({ requisito: q, cumple: true })), observaciones: 'Vigía de fuego: Jorge Contratista' });
    expect(re.statusCode).toBe(200);
    expect((await app.db.selectFrom('permiso_trabajo').select('estado').where('id', '=', pt.id).executeTakeFirstOrThrow()).estado).toBe('SOLICITADO');
    // Un código nuevo cierra la sesión abierta del portal.
    expect((await x.sup.c.post(`/api/contratistas/trabajos/${id}/codigo`)).statusCode).toBe(200);
    expect((await p.pedir('GET', '/api/portal/trabajo')).statusCode).toBe(401);
  });

  it('bloquea el código tras 5 intentos fallidos; suspender la empresa corta el acceso; una empresa nueva pide registro', async () => {
    const x = await escenario();
    const otro = await tipo('OTRO');
    const r = (await x.sup.c.post('/api/contratistas/trabajos', { empresa_id: x.emp.id, responsable_id: x.resp.id, maquina_id: x.maquina.id, tipo_permiso_id: otro.id,
      titulo: 'Limpieza de ductos', inicio_previsto: new Date().toISOString(), fin_previsto: new Date(Date.now() + 2 * 3600_000).toISOString() })).json();
    const p = new Portal();
    for (let i = 0; i < 5; i += 1) await p.pedir('POST', '/api/portal/ingreso', { rut: x.resp.rut, codigo: 'ZZZZ-ZZZZ' });
    expect((await p.pedir('POST', '/api/portal/ingreso', { rut: x.resp.rut, codigo: r.codigo_acceso })).statusCode).toBe(423);
    const nuevo = (await x.sup.c.post(`/api/contratistas/trabajos/${r.id}/codigo`)).json();
    expect((await p.pedir('POST', '/api/portal/ingreso', { rut: x.resp.rut, codigo: nuevo.codigo_acceso })).statusCode).toBe(200);
    await x.prev.c.post(`/api/contratistas/empresas/${x.emp.id}/estado`, { estado: 'SUSPENDIDA', motivo: 'Seguro vencido' });
    expect((await p.pedir('GET', '/api/portal/trabajo')).statusCode).toBe(401);
    expect((await x.sup.c.post('/api/contratistas/trabajos', { empresa_id: x.emp.id, responsable_id: x.resp.id, maquina_id: x.maquina.id, tipo_permiso_id: otro.id,
      titulo: 'Otro', inicio_previsto: new Date().toISOString(), fin_previsto: new Date(Date.now() + 3600_000).toISOString() })).json().error.codigo).toBe('EMPRESA_NO_ACTIVA');

    const reg = { empresa: { rut: rut(), razon_social: `Nueva ${n} Ltda`, contacto_nombre: 'Ana Ruiz' }, responsable: { rut: rut(), nombres: 'Ana', apellidos: 'Ruiz' }, motivo: 'Mantención de compresores' };
    const rr = await new Portal().pedir('POST', '/api/portal/registro', reg);
    expect(rr.statusCode).toBe(201);
    expect((await new Portal().pedir('POST', '/api/portal/registro', reg)).statusCode).toBe(409);
    const emp = await app.db.selectFrom('empresa_contratista').selectAll().where('rut', '=', reg.empresa.rut).executeTakeFirstOrThrow();
    expect(emp.estado).toBe('PENDIENTE');
    const w = await app.db.selectFrom('trabajador_contratista').selectAll().where('empresa_id', '=', emp.id).executeTakeFirstOrThrow();
    expect(w.activo).toBe(false);
    expect((await x.prev.c.post(`/api/contratistas/empresas/${emp.id}/estado`, { estado: 'ACTIVA' })).json().estado).toBe('ACTIVA');
  });
});
