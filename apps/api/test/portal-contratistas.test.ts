import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Cliente, PASS, clienteCon, crearEstructura, nuevaApp, METODOLOGIA_OK } from './ayudas';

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
  const alta = (r: string, nombres: string, ind: string | null) => sup.c.post(`/api/contratistas/empresas/${emp.id}/trabajadores`, { rut: r, nombres, apellidos: 'Contratista', induccion_vigente_hasta: ind });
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
  it('con LOTO: la contratista pide el bloqueo, cada trabajador pone y retira su candado con su RUT, inicia con la firma y finaliza; la planta recibe el área', async () => {
    const x = await escenario();
    const cred = { password: PASS };
    const mec = await tipo('MECANICO');
    const r = (await x.sup.c.post('/api/contratistas/trabajos', { empresa_id: x.emp.id, responsable_id: x.resp.id, maquina_id: x.maquina.id, tipo_permiso_id: mec.id,
      titulo: 'Cambio de rodamientos del secador', inicio_previsto: new Date().toISOString(), fin_previsto: new Date(Date.now() + 6 * 3600_000).toISOString() })).json();
    const t0 = await app.db.selectFrom('trabajo_contratista').select('orden_id').where('id', '=', r.id).executeTakeFirstOrThrow();
    const oid = t0.orden_id;
    expect((await app.db.selectFrom('orden_trabajo').select('requiere_loto').where('id', '=', oid).executeTakeFirstOrThrow()).requiere_loto).toBe(true);
    // El técnico no bloquea antes de que la contratista envíe su solicitud.
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/iniciar`, {})).json().error.codigo).toBe('CONTRATISTA_PENDIENTE');
    const p = new Portal();
    await p.pedir('POST', '/api/portal/ingreso', { rut: x.resp.rut, codigo: r.codigo_acceso });
    expect((await p.pedir('POST', '/api/portal/trabajo/solicitar-bloqueo')).statusCode).toBe(409);
    expect((await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id, x.sold.id], instruccion_declarada: true,
      requisitos: mec.requisitos.map((q) => ({ requisito: q, cumple: true })) })).statusCode).toBe(200);
    // 11.2: pide el bloqueo; se avisa al técnico de turno y al supervisor.
    expect((await p.pedir('POST', '/api/portal/trabajo/solicitar-bloqueo')).statusCode).toBe(200);
    const avisados = await app.db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as no', 'no.id', 'nd.notificacion_id')
      .select('nd.usuario_id').where('no.trabajo_contratista_id', '=', r.id).where('no.tipo', '=', 'SOLICITUD_BLOQUEO').execute();
    expect(avisados.map((a) => a.usuario_id)).toEqual(expect.arrayContaining([x.tec.id, x.sup.id]));
    const pl = (await x.tec.c.post(`/api/ordenes/${oid}/loto/iniciar`, {})).json();
    // Antes de que el técnico termine los bloqueos, el contratista no pone su candado.
    expect((await p.pedir('POST', '/api/portal/candados', { rut: x.resp.rut, candado: 'K-1' })).json().error.codigo).toBe('BLOQUEOS_EN_CURSO');
    expect((await x.tec.c.post(`/api/ordenes/${oid}/loto/terminar`, { candados: 'C-1', candado_personal: 'CP-T', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK })).statusCode).toBe(200);
    expect((await p.pedir('POST', '/api/portal/candados', { rut: x.vencido.rut, candado: 'K-9' })).json().error.codigo).toBe('NO_PARTICIPA');
    expect((await p.pedir('POST', '/api/portal/candados', { rut: x.resp.rut, candado: 'K-1' })).statusCode).toBe(200);
    expect((await p.pedir('POST', '/api/portal/candados', { rut: x.resp.rut, candado: 'K-1' })).json().error.codigo).toBe('YA_PUESTO');
    // Prevención autoriza el permiso de trabajo (LOTO en curso) y el supervisor pone su candado.
    expect((await x.prev.c.post(`/api/permisos-trabajo/${(await app.db.selectFrom('trabajo_contratista').select('permiso_trabajo_id').where('id', '=', r.id).executeTakeFirstOrThrow()).permiso_trabajo_id}/autorizar`,
      { credencial: cred, revisado: true })).statusCode).toBe(200);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'S-1' })).statusCode).toBe(201);
    // Sin el candado de TODO el personal contratista, prevención no firma.
    const sinTodos = await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true });
    expect(sinTodos.statusCode).toBe(400);
    expect(sinTodos.json().error.mensaje).toMatch(/personal contratista: Jorge/);
    expect((await p.pedir('POST', '/api/portal/candados', { rut: x.sold.rut, candado: 'K-2' })).statusCode).toBe(200);
    const candados = (await x.prev.c.get(`/api/loto/${pl.id}/candados`)).json().candados;
    expect(candados.filter((c: { trabajador_contratista_id: string | null }) => c.trabajador_contratista_id)).toHaveLength(2);
    expect((await x.prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    const enCurso = (await p.pedir('GET', '/api/portal/trabajo')).json();
    expect(enCurso).toMatchObject({ estado: 'EN_EJECUCION', orden_estado: 'EN_EJECUCION' });
    expect(enCurso.loto.firmado_en).toBeTruthy();
    // FINALIZAR exige que cada trabajador retire su candado (con su RUT); el supervisor no sale antes que ellos.
    const fin = { trabajo_realizado: 'Se cambiaron los dos rodamientos del eje principal', area_ordenada: true };
    expect((await p.pedir('POST', '/api/portal/trabajo/finalizar', fin)).json().error.codigo).toBe('CANDADOS_ACTIVOS');
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).json().error.codigo).toBe('SUPERVISOR_ULTIMO');
    for (const w of [x.resp, x.sold]) expect((await p.pedir('POST', '/api/portal/candados/retirar', { rut: w.rut, confirma_retiro: true })).statusCode).toBe(200);
    expect((await p.pedir('POST', '/api/portal/trabajo/finalizar', { ...fin, area_ordenada: false })).statusCode).toBe(400);
    expect((await p.pedir('POST', '/api/portal/trabajo/finalizar', fin)).statusCode).toBe(200);
    expect((await app.db.selectFrom('orden_trabajo').select(['estado', 'ejecutada_por']).where('id', '=', oid).executeTakeFirstOrThrow())).toMatchObject({ estado: 'EJECUTADA', ejecutada_por: null });
    // Recepción del área: con el bloqueo abierto no se recibe; el técnico y luego el supervisor retiran sus candados.
    expect((await x.sup.c.post(`/api/contratistas/trabajos/${r.id}/recibir`, { credencial: cred, area_inspeccionada: true })).json().error.codigo).toBe('LOTO_ABIERTO');
    expect((await x.tec.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).statusCode).toBe(200);
    expect((await x.sup.c.post(`/api/loto/${pl.id}/candados/retirar`, { credencial: cred, confirma_retiro: true })).statusCode).toBe(200);
    expect((await x.sup.c.post(`/api/contratistas/trabajos/${r.id}/recibir`, { credencial: cred, area_inspeccionada: true, observaciones: 'Área limpia, equipo probado' })).statusCode).toBe(200);
    const final = (await x.sup.c.get(`/api/contratistas/trabajos/${r.id}`)).json();
    expect(final).toMatchObject({ estado: 'CERRADO', permiso_estado: 'CERRADO', area_recibida_por: expect.any(String) });
    expect(final.loto.retiro_declarado_en).toBeTruthy();
    // El acceso al portal termina con el trabajo.
    expect((await p.pedir('GET', '/api/portal/trabajo')).statusCode).toBe(401);
  });

  it('sin LOTO: inicia desde el portal solo con el permiso autorizado; sube evidencia y finaliza', async () => {
    const x = await escenario();
    const otro = await tipo('OTRO');
    const r = (await x.sup.c.post('/api/contratistas/trabajos', { empresa_id: x.emp.id, responsable_id: x.resp.id, maquina_id: x.maquina.id, tipo_permiso_id: otro.id,
      titulo: 'Pintura de barandas', inicio_previsto: new Date().toISOString(), fin_previsto: new Date(Date.now() + 3 * 3600_000).toISOString() })).json();
    const p = new Portal();
    await p.pedir('POST', '/api/portal/ingreso', { rut: x.resp.rut, codigo: r.codigo_acceso });
    await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [x.resp.id], instruccion_declarada: true, requisitos: otro.requisitos.map((q) => ({ requisito: q, cumple: true })) });
    expect((await p.pedir('POST', '/api/portal/trabajo/iniciar')).json().error.codigo).toBe('SIN_AUTORIZACION');
    const ptId = (await app.db.selectFrom('trabajo_contratista').select('permiso_trabajo_id').where('id', '=', r.id).executeTakeFirstOrThrow()).permiso_trabajo_id;
    expect((await x.prev.c.post(`/api/permisos-trabajo/${ptId}/autorizar`, { credencial: { password: PASS }, revisado: true })).statusCode).toBe(200);
    expect((await p.pedir('POST', '/api/portal/trabajo/iniciar')).statusCode).toBe(200);
    expect((await p.pedir('GET', '/api/portal/trabajo')).json().estado).toBe('EN_EJECUCION');
    // Evidencia: una imagen PNG mínima.
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
    const limite = '----sigi';
    const cuerpo = Buffer.concat([Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="descripcion"\r\n\r\nBarandas terminadas\r\n--${limite}\r\nContent-Disposition: form-data; name="archivo"; filename="foto.png"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${limite}--\r\n`)]);
    const ev = await app.inject({ method: 'POST', url: '/api/portal/evidencias', payload: cuerpo, headers: { cookie: p.cookie, 'x-sigi': '1', 'content-type': `multipart/form-data; boundary=${limite}` } });
    expect(ev.statusCode).toBe(201);
    expect((await p.pedir('POST', '/api/portal/trabajo/finalizar', { trabajo_realizado: 'Pintura de 40 m de barandas', area_ordenada: true })).statusCode).toBe(200);
    const det = (await x.sup.c.get(`/api/contratistas/trabajos/${r.id}`)).json();
    expect(det).toMatchObject({ estado: 'FINALIZADO', yo: { puede_recibir: true } });
    expect(det.evidencias[0]).toMatchObject({ descripcion: 'Barandas terminadas', tipo_mime: 'image/png' });
    expect((await x.sup.c.get(`/api/archivos/${det.evidencias[0].archivo_id}`)).statusCode).toBe(200);
  });
});

