import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, PASS, clienteCon, crearEstructura, nuevaApp, METODOLOGIA_OK } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
const cred = { password: PASS };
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
class Portal {
  cookie = '';
  async pedir(method: 'GET' | 'POST', url: string, payload?: unknown) {
    const r = await app.inject({ method, url, payload: payload as never, headers: { cookie: this.cookie, 'x-sigi': '1' } });
    const c = r.cookies.find((x) => x.name === 'sigi_portal');
    if (c) this.cookie = `sigi_portal=${c.value}`;
    return r;
  }
}
const tipo = async (codigo: string) => (await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', codigo).executeTakeFirstOrThrow());
const punto = (codigo: string) => ({ codigo, ubicacion: 'Pasarela pulper', descripcion: `Válvula de aire ${codigo}`, tipo_energia: 'NEUMATICA', dispositivo: codigo,
  instrucciones: 'Cerrar y purgar', metodo_verificacion: 'Manómetro en cero' });

describe('Tareas tipo cargadas por prevención (v0.9.0)', () => {
  it('el supervisor escribe la tarea y SIGI carga procedimiento, bloqueos y varios permisos; la contratista pide todos y el trabajo no inicia sin todos autorizados ni sin los puntos del procedimiento', async () => {
    const e = await crearEstructura(admin, 'TT1');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'PULP-1', nombre: 'Pulper 1' })).json();
    const otra = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'PULP-2', nombre: 'Pulper 2' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
    const sup = await clienteCon(app, ['SUPERVISOR_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const tec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const [mec, alt, conf] = await Promise.all([tipo('MECANICO'), tipo('ALTURA'), tipo('CONFINADO')]);

    // 1. Prevención carga la tarea tipo una sola vez: procedimiento con energías, puntos a bloquear y permisos requeridos.
    const p1 = (await prev.c.post(`/api/maquinas/${maquina.id}/seguridad/puntos`, punto('V-AIRE-1'))).json();
    const p2 = (await prev.c.post(`/api/maquinas/${maquina.id}/seguridad/puntos`, punto('V-AIRE-2'))).json();
    const pOtra = (await prev.c.post(`/api/maquinas/${otra.id}/seguridad/puntos`, punto('V-X'))).json();
    const proc = { nombre_actividad: 'Limpieza pulper', equipos: 'Agitador, bomba de descarga', secuencia: ['Bloquear', 'Ventilar', 'Ingresar con vigía', 'Limpiar'],
      maquinas: [maquina.id], energias: ['ELECTRICA', 'NEUMATICA'], tipos_permiso: [mec.id, alt.id, conf.id] };
    expect((await sup.c.post('/api/procedimientos', proc)).statusCode).toBe(403); // solo prevención
    expect((await prev.c.post('/api/procedimientos', { ...proc, puntos: [pOtra.id] })).statusCode).toBe(400); // punto de otra máquina
    const pr = (await prev.c.post('/api/procedimientos', { ...proc, puntos: [p1.id] })).json();
    expect((await prev.c.post(`/api/procedimientos/${pr.id}/publicar`, {})).statusCode).toBe(200);
    const det = (await prev.c.get(`/api/procedimientos/${pr.id}`)).json();
    expect(det.tipos_permiso.map((t: { codigo: string }) => t.codigo).sort()).toEqual(['ALTURA', 'CONFINADO', 'MECANICO']);
    expect(det.puntos.map((p: { codigo: string }) => p.codigo)).toEqual(['V-AIRE-1']);
    // Publicado, no se cambia (la nueva versión hereda todo).
    await expect(app.db.deleteFrom('procedimiento_tipo_permiso').where('procedimiento_id', '=', pr.id).execute()).rejects.toThrow(/borrador/);
    const v2 = (await prev.c.post(`/api/procedimientos/${pr.id}/nueva-version`)).json();
    expect((await prev.c.get(`/api/procedimientos/${v2.id}`)).json().tipos_permiso).toHaveLength(3);

    // 2. El supervisor escribe el nombre y SIGI sugiere la tarea con todo lo cargado (sin tildes ni mayúsculas).
    const sug = (await sup.c.get(`/api/procedimientos/sugerencias?maquina_id=${maquina.id}&q=LIMPIEZA%20p%C3%BAlper`)).json();
    expect(sug).toHaveLength(1);
    expect(sug[0]).toMatchObject({ familia_id: pr.familia_id, nombre_actividad: 'Limpieza pulper', exige_loto: true, equipos: 'Agitador, bomba de descarga' });
    expect(sug[0].tipos_permiso).toHaveLength(3);
    expect(sug[0].energias).toEqual(expect.arrayContaining(['ELECTRICA', 'NEUMATICA']));
    expect((await sup.c.get(`/api/procedimientos/sugerencias?maquina_id=${otra.id}&q=limpieza`)).json()).toHaveLength(0); // otra máquina

    // 3. Programa el trabajo de contratista con la tarea: los permisos de prevención se agregan solos.
    const emp = (await prev.c.post('/api/contratistas/empresas', { rut: rut(), razon_social: 'Limpiezas Industriales SpA', contacto_nombre: 'Ana' })).json();
    const resp = (await sup.c.post(`/api/contratistas/empresas/${emp.id}/trabajadores`, { rut: rut(), nombres: 'Ana', apellidos: 'Rojas', induccion_vigente_hasta: '2030-12-31' })).json();
    const base = { empresa_id: emp.id, responsable_id: resp.id, maquina_id: maquina.id, titulo: 'Limpieza pulper',
      inicio_previsto: new Date().toISOString(), fin_previsto: new Date(Date.now() + 6 * 3600_000).toISOString() };
    expect((await sup.c.post('/api/contratistas/trabajos', { ...base, titulo: 'Pintura de barandas' })).json().error.codigo).toBe('VALIDACION'); // sin tarea ni permisos
    // Solo con escribir el nombre, SIGI reconoce la tarea.
    const auto = (await sup.c.get(`/api/contratistas/trabajos/${(await sup.c.post('/api/contratistas/trabajos', base)).json().id}`)).json();
    expect(auto).toMatchObject({ procedimiento_familia_id: pr.familia_id, requiere_loto: true });
    expect(auto.permisos).toHaveLength(3);
    const r = (await sup.c.post('/api/contratistas/trabajos', { ...base, procedimiento_familia_id: pr.familia_id })).json();
    const tc = (await sup.c.get(`/api/contratistas/trabajos/${r.id}`)).json();
    expect(tc.requiere_loto).toBe(true);
    expect(tc.permisos.map((x: { tipo_codigo: string; origen: string }) => `${x.tipo_codigo}:${x.origen}`).sort())
      .toEqual(['ALTURA:PROCEDIMIENTO', 'CONFINADO:PROCEDIMIENTO', 'MECANICO:PROCEDIMIENTO']);
    expect(tc.tipo_permiso).toContain('Trabajo en altura');

    // 4. La contratista ve todo y envía: se solicita un permiso por tipo.
    const portal = new Portal();
    await portal.pedir('POST', '/api/portal/ingreso', { rut: resp.rut, codigo: r.codigo_acceso });
    const pt = (await portal.pedir('GET', '/api/portal/trabajo')).json();
    expect(pt.permisos).toHaveLength(3);
    expect(pt.seguridad.procedimientos[0].nombre_actividad).toBe('Limpieza pulper');
    const reqs = [mec, alt, conf].flatMap((t) => t.requisitos).map((q) => ({ requisito: q, cumple: true }));
    const env = await portal.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [resp.id], instruccion_declarada: true, requisitos: reqs });
    expect(env.statusCode).toBe(200);
    const permisos = (await sup.c.get(`/api/contratistas/trabajos/${r.id}`)).json().permisos as { tipo_codigo: string; permiso_trabajo_id: string; permiso_estado: string }[];
    expect(permisos.every((x) => x.permiso_trabajo_id && x.permiso_estado === 'SOLICITADO')).toBe(true);
    const id = (c: string) => permisos.find((x) => x.tipo_codigo === c)!.permiso_trabajo_id;

    // Prevención pide corregir uno: el portal permite reenviar solo ese.
    expect((await prev.c.post(`/api/permisos-trabajo/${id('ALTURA')}/correccion`, { motivo: 'Indicar punto de anclaje' })).statusCode).toBe(200);
    expect((await portal.pedir('GET', '/api/portal/trabajo')).json().puede_enviar).toBe(true);
    expect((await portal.pedir('POST', '/api/portal/trabajo/enviar', { trabajadores_ids: [resp.id], instruccion_declarada: true, requisitos: reqs })).json().permiso).not.toContain(',');

    // 5. LOTO: los puntos que manda el procedimiento son obligatorios (V-AIRE-2 no lo es).
    await portal.pedir('POST', '/api/portal/trabajo/solicitar-bloqueo');
    const pl = (await tec.c.post(`/api/ordenes/${tc.orden_id}/loto/iniciar`, {})).json();
    const lotoDet = (await tec.c.get(`/api/loto/${pl.id}/candados`)).json();
    expect(lotoDet.puntos.find((x: { id: string }) => x.id === p1.id).exigido_procedimiento).toBe(true);
    expect(lotoDet.puntos.find((x: { id: string }) => x.id === p2.id).exigido_procedimiento).toBe(false);
    const terminar = { candados: 'C-1', candado_personal: 'CP-T', llaves_en_caja: true, caja_departamental: 'Caja 1', metodologia: METODOLOGIA_OK };
    const sinPunto = (await tec.c.post(`/api/ordenes/${tc.orden_id}/loto/terminar`, terminar)).json();
    expect(sinPunto.error).toMatchObject({ codigo: 'PUNTOS_PENDIENTES' });
    expect(sinPunto.error.mensaje).toContain('V-AIRE-1');
    expect((await tec.c.post(`/api/loto/${pl.id}/puntos`, { punto_id: p1.id, candado: 'PZ-1', energia_cero: true })).statusCode).toBe(201);
    expect((await tec.c.post(`/api/ordenes/${tc.orden_id}/loto/terminar`, terminar)).statusCode).toBe(200);
    expect((await portal.pedir('POST', '/api/portal/candados', { rut: resp.rut, candado: 'K-1' })).statusCode).toBe(200);
    expect((await sup.c.post(`/api/loto/${pl.id}/candado-supervisor`, { candado: 'S-1' })).statusCode).toBe(201);

    // 6. Con un permiso sin autorizar, la firma del LOTO no inicia el trabajo.
    // Formatos de prevención (0.11.0): firma del supervisor solicitante (altura) y del supervisor CHIMOLSA con atmósfera medida (confinado).
    expect((await prev.c.post(`/api/permisos-trabajo/${id('ALTURA')}/autorizar`, { credencial: cred, revisado: true })).json().error.codigo).toBe('FORMATO_INCOMPLETO');
    expect((await sup.c.post(`/api/permisos-trabajo/${id('ALTURA')}/firmar`, { rol: 'SOLICITANTE', credencial: cred, conforme: true })).statusCode).toBe(201);
    expect((await sup.c.post(`/api/permisos-trabajo/${id('CONFINADO')}/firmar`, { rol: 'SUPERVISOR', credencial: cred, conforme: true })).statusCode).toBe(201);
    for (const c of ['MECANICO', 'ALTURA']) expect((await prev.c.post(`/api/permisos-trabajo/${id(c)}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    const firma = await prev.c.post(`/api/ordenes/${tc.orden_id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true });
    expect(firma.statusCode).not.toBe(200);
    expect(JSON.stringify(firma.json())).toMatch(/permiso de trabajo/i);
    const confSinMedir = await prev.c.post(`/api/permisos-trabajo/${id('CONFINADO')}/autorizar`, { credencial: cred, revisado: true });
    expect(confSinMedir.json().error.mensaje).toMatch(/medición de atmósfera/);
    const medir = (o2: number, co: number) => prev.c.post(`/api/permisos-trabajo/${id('CONFINADO')}/mediciones`, { medido_en: new Date().toISOString(), o2, lie: 0, co, h2s: 0 });
    expect((await medir(20.9, 5)).json().dentro_limites).toBe(false);
    expect((await prev.c.post(`/api/permisos-trabajo/${id('CONFINADO')}/autorizar`, { credencial: cred, revisado: true })).json().error.mensaje).toMatch(/dentro de los límites/);
    expect((await medir(20.9, 0)).json().dentro_limites).toBe(true);
    expect((await prev.c.post(`/api/permisos-trabajo/${id('CONFINADO')}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    expect((await prev.c.post(`/api/ordenes/${tc.orden_id}/loto/firmar`, { credencial: cred, bloqueos_revisados: true })).statusCode).toBe(200);
    expect((await portal.pedir('GET', '/api/portal/trabajo')).json()).toMatchObject({ estado: 'EN_EJECUCION' });
  });

  it('una orden manual o de la carta Gantt reconoce la tarea por su nombre y no inicia sin los permisos que exige prevención', async () => {
    const e = await crearEstructura(admin, 'TT2');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'TPM-9', nombre: 'TPM 9' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
    const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const alt = await tipo('ALTURA');
    const pr = (await prev.c.post('/api/procedimientos', { nombre_actividad: 'Cambio de luminarias', secuencia: ['Delimitar', 'Subir con arnés'], maquinas: [maquina.id], tipos_permiso: [alt.id] })).json();
    await prev.c.post(`/api/procedimientos/${pr.id}/publicar`, {});
    // Sin tarea cargada se programa igual (como siempre).
    const libre = await sup.c.post('/api/ordenes', { maquina_id: maquina.id, titulo: 'Revisión de tablero', fecha_programada: '2030-02-01', duracion_estimada_min: 30, requiere_loto: false, responsable_id: tec.id });
    expect(libre.statusCode).toBe(201);
    expect(libre.json().procedimiento_familia_id).toBeNull();
    // El nombre escrito contiene la tarea: SIGI la reconoce aunque cambien mayúsculas y tildes.
    const r = await sup.c.post('/api/ordenes', { maquina_id: maquina.id, titulo: 'CAMBIO DE LUMINÁRIAS sector norte', fecha_programada: '2030-02-01', duracion_estimada_min: 60,
      requiere_loto: false, responsable_id: tec.id });
    expect(r.statusCode).toBe(201);
    const o = r.json();
    expect(o.procedimiento_familia_id).toBe(pr.familia_id);
    await app.db.updateTable('orden_trabajo').set({ fecha_programada: sql`sigi_hoy_maquina(maquina_id)` as never }).where('id', '=', o.id).execute();
    const det = (await tec.c.get(`/api/ordenes/${o.id}`)).json();
    expect(det.tarea.tipos_permiso).toMatchObject([{ nombre: alt.nombre, permiso: null }]);
    // Sin el permiso de altura autorizado, no inicia (regla en la base de datos).
    const sin = await tec.c.post(`/api/ordenes/${o.id}/iniciar`);
    expect(sin.statusCode).not.toBe(200);
    expect(JSON.stringify(sin.json())).toMatch(/trabajo en altura/i);
    const pt = (await tec.c.post('/api/permisos-trabajo', { tipo_id: alt.id, orden_id: o.id, descripcion: 'Cambio de luminarias', inicio_previsto: new Date().toISOString(),
      fin_previsto: new Date(Date.now() + 3 * 3600_000).toISOString(), requisitos: alt.requisitos.map((q) => ({ requisito: q, cumple: true })) })).json();
    expect((await tec.c.post(`/api/permisos-trabajo/${pt.id}/firmar`, { rol: 'SOLICITANTE', credencial: cred, conforme: true })).statusCode).toBe(201);
    expect((await prev.c.post(`/api/permisos-trabajo/${pt.id}/autorizar`, { credencial: cred, revisado: true })).statusCode).toBe(200);
    expect((await tec.c.post(`/api/ordenes/${o.id}/iniciar`)).statusCode).toBe(200);
  });
});
