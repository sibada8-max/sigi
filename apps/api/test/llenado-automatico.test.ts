import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Cliente, clienteCon, crearEstructura, nuevaApp } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

describe('Llenado automático de permisos (0.12.0)', () => {
  it('N/A por tarea tipo, datos desde la orden, tipo que falta, N° APTS y examen recordados', async () => {
    const e = await crearEstructura(admin, 'AUTO1');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'AU-1', nombre: 'Hartmann 9', ubicacion: 'Línea norte' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const prev = await clienteCon(app, ['PREVENCIONISTA'], { alcances: alc });
    const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const tec = await clienteCon(app, ['TECNICO_ELECTRICO_ADM'], { alcances: alc, especialidad: 'ELEC' });
    const alt = await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', 'ALTURA').executeTakeFirstOrThrow();
    const izaje = await app.db.selectFrom('tipo_permiso_trabajo').selectAll().where('codigo', '=', 'IZAJE').executeTakeFirstOrThrow();
    const na = [alt.requisitos[2]!, alt.requisitos[5]!];
    const proc = { nombre_actividad: 'Cambio de focos de nave', secuencia: ['Delimitar', 'Subir con arnés'], maquinas: [maquina.id], tipos_permiso: [alt.id, izaje.id] };
    // Solo medidas que existan en el tipo.
    expect((await prev.c.post('/api/procedimientos', { ...proc, requisitos_na: { [alt.id]: ['Inventada'] } })).statusCode).toBe(400);
    const pr = (await prev.c.post('/api/procedimientos', { ...proc, requisitos_na: { [alt.id]: na } })).json();
    expect((await prev.c.post(`/api/procedimientos/${pr.id}/publicar`, {})).statusCode).toBe(200);
    const det = (await prev.c.get(`/api/procedimientos/${pr.id}`)).json();
    expect(det.tipos_permiso.find((t: { id: string }) => t.id === alt.id).requisitos_na).toEqual(na);
    // La nueva versión conserva las N/A.
    const v2 = (await prev.c.post(`/api/procedimientos/${pr.id}/nueva-version`, {})).json();
    expect((await prev.c.get(`/api/procedimientos/${v2.id}`)).json().tipos_permiso.find((t: { id: string }) => t.id === alt.id).requisitos_na).toEqual(na);

    const o = (await sup.c.post('/api/ordenes', { maquina_id: maquina.id, titulo: 'Cambio de focos de nave sector sur', fecha_programada: '2030-03-04', hora_inicio: '09:00',
      duracion_estimada_min: 90, requiere_loto: false, responsable_id: tec.id })).json();
    expect(o.procedimiento_familia_id).toBe(pr.familia_id);
    let s = (await sup.c.get(`/api/permisos-trabajo/sugerencia?orden_id=${o.id}`)).json();
    expect(s.descripcion).toMatch(/Cambio de focos/);
    expect(s.ubicacion).toMatch(/Hartmann 9, Línea norte/);
    expect(s.trabajadores_ids).toEqual([tec.id]);
    expect(s.personal).toBe('PROPIO');
    expect(new Date(s.fin).getTime() - new Date(s.inicio).getTime()).toBe(90 * 60_000);
    expect(new Date(s.inicio).toISOString()).toBe(new Date('2030-03-04T12:00:00Z').toISOString()); // 09:00 en Chile (verano, UTC-3)
    expect(s.tarea.tipos_permiso).toHaveLength(2);
    expect([alt.id, izaje.id]).toContain(s.tipo_sugerido);
    s = (await sup.c.get(`/api/permisos-trabajo/sugerencia?orden_id=${o.id}&tipo_id=${alt.id}`)).json();
    expect(s.requisitos_na).toEqual(na);

    // Se pide el de altura: la próxima sugerencia propone izaje y reutiliza el N° APTS; el examen queda recordado.
    const req = alt.requisitos.map((r) => ({ requisito: r, respuesta: na.includes(r) ? 'NA' : 'SI' }));
    const r = await sup.c.post('/api/permisos-trabajo', { tipo_id: alt.id, orden_id: o.id, descripcion: s.descripcion, ubicacion: s.ubicacion, inicio_previsto: s.inicio, fin_previsto: s.fin,
      requisitos: req, trabajadores_ids: s.trabajadores_ids, examenes: { [tec.id]: true }, n_apts: 'APTS-77', personal: 'PROPIO' });
    expect(r.statusCode).toBe(201);
    s = (await sup.c.get(`/api/permisos-trabajo/sugerencia?orden_id=${o.id}`)).json();
    expect(s.tipo_sugerido).toBe(izaje.id);
    expect(s.n_apts).toBe('APTS-77');
    s = (await sup.c.get(`/api/permisos-trabajo/sugerencia?orden_id=${o.id}&tipo_id=${alt.id}`)).json();
    expect(s.examenes).toEqual({ [tec.id]: true });
    // Quien no solicita permisos no pide sugerencias.
    expect((await prev.c.get(`/api/permisos-trabajo/sugerencia?orden_id=${o.id}`)).statusCode).toBe(403);
  });
});
