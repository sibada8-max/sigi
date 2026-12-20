import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Cliente, PASS, clienteCon, crearEstructura, nuevaApp } from './ayudas';

/**
 * v0.16.0 · Bloqueo pedido al técnico de turno (pedido de Luis Sibada, 2026-12-19): la contratista pide el bloqueo y cada
 * técnico de turno recibe quién lo pide, para qué trabajo y qué equipos de su especialidad bloquear; solo registra los
 * números de candado. Primero los bloqueos y candados, después prevención autoriza y firma.
 */
let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => { app = await nuevaApp(); admin = (await clienteCon(app, ['ADMIN'])).c; });
afterAll(async () => { await app.close(); });

function rut(): string {
  const cuerpo = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
  let s = 0; let m = 2;
  for (let i = cuerpo.length - 1; i >= 0; i -= 1) { s += Number(cuerpo[i]) * m; m = m === 7 ? 2 : m + 1; }
  const x = 11 - (s % 11);
  return `${cuerpo}-${x === 11 ? '0' : x === 10 ? 'K' : x}`;
}
class Portal {
  cookie = '';
  async pedir(method: 'GET' | 'POST', url: string, payload?: unknown) {
    const r = await app.inject({ method, url, payload: payload as never, headers: { cookie: this.cookie, 'x-sigi': '1' } });
    const c = r.cookies.find((x) => x.name === 'sigi_portal');
    if (c) this.cookie = `sigi_portal=${c.value}`;
    return r;
  }
}

describe('Bloqueo pedido por la contratista al técnico de turno', () => {
  it('avisa a cada especialidad con quién pide, el trabajo y sus equipos; el técnico solo anota candados; prevención autoriza después de los bloqueos', async () => {
    const cred = { password: PASS };
    const e = await crearEstructura(admin, 'BPED');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'BP-1', nombre: 'Pulper H2' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
    const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const mec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const ele = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const punto = (codigo: string, tipo_energia: string, descripcion: string, orden: number) => app.db.insertInto('punto_aislamiento').values({ maquina_id: maquina.id, codigo, orden,
      ubicacion: 'Sala de bombas', descripcion, tipo_energia, dispositivo: 'Candado y tarjeta', instrucciones: 'Bloquear según cartilla', metodo_verificacion: 'Intento de partida',
      creado_por: prev.id } as never).returning('id').executeTakeFirstOrThrow();
    const pE = await punto('E-01', 'ELECTRICA', 'Interruptor del motor del pulper', 1);
    const pN = await punto('N-01', 'NEUMATICA', 'Válvula de aire de la compuerta', 2);
    await punto('H-01', 'HIDRAULICA', 'Unidad hidráulica de la prensa', 3); // en la ficha, pero el procedimiento no la pide
    const pr = (await prev.c.post('/api/procedimientos', { nombre_actividad: 'Limpieza de pulper', secuencia: ['Bloquear', 'Limpiar'], maquinas: [maquina.id], puntos: [pE.id, pN.id] })).json();
    expect((await prev.c.post(`/api/procedimientos/${pr.id}/publicar`, {})).statusCode).toBe(200);
    const emp = (await prev.c.post('/api/contratistas/empresas', { rut: rut(), razon_social: 'Limpiezas Sur SpA', contacto_nombre: 'Ana Soto' })).json();
    const resp = (await sup.c.post(`/api/contratistas/empresas/${emp.id}/trabajadores`, { rut: rut(), nombres: 'Luis', apellidos: 'Pérez', induccion_vigente_hasta: '2030-12-31' })).json();
    const tipoMec = await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', 'MECANICO').executeTakeFirstOrThrow();
    const r = (await sup.c.post('/api/contratistas/trabajos', { empresa_id: emp.id, responsable_id: resp.id, maquina_id: maquina.id, tipo_permiso_id: tipoMec.id,
      titulo: 'Limpieza de pulper', ubicacion: 'Nave 2', inicio_previsto: new Date().toISOString(), fin_previsto: new Date(Date.now() + 4 * 3600_000).toISOString() })).json();
    const oid = (await app.db.selectFrom('trabajo_contratista').select('orden_id').where('id', '=', r.id).executeTakeFirstOrThrow()).orden_id;

    const p = new Portal();
    await p.pedir('POST', '/api/portal/ingreso', { rut: resp.rut, codigo: r.codigo_acceso });
    expect((await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [resp.id], instruccion_declarada: true,
      requisitos: tipoMec.requisitos.map((q) => ({ requisito: q, cumple: true })) })).statusCode).toBe(200);
    expect((await p.pedir('POST', '/api/portal/trabajo/solicitar-bloqueo')).json().tecnicos_avisados).toBe(2);

    // Cada técnico recibe quién pide, el trabajo y SOLO los equipos de su especialidad.
    const aviso = async (uid: string) => (await app.db.selectFrom('notificacion as no').innerJoin('notificacion_destinatario as nd', 'nd.notificacion_id', 'no.id')
      .select(['no.titulo', 'no.cuerpo']).where('nd.usuario_id', '=', uid).where('no.orden_id', '=', oid).where('no.tipo', '=', 'SOLICITUD_BLOQUEO').executeTakeFirstOrThrow());
    const aE = await aviso(ele.id); const aM = await aviso(mec.id);
    expect(aE.titulo).toContain('Luis Pérez (Limpiezas Sur SpA)');
    expect(aE.cuerpo).toMatch(/Limpieza de pulper/);
    expect(aE.cuerpo).toContain('E-01 Interruptor del motor del pulper');
    expect(aE.cuerpo).not.toContain('N-01');
    expect(aM.cuerpo).toContain('N-01 Válvula de aire de la compuerta');
    expect(aM.cuerpo).not.toContain('E-01');
    expect(aM.cuerpo).not.toContain('H-01');

    // La orden muestra el pedido al técnico, que solo bloquea.
    const det = (await ele.c.get(`/api/ordenes/${oid}`)).json();
    expect(det.bloqueo_pedido).toMatchObject({ quien: 'Luis Pérez (Limpiezas Sur SpA)', origen: 'PROCEDIMIENTO', solo_bloqueo: true, mi_especialidad: 'ELEC', puede_registrar: false });
    expect((await ele.c.post(`/api/ordenes/${oid}/loto/candados-bloqueo`, { puntos: [{ punto_id: pE.id, candado: '12' }], caja_departamental: 'Caja 2', confirmado: true })).json().error.codigo).toBe('SIN_LOTO');
    expect((await ele.c.post(`/api/ordenes/${oid}/loto/iniciar`, {})).statusCode).toBe(201);
    expect((await ele.c.get(`/api/ordenes/${oid}`)).json().bloqueo_pedido.puede_registrar).toBe(true);

    // Solo candados: no se aceptan puntos de otra especialidad ni sin confirmar energía cero y llaves.
    expect((await ele.c.post(`/api/ordenes/${oid}/loto/candados-bloqueo`, { puntos: [{ punto_id: pE.id, candado: '12' }] })).statusCode).toBe(400);
    expect((await ele.c.post(`/api/ordenes/${oid}/loto/candados-bloqueo`, { puntos: [{ punto_id: pN.id, candado: '13' }], caja_departamental: 'Caja 2', confirmado: true })).json().error.codigo).toBe('OTRA_ESPECIALIDAD');
    const r1 = (await ele.c.post(`/api/ordenes/${oid}/loto/candados-bloqueo`, { puntos: [{ punto_id: pE.id, candado: '12' }], caja_departamental: 'Caja 2', confirmado: true })).json();
    expect(r1).toMatchObject({ terminado: false, pendientes: ['MEC'] });
    // Prevención no autoriza el permiso de la contratista antes de que estén los bloqueos.
    const ptId = (await app.db.selectFrom('trabajo_contratista').select('permiso_trabajo_id').where('id', '=', r.id).executeTakeFirstOrThrow()).permiso_trabajo_id!;
    expect((await prev.c.post(`/api/permisos-trabajo/${ptId}/autorizar`, { credencial: cred, revisado: true })).json().error.codigo).toBe('BLOQUEOS_PENDIENTES');

    const r2 = (await mec.c.post(`/api/ordenes/${oid}/loto/candados-bloqueo`, { puntos: [{ punto_id: pN.id, candado: '20' }], caja_departamental: 'Caja 2', confirmado: true })).json();
    expect(r2).toMatchObject({ terminado: true, pendientes: [] });
    const lp = await app.db.selectFrom('permiso_loto').selectAll().where('orden_id', '=', oid).executeTakeFirstOrThrow();
    expect(lp.terminado_en).toBeTruthy();
    expect(lp.candados).toContain('E-01: 12');
    expect(lp.candados).toContain('N-01: 20');
    expect(lp.metodologia).toHaveLength(6);
    const avisoPrev = await app.db.selectFrom('notificacion as no').innerJoin('notificacion_destinatario as nd', 'nd.notificacion_id', 'no.id')
      .select('no.titulo').where('nd.usuario_id', '=', prev.id).where('no.tipo', '=', 'BLOQUEOS_TERMINADOS').where('no.orden_id', '=', oid).executeTakeFirstOrThrow();
    expect(avisoPrev.titulo).toMatch(/Bloqueos instalados/);

    // Ahora la contratista pone su candado y prevención autoriza y firma.
    expect((await p.pedir('POST', '/api/portal/candados', { rut: resp.rut, candado: 'K-1' })).statusCode).toBe(200);
    expect((await prev.c.post(`/api/permisos-trabajo/${ptId}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    // Sin el candado del supervisor la caja no está completa: no se avisa "todo listo" y el botón responde qué falta.
    const listos = () => app.db.selectFrom('notificacion as no').innerJoin('notificacion_destinatario as nd', 'nd.notificacion_id', 'no.id')
      .select(['no.titulo', 'no.cuerpo']).where('nd.usuario_id', '=', prev.id).where('no.titulo', 'like', 'Todo listo para firmar%').where('no.orden_id', '=', oid).execute();
    expect(await listos()).toHaveLength(0);
    const incompleta = await sup.c.post(`/api/loto/${lp.id}/avisar-prevencion`, {});
    expect(incompleta.statusCode).toBe(409);
    expect(incompleta.json().error.mensaje).toMatch(/supervisor/);
    expect((await sup.c.post(`/api/loto/${lp.id}/candado-supervisor`, { candado: 'S-1' })).statusCode).toBe(201);
    // Al poner el último candado se avisa solo a prevención, una vez; el botón vuelve a avisar.
    const l1 = await listos();
    expect(l1).toHaveLength(1);
    expect(l1[0]!.cuerpo).toContain('S-1');
    expect(l1[0]!.cuerpo).toContain('K-1');
    const caja = (await sup.c.get(`/api/loto/${lp.id}/candados`)).json().caja;
    expect(caja).toMatchObject({ lista: true, faltan: [] });
    expect(caja.avisada_en).toBeTruthy();
    expect((await sup.c.post(`/api/loto/${lp.id}/avisar-prevencion`, {})).statusCode).toBe(200);
    expect(await listos()).toHaveLength(2);
    expect((await prev.c.post(`/api/ordenes/${oid}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    expect((await app.db.selectFrom('orden_trabajo').select('estado').where('id', '=', oid).executeTakeFirstOrThrow()).estado).toBe('EN_EJECUCION');
  });

  it('el técnico de turno que también ejecuta la orden usa el formulario completo', async () => {
    const e = await crearEstructura(admin, 'BPE2');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'BP-2', nombre: 'Prensa 2' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const ele = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const o = (await sup.c.post('/api/ordenes', { maquina_id: maquina.id, titulo: 'Cambio de contactor', fecha_programada: new Date().toISOString().slice(0, 10),
      duracion_estimada_min: 60, requiere_loto: true, responsable_id: ele.id })).json();
    expect((await ele.c.post(`/api/ordenes/${o.id}/loto/iniciar`, {})).statusCode).toBe(201);
    expect((await ele.c.get(`/api/ordenes/${o.id}`)).json().bloqueo_pedido.solo_bloqueo).toBe(false);
    expect((await ele.c.post(`/api/ordenes/${o.id}/loto/candados-bloqueo`, { candados: '5', caja_departamental: 'Caja 2', confirmado: true })).json().error.codigo).toBe('TAMBIEN_EJECUTA');
  });
  it('sin procedimiento con equipos, el técnico indica qué bloquea (un candado por equipo) y prevención lo revisa al autorizar', async () => {
    const cred = { password: PASS };
    const e = await crearEstructura(admin, 'BPE3');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'BP-3', nombre: 'Hartmann 3' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
    const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const ele = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const mec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const emp = (await prev.c.post('/api/contratistas/empresas', { rut: rut(), razon_social: 'Bombas SpA', contacto_nombre: 'Ana Soto' })).json();
    const resp = (await sup.c.post(`/api/contratistas/empresas/${emp.id}/trabajadores`, { rut: rut(), nombres: 'Juan', apellidos: 'Díaz', induccion_vigente_hasta: '2030-12-31' })).json();
    const tipoMec = await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', 'MECANICO').executeTakeFirstOrThrow();
    const r = (await sup.c.post('/api/contratistas/trabajos', { empresa_id: emp.id, responsable_id: resp.id, maquina_id: maquina.id, tipo_permiso_id: tipoMec.id,
      titulo: 'Cambio de sello de bomba', inicio_previsto: new Date().toISOString(), fin_previsto: new Date(Date.now() + 4 * 3600_000).toISOString() })).json();
    const oid = (await app.db.selectFrom('trabajo_contratista').select('orden_id').where('id', '=', r.id).executeTakeFirstOrThrow()).orden_id;
    const p = new Portal();
    await p.pedir('POST', '/api/portal/ingreso', { rut: resp.rut, codigo: r.codigo_acceso });
    await p.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [resp.id], instruccion_declarada: true, requisitos: tipoMec.requisitos.map((q) => ({ requisito: q, cumple: true })) });
    expect((await p.pedir('POST', '/api/portal/trabajo/solicitar-bloqueo')).statusCode).toBe(200);
    const avisoPrev = await app.db.selectFrom('notificacion as no').innerJoin('notificacion_destinatario as nd', 'nd.notificacion_id', 'no.id')
      .select('no.titulo').where('nd.usuario_id', '=', prev.id).where('no.orden_id', '=', oid).where('no.tipo', '=', 'SOLICITUD_BLOQUEO').executeTakeFirstOrThrow();
    expect(avisoPrev.titulo).toMatch(/sin procedimiento con equipos/);
    expect((await ele.c.get(`/api/ordenes/${oid}`)).json().bloqueo_pedido).toMatchObject({ origen: 'TECNICO', puntos: [] });
    expect((await ele.c.post(`/api/ordenes/${oid}/loto/iniciar`, {})).statusCode).toBe(201);
    expect((await ele.c.get(`/api/ordenes/${oid}`)).json().bloqueo_pedido.puede_registrar).toBe(true);
    const url = `/api/ordenes/${oid}/loto/candados-bloqueo`;
    expect((await ele.c.post(url, { caja_departamental: 'Caja 2', confirmado: true })).statusCode).toBe(400);
    expect((await ele.c.post(url, { equipos: [{ equipo: 'Bomba de pasta B-1', candado: '' }], caja_departamental: 'Caja 2', confirmado: true })).statusCode).toBe(400);
    expect((await ele.c.post(url, { equipos: [{ equipo: 'Bomba B-1', candado: '7' }, { equipo: 'Agitador', candado: '7' }], caja_departamental: 'Caja 2', confirmado: true })).json().error.mensaje).toMatch(/repetido/);
    // El eléctrico indica sus equipos y pide que también bloquee el mecánico.
    expect((await ele.c.post(url, { equipos: [{ equipo: 'Motor bomba B-1 (TG-3/Q1)', candado: '7' }, { equipo: 'Agitador (TG-3/Q2)', candado: '8' }], otra_especialidad: true, caja_departamental: 'Caja 2', confirmado: true })).json())
      .toMatchObject({ terminado: false, pendientes: ['MEC'] });
    expect((await mec.c.post(url, { equipos: [{ equipo: 'Válvula de vapor V-3', candado: '21' }], caja_departamental: 'Caja 2', confirmado: true })).json()).toMatchObject({ terminado: true });
    const lp = await app.db.selectFrom('permiso_loto').selectAll().where('orden_id', '=', oid).executeTakeFirstOrThrow();
    expect(lp.candados).toContain('Motor bomba B-1 (TG-3/Q1): 7');
    expect(lp.candados).toContain('Válvula de vapor V-3: 21');
    // Prevención revisa lo que indicó el técnico y autoriza.
    const ptId = (await app.db.selectFrom('trabajo_contratista').select('permiso_trabajo_id').where('id', '=', r.id).executeTakeFirstOrThrow()).permiso_trabajo_id!;
    expect((await p.pedir('POST', '/api/portal/candados', { rut: resp.rut, candado: 'K-5' })).statusCode).toBe(200);
    expect((await prev.c.post(`/api/permisos-trabajo/${ptId}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    // Verificador LOTO (v0.17.3): II = los técnicos de turno que bloquearon, cada uno con sus equipos; IV = el personal contratista.
    const v = (await prev.c.get(`/api/loto/${lp.id}/verificador`)).json();
    expect(v.ejecutantes).toHaveLength(2);
    expect(v.ejecutantes[0].candados).toEqual(['Motor bomba B-1 (TG-3/Q1): 7', 'Agitador (TG-3/Q2): 8']);
    expect(v.ejecutantes[1].candados).toEqual(['Válvula de vapor V-3: 21']);
    expect(v.trabajadores).toMatchObject([{ nombre: 'Juan Díaz', empresa: 'Bombas SpA', candado: 'K-5' }]);
    void cred;
  });
});
