import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import ExcelJS from 'exceljs';
import { Cliente, clienteCon, crearEstructura, nuevaApp, PASS } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => {
  app = await nuevaApp();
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
