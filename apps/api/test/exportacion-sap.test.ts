import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import ExcelJS from 'exceljs';
import { Cliente, clienteCon, crearEstructura, nuevaApp, PASS } from './ayudas';
import { proponerVinculos, type UbicacionSap } from '../src/modules/sap/ubicaciones';

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => {
  app = await nuevaApp({ sapActivo: true });
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

const cred = { password: PASS };
const hoy = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });

describe('Exportación a SAP PM (v0.10.0)', () => {
  it('guarda los códigos SAP opcionales y los valida', async () => {
    const e = await crearEstructura(admin, 'SAPV');
    const mal = await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'SAPV-1', nombre: 'X', sap_equipo: 'con espacios no' });
    expect(mal.statusCode).toBe(400);
    const ok = await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'SAPV-1', nombre: 'X', sap_equipo: '10004512', sap_ubicacion_tecnica: 'CH01-N1-HART1' });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ sap_equipo: '10004512', sap_ubicacion_tecnica: 'CH01-N1-HART1' });
    // Vacío = sin código; la planta toma las clases SAP estándar por defecto.
    const pl = await admin.put(`/api/admin/plantas/${e.planta.id}`, { codigo: e.planta.codigo, nombre: e.planta.nombre, sap_centro: 'CH01', sap_clase_orden_correctiva: '' });
    expect(pl.statusCode).toBe(200);
    expect(pl.json()).toMatchObject({ sap_centro: 'CH01', sap_clase_aviso_falla: 'M1', sap_clase_orden_correctiva: 'PM01', sap_clase_orden_preventiva: 'PM02' });
  });

  it('exporta aviso, orden correctiva, horas y repuestos de una falla, con los códigos SAP y lo que falta', async () => {
    const e = await crearEstructura(admin, 'SAPX');
    await admin.put(`/api/admin/plantas/${e.planta.id}`, { codigo: e.planta.codigo, nombre: e.planta.nombre, sap_centro: 'CH01', sap_grupo_planificacion: 'M01' });
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'HART-SAP', nombre: 'Hartmann SAP', sap_equipo: '10004512', sap_ubicacion_tecnica: 'CH01-N1-HART1' })).json();
    const sinCodigo = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'KEY-SAP', nombre: 'Keyes sin código' })).json();
    const repuesto = (await admin.post('/api/admin/repuestos', { codigo: 'CONT-SAP-9', nombre: 'Contactor 9A', unidad: 'UN', sap_material: '300012345' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const op = await clienteCon(app, ['OPERADOR'], { alcances: alc });
    const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    await app.db.updateTable('usuario').set({ sap_numero_personal: '4521' }).where('id', '=', tec.id).execute();
    const tipo = (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', 'F-ELEC').executeTakeFirstOrThrow()).id;

    for (const m of [maquina, sinCodigo]) {
      const r = await op.c.post('/api/fallas', { maquina_id: m.id, tipo_detencion_id: tipo, descripcion: `Motor principal no arranca en ${m.codigo} después del cambio de formato`,
        prioridad: 'CRITICA', estado_maquina: 'DETENIDA' });
      expect(r.statusCode).toBe(201);
      const id = r.json().solicitud.id;
      await tec.c.post(`/api/solicitudes/${id}/aceptar`);
      await tec.c.post(`/api/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: m.id, confirma_ubicacion: true });
      const fin = await tec.c.post(`/api/solicitudes/${id}/finalizar`, { credencial: cred, diagnostico: 'Contactor quemado', causa: 'Desgaste',
        trabajo_realizado: 'Reemplazo de contactor', estado_final: 'REPARADA', repuestos: [{ repuesto_id: repuesto.id, cantidad: 2 }, { descripcion: 'Terminal de cobre', cantidad: 4, unidad: 'UN' }] });
      expect(fin.statusCode).toBe(200);
    }

    // El operador no exporta.
    expect((await op.c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=${hoy()}`)).statusCode).toBe(403);
    expect((await sup.c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=2020-01-01`)).statusCode).toBe(400);

    // "Solo terminados": las solicitudes aún no están cerradas (falta la puesta en marcha).
    const terminados = (await sup.c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=${hoy()}&planta_id=${e.planta.id}`)).json();
    const totalAvisos = (h: { hojas: { clave: string; filas: { maquina_codigo: string }[] }[] }, cod: string) =>
      h.hojas.find((x) => x.clave === 'avisos')!.filas.filter((f) => f.maquina_codigo === cod).length;
    expect(totalAvisos(terminados, 'HART-SAP')).toBe(0);

    const r = await sup.c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=${hoy()}&alcance=todos&planta_id=${e.planta.id}`);
    expect(r.statusCode).toBe(200);
    const d = r.json();
    const hoja = (c: string) => d.hojas.find((x: { clave: string }) => x.clave === c);
    const aviso = hoja('avisos').filas.find((f: { maquina_codigo: string }) => f.maquina_codigo === 'HART-SAP');
    expect(aviso).toMatchObject({ clase_aviso: 'M1', centro: 'CH01', equipo: '10004512', ubicacion_tecnica: 'CH01-N1-HART1', prioridad: '1',
      parada: 'X', grupo_planificacion: 'M01', falta: expect.not.stringContaining('equipo') });
    expect(aviso.texto_breve.length).toBeLessThanOrEqual(40);
    expect(aviso.texto_largo).toContain('Causa: Desgaste');
    expect(aviso.fecha_aviso).toMatch(/^\d{2}\.\d{2}\.\d{4}$/);

    const orden = hoja('ordenes').filas.find((f: { maquina_codigo: string }) => f.maquina_codigo === 'HART-SAP');
    expect(orden).toMatchObject({ clase_orden: 'PM01', tipo_sigi: 'Correctiva', aviso_ref: aviso.ref_sigi, responsable_np: '4521' });

    const notif = hoja('notificaciones').filas.find((f: { orden_ref: string }) => f.orden_ref === aviso.ref_sigi);
    expect(notif).toMatchObject({ numero_personal: '4521', unidad: 'H', operacion: '0010', centro: 'CH01' });
    expect(typeof notif.trabajo_real).toBe('number');

    const reps = hoja('repuestos').filas.filter((f: { orden_ref: string }) => f.orden_ref === aviso.ref_sigi);
    expect(reps).toHaveLength(2);
    expect(reps.find((x: { material: string | null }) => x.material === '300012345')).toMatchObject({ cantidad: 2, clase_movimiento: '261', falta: '' });
    expect(reps.find((x: { material: string | null }) => !x.material).falta).toMatch(/no está en el catálogo/);

    // La máquina sin códigos queda señalada en el resumen.
    expect(d.faltantes.map((x: { dato: string }) => x.dato)).toContain('equipo o ubicación técnica SAP de KEY-SAP');

    // Excel: libro con hoja Léame y las cinco hojas; la descarga queda en la bitácora.
    const x = await sup.c.get(`/api/sap/exportacion.xlsx?desde=${hoy()}&hasta=${hoy()}&alcance=todos&planta_id=${e.planta.id}`);
    expect(x.statusCode).toBe(200);
    expect(x.headers['content-disposition']).toContain('.xlsx');
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(x.rawPayload as never);
    expect(libro.worksheets.map((w) => w.name)).toEqual(['Léame', 'Avisos', 'Órdenes', 'Notificaciones', 'Repuestos', 'Detenciones']);
    expect(String(libro.getWorksheet('Avisos')!.getRow(1).getCell(3).value)).toBe('Texto breve (QMTXT, 40)');
    const ev = await app.db.selectFrom('evento').select('datos').where('tipo', '=', 'EXPORTACION_SAP').where('usuario_id', '=', sup.id).execute();
    expect(ev.length).toBe(1);

    // CSV: punto y coma, BOM y coma decimal.
    const csv = await sup.c.get(`/api/sap/exportacion.csv?hoja=repuestos&desde=${hoy()}&hasta=${hoy()}&alcance=todos&planta_id=${e.planta.id}`);
    expect(csv.statusCode).toBe(200);
    expect(csv.body.charCodeAt(0)).toBe(0xfeff);
    expect(csv.body.split('\r\n')[0]).toContain('Material (MATNR);Descripción');
    expect(csv.body).toMatch(/300012345;Contactor 9A;2;UN;CH01;;261/);
  });

  it('exporta las órdenes preventivas ejecutadas con sus horas por ejecutor y repuestos', async () => {
    const e = await crearEstructura(admin, 'SAPO');
    await admin.put(`/api/admin/plantas/${e.planta.id}`, { codigo: e.planta.codigo, nombre: e.planta.nombre, sap_centro: 'CH02', sap_clase_orden_preventiva: 'pm02' });
    const m = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'TPM-SAP', nombre: 'TPM', sap_ubicacion_tecnica: 'CH02-N2-TPM1' })).json();
    const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: [{ planta_id: e.planta.id }], especialidad: 'MEC' });
    const t1 = await clienteCon(app, ['TECNICO_MECANICO_ADM'], { alcances: [{ planta_id: e.planta.id }], especialidad: 'MEC' });
    const t2 = await clienteCon(app, ['TECNICO_MECANICO_ADM'], { alcances: [{ planta_id: e.planta.id }], especialidad: 'MEC' });
    const o = await app.db.insertInto('orden_trabajo').values({ codigo: `OT-SAP-${Date.now()}`, maquina_id: m.id, tipo: 'PREVENTIVA', titulo: 'Cambio de rodamientos del ventilador',
      fecha_programada: hoy(), duracion_estimada_min: 120, requiere_loto: false, creada_por: sup.id } as never).returning('id').executeTakeFirstOrThrow();
    await app.db.insertInto('orden_ejecutor').values([{ orden_id: o.id, usuario_id: t1.id, asignado_por: sup.id }, { orden_id: o.id, usuario_id: t2.id, asignado_por: sup.id }]).execute();
    await app.db.updateTable('orden_trabajo').set({ estado: 'EN_EJECUCION', iniciada_por: t1.id, iniciada_en: new Date(Date.now() - 90 * 60_000) } as never).where('id', '=', o.id).execute();
    await app.db.updateTable('orden_trabajo').set({ estado: 'EJECUTADA', ejecutada_por: t1.id, ejecutada_en: new Date(), trabajo_realizado: 'Rodamientos cambiados' } as never).where('id', '=', o.id).execute();
    await app.db.insertInto('orden_repuesto').values({ orden_id: o.id, descripcion: 'Rodamiento 6205', cantidad: 2, unidad: 'UN' }).execute();

    const d = (await sup.c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=${hoy()}&planta_id=${e.planta.id}`)).json();
    const hoja = (c: string) => d.hojas.find((x: { clave: string }) => x.clave === c).filas;
    const orden = hoja('ordenes').find((f: { maquina_codigo: string }) => f.maquina_codigo === 'TPM-SAP');
    expect(orden).toMatchObject({ clase_orden: 'PM02', tipo_sigi: 'Preventiva', centro: 'CH02', trabajo_plan_h: 2, ubicacion_tecnica: 'CH02-N2-TPM1' });
    expect(orden.trabajo_real_h).toBeCloseTo(3, 1);   // 1,5 h × 2 ejecutores
    const horas = hoja('notificaciones').filter((f: { orden_ref: string }) => f.orden_ref === orden.ref_sigi);
    expect(horas).toHaveLength(2);
    expect(horas[0]).toMatchObject({ notificacion_final: 'X', falta: expect.stringContaining('N° de personal SAP') });
    expect(hoja('repuestos').filter((f: { orden_ref: string }) => f.orden_ref === orden.ref_sigi)).toHaveLength(1);
  });

  it('solo exporta las máquinas dentro del alcance del usuario', async () => {
    const a = await crearEstructura(admin, 'SAPA');
    const b = await crearEstructura(admin, 'SAPB');
    const mb = (await admin.post('/api/admin/maquinas', { area_id: b.area.id, codigo: 'SAPB-1', nombre: 'Otra planta' })).json();
    const op = await clienteCon(app, ['OPERADOR'], { alcances: [{ planta_id: b.planta.id }] });
    const tipo = (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', 'F-ELEC').executeTakeFirstOrThrow()).id;
    expect((await op.c.post('/api/fallas', { maquina_id: mb.id, tipo_detencion_id: tipo, descripcion: 'Falla en otra planta', prioridad: 'BAJA', estado_maquina: 'DETENIDA' })).statusCode).toBe(201);
    // Un supervisor de turno con exportación pero acotado a la planta A (sin "ver todas las máquinas").
    const g = await clienteCon(app, ['GERENTE'], { alcances: [{ planta_id: a.planta.id }] });
    await app.db.deleteFrom('usuario_rol').where('usuario_id', '=', g.id).execute();
    const rol = await app.db.insertInto('rol').values({ codigo: `EXP_${Date.now()}`, nombre: `Exporta ${Date.now()}`, descripcion: null }).returning('id').executeTakeFirstOrThrow();
    await app.db.insertInto('rol_permiso').values([{ rol_id: rol.id, permiso_codigo: 'reportes.exportar' }, { rol_id: rol.id, permiso_codigo: 'maquinas.ver' }]).execute();
    await app.db.insertInto('usuario_rol').values({ usuario_id: g.id, rol_id: rol.id }).execute();
    const c = new Cliente(app);
    await c.login(g.username);
    const d = (await c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=${hoy()}&alcance=todos`)).json();
    const codigos = d.hojas.flatMap((h: { filas: { maquina_codigo?: string }[] }) => h.filas.map((f) => f.maquina_codigo));
    expect(codigos).not.toContain('SAPB-1');
  });
});

/** Exportación IH06 mínima con la estructura real de la planta 2501 (raíz → nave/módulo → máquina → sistemas). */
async function ih06(): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  const ws = libro.addWorksheet('Sheet1');
  ws.addRow(['Ubicación técnica', 'Denominación de la ubicación técnica', 'Grupo planificación', 'Centro planificación', 'Perfil de catálogo', 'Centro de coste', 'Ubicación técnica superior', 'Status del sistema']);
  for (const r of [
    ['2501', 'PLANTA MOLDEADOS', '', '2501', '', '', '', 'CREA'],
    ['2501-NV1', 'NAVE 1', '100', '2501', '', '', '2501', 'CREA'],
    ['2501-NV1-410', 'HARTMAN 1', '100', '2501', '4F-HARTM', '3CL26M0410', '2501-NV1', 'CREA'],
    ['2501-NV1-410-ELE', 'SISTEMA ELÉCTRICO', '100', '2501', '4F-HARTM', '3CL26M0410', '2501-NV1-410', 'CREA'],
    ['2501-NV1-416', 'KEYES 2', '100', '2501', '4F-KEYES', '3CL26M0416', '2501-NV1', 'CREA'],
    ['2501-NV1-AUX', 'EQUIPOS AUXILIARES', '100', '2501', '', '3CL26M0470', '2501-NV1', 'CREA'],
    ['2501-MCO', 'MÓDULO DE CONVERSIÓN', '110', '2501', '', '', '2501', 'CREA'],
    ['2501-MCO-423', 'PLANCHADORA 1', '110', '2501', '4F-PLANC', '3CL26M0423', '2501-MCO', 'CREA'],
    ['2501-MCO-424', 'PLANCHADORA 2', '110', '2501', '4F-PLANC', '3CL26M0424', '2501-MCO', 'CREA'],
  ]) ws.addRow(r);
  return Buffer.from(await libro.xlsx.writeBuffer());
}
const subir = (c: Cliente, contenido: Buffer) => {
  const limite = '----sigi';
  const cuerpo = Buffer.concat([Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="archivo"; filename="EXPORT.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`), contenido, Buffer.from(`\r\n--${limite}--\r\n`)]);
  return app.inject({ method: 'POST', url: '/api/archivos', payload: cuerpo, headers: { cookie: c.cookie, 'x-sigi': '1', 'content-type': `multipart/form-data; boundary=${limite}` } });
};

describe('Vincular máquinas con ubicaciones técnicas SAP (IH06)', () => {
  it('propone por nombre y nave (Hartmann = HARTMAN, Plancha = PLANCHADORA) sin repetir ubicaciones', () => {
    const u = (codigo: string, denominacion: string, superior: string): UbicacionSap => ({ codigo, denominacion, superior, centro: '2501', grupo_planificacion: null,
      centro_coste: null, perfil_catalogo: null, estado: 'CREA', nivel: codigo.split('-').length });
    const lista = [u('2501-NV1', 'NAVE 1', '2501'), u('2501-NV2', 'NAVE 2', '2501'), u('2501-MCO', 'MÓDULO DE CONVERSIÓN', '2501'),
      u('2501-NV1-410', 'HARTMAN 1', '2501-NV1'), u('2501-NV2-411', 'HARTMAN 2', '2501-NV2'), u('2501-NV2-413', 'TPM1', '2501-NV2'),
      u('2501-MCO-420', 'IMPRESORA 1', '2501-MCO'), u('2501-MCO-422', 'ETIQUETADORA', '2501-MCO'), u('2501-MCO-423', 'PLANCHADORA 1', '2501-MCO'),
      u('2501-MCO-423-PLA', 'SISTEMA DE PLANCHADO', '2501-MCO-423')];
    const m = (id: string, codigo: string, nombre: string, nave: string) => ({ id, codigo, nombre, nave, sap_ubicacion_tecnica: null });
    const r = proponerVinculos([m('1', 'HARTMANN-1', 'Hartmann 1', 'Nave 1'), m('2', 'HARTMANN-2', 'Hartmann 2', 'Nave 2'), m('3', 'TPM-1', 'TPM 1', 'Nave 2'),
      m('4', 'IMPRESORA-1', 'Impresora', 'Módulo de conversión'), m('5', 'ETIQUETADORA-1', 'Etiquetadora', 'Módulo de conversión'),
      m('6', 'PLANCHA-1', 'Plancha 1', 'Módulo de conversión'), m('7', 'PLANCHA-2', 'Plancha 2', 'Módulo de conversión')], lista);
    expect(Object.fromEntries(r.map((x) => [x.codigo, x.propuesta]))).toEqual({ 'HARTMANN-1': '2501-NV1-410', 'HARTMANN-2': '2501-NV2-411', 'TPM-1': '2501-NV2-413',
      'IMPRESORA-1': '2501-MCO-420', 'ETIQUETADORA-1': '2501-MCO-422', 'PLANCHA-1': '2501-MCO-423', 'PLANCHA-2': null });
    expect(r.find((x) => x.codigo === 'PLANCHA-1')!.confianza).toBe('parecida');
  });

  it('lee la exportación, el administrador confirma y quedan ubicación, centro de coste, grupo y centro de la planta', async () => {
    const e = await crearEstructura(admin, 'IH6');
    const h1 = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'HARTMANN-1', nombre: 'Hartmann 1' })).json();
    const k2 = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'KEYES-2', nombre: 'Keyes 2' })).json();
    const arch = await subir(admin, await ih06());
    expect(arch.statusCode).toBe(201);
    const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: [{ planta_id: e.planta.id }] });
    expect((await sup.c.post('/api/sap/ubicaciones/analizar', { archivo_id: arch.json().id })).statusCode).toBe(403);
    const a = await admin.post('/api/sap/ubicaciones/analizar', { archivo_id: arch.json().id });
    expect(a.statusCode).toBe(200);
    const d = a.json();
    expect(d).toMatchObject({ total_ubicaciones: 9, centro: '2501' });
    expect(d.candidatas.map((c: { codigo: string }) => c.codigo)).toEqual(['2501-NV1-410', '2501-NV1-416', '2501-MCO-423', '2501-MCO-424']);
    const p = (id: string) => d.propuestas.find((x: { maquina_id: string }) => x.maquina_id === id);
    expect(p(h1.id)).toMatchObject({ propuesta: '2501-NV1-410', centro_coste: '3CL26M0410', grupo_planificacion: '100', confianza: 'exacta' });
    // Nada se guarda hasta confirmar.
    expect((await app.db.selectFrom('maquina').select('sap_ubicacion_tecnica').where('id', '=', h1.id).executeTakeFirstOrThrow()).sap_ubicacion_tecnica).toBeNull();
    const dup = await admin.post('/api/sap/ubicaciones/aplicar', { centro: '2501', asignaciones: [
      { maquina_id: h1.id, ubicacion_tecnica: '2501-NV1-410' }, { maquina_id: k2.id, ubicacion_tecnica: '2501-NV1-410' }] });
    expect(dup.statusCode).toBe(400);
    const ok = await admin.post('/api/sap/ubicaciones/aplicar', { centro: '2501', asignaciones: [
      { maquina_id: h1.id, ubicacion_tecnica: '2501-NV1-410', centro_coste: '3CL26M0410', grupo_planificacion: '100' },
      { maquina_id: k2.id, ubicacion_tecnica: '2501-NV1-416', centro_coste: '3CL26M0416', grupo_planificacion: '100' }] });
    expect(ok.statusCode).toBe(200);
    const mq = await app.db.selectFrom('maquina').select(['sap_ubicacion_tecnica', 'sap_centro_coste', 'sap_grupo_planificacion']).where('id', '=', k2.id).executeTakeFirstOrThrow();
    expect(mq).toEqual({ sap_ubicacion_tecnica: '2501-NV1-416', sap_centro_coste: '3CL26M0416', sap_grupo_planificacion: '100' });
    expect((await app.db.selectFrom('planta').select('sap_centro').where('id', '=', e.planta.id).executeTakeFirstOrThrow()).sap_centro).toBe('2501');
    expect((await app.db.selectFrom('evento').select('id').where('tipo', '=', 'MAQUINA_VINCULADA_SAP').where('maquina_id', '=', h1.id).execute()).length).toBe(1);

    // La orden correctiva exporta el centro de coste y el grupo de la máquina.
    const op = await clienteCon(app, ['OPERADOR'], { alcances: [{ planta_id: e.planta.id }] });
    const tipo = (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', 'F-ELEC').executeTakeFirstOrThrow()).id;
    await op.c.post('/api/fallas', { maquina_id: h1.id, tipo_detencion_id: tipo, descripcion: 'Bomba de vacío detenida', prioridad: 'MEDIA', estado_maquina: 'DETENIDA' });
    const x = (await sup.c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=${hoy()}&alcance=todos&planta_id=${e.planta.id}`)).json();
    const orden = x.hojas.find((h: { clave: string }) => h.clave === 'ordenes').filas[0];
    expect(orden).toMatchObject({ ubicacion_tecnica: '2501-NV1-410', centro: '2501', centro_coste: '3CL26M0410', grupo_planificacion: '100' });
  });
});

describe('Instalación sin SAP', () => {
  it('no existen las rutas de SAP, la sesión lo indica y editar sin campos SAP conserva los códigos guardados', async () => {
    const sinSap = await nuevaApp({ sapActivo: false });
    try {
      const u = await clienteCon(sinSap, ['ADMIN']);
      expect((await u.c.get(`/api/sap/exportacion?desde=${hoy()}&hasta=${hoy()}`)).statusCode).toBe(404);
      expect((await u.c.get('/api/auth/me')).json().sap).toBe(false);
      const e = await crearEstructura(u.c, 'NOSAP');
      await sinSap.db.updateTable('planta').set({ sap_centro: '2501', sap_clase_orden_correctiva: 'ZP01' }).where('id', '=', e.planta.id).execute();
      const r = await u.c.put(`/api/admin/plantas/${e.planta.id}`, { codigo: e.planta.codigo, nombre: 'Planta renombrada' });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ nombre: 'Planta renombrada', sap_centro: '2501', sap_clase_orden_correctiva: 'ZP01' });
      expect((await admin.get('/api/auth/me')).json().sap).toBe(true);
    } finally { await sinSap.close(); }
  });
});
