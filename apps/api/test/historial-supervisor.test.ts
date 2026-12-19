import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp, PASS } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

const cred = { password: PASS };
const hoy = async () => (await sql<{ d: string }>`SELECT to_char((now() AT TIME ZONE 'America/Santiago')::date, 'YYYY-MM-DD') AS d`.execute(app.db)).rows[0]!.d;
const esp = async (codigo: string) => (await app.db.selectFrom('especialidad').select('id').where('codigo', '=', codigo).executeTakeFirstOrThrow()).id;

describe('Historial del supervisor de especialidad', () => {
  it('ve los trabajos de su especialidad (contratistas y planta) y lo que cerraron los técnicos de turno', async () => {
    const e = await crearEstructura(admin, 'HS1');
    const maquina = (await admin.post('/api/admin/maquinas', { area_id: e.area.id, codigo: 'HS-1', nombre: 'Hartmann HS' })).json();
    const alc = [{ planta_id: e.planta.id }];
    const op = await clienteCon(app, ['OPERADOR'], { alcances: alc });
    const tec = await clienteCon(app, ['TECNICO_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const mec = await clienteCon(app, ['TECNICO_MECANICO'], { alcances: alc, especialidad: 'MEC' });
    const sup = await clienteCon(app, ['SUPERVISOR_ELECTRICO'], { alcances: alc, especialidad: 'ELEC' });
    const elec = await esp('ELEC'); const mecId = await esp('MEC');
    // Técnicos de turno: responsabilidad con turno.
    const turno = await app.db.insertInto('turno').values({ planta_id: e.planta.id, codigo: 'C', nombre: 'Turno C', hora_inicio: '07:00', hora_fin: '15:00' })
      .returning('id').executeTakeFirstOrThrow();
    await app.db.insertInto('responsabilidad').values([
      { usuario_id: tec.id, tipo: 'TECNICO_ELECTRICO', planta_id: e.planta.id, turno_id: turno.id, especialidad_id: elec },
      { usuario_id: mec.id, tipo: 'TECNICO_MECANICO', planta_id: e.planta.id, turno_id: turno.id, especialidad_id: mecId },
    ]).execute();

    // Falla eléctrica resuelta por el técnico de turno.
    const tipo = (await app.db.selectFrom('tipo_detencion').select('id').where('codigo', '=', 'F-ELEC').executeTakeFirstOrThrow()).id;
    const f = await op.c.post('/api/fallas', { maquina_id: maquina.id, tipo_detencion_id: tipo, descripcion: 'Motor no arranca', prioridad: 'MEDIA', estado_maquina: 'DETENIDA' });
    expect(f.statusCode).toBe(201);
    const sol = f.json().solicitud.id as string;
    expect((await tec.c.post(`/api/solicitudes/${sol}/aceptar`)).statusCode).toBe(200);
    expect((await tec.c.post(`/api/solicitudes/${sol}/llegada`, { credencial: cred, maquina_id: maquina.id, confirma_ubicacion: true })).statusCode).toBe(200);
    expect((await tec.c.post(`/api/solicitudes/${sol}/finalizar`, {
      credencial: cred, diagnostico: 'Protección térmica disparada', causa: 'Sobrecarga', trabajo_realizado: 'Rearme de la protección', estado_final: 'REPARADA' })).statusCode).toBe(200);

    // Órdenes: una eléctrica ejecutada por planta, una mecánica (no es suya) y una de contratista que él programó.
    const d = await hoy();
    const ahora = new Date();
    const comun = { maquina_id: maquina.id, fecha_programada: d, duracion_estimada_min: 60, requiere_loto: false };
    await app.db.insertInto('orden_trabajo').values([
      { ...comun, codigo: 'OT-HS-1', tipo: 'PROGRAMADA', titulo: 'Revisión tablero', especialidad_id: elec, estado: 'EJECUTADA',
        iniciada_por: tec.id, iniciada_en: ahora, ejecutada_por: tec.id, ejecutada_en: ahora, trabajo_realizado: 'Reapriete de borneras' },
      { ...comun, codigo: 'OT-HS-2', tipo: 'PROGRAMADA', titulo: 'Cambio de rodamiento', especialidad_id: mecId },
      { ...comun, codigo: 'OT-HS-3', tipo: 'CONTRATISTA', titulo: 'Termografía', especialidad_id: null, creada_por: sup.id },
    ]).execute();

    const r = await sup.c.get(`/api/mantenimiento/supervisor/trabajos?desde=${d}&hasta=${d}`);
    expect(r.statusCode).toBe(200);
    type T = { codigo: string; maquina_id: string; ejecutada_por: string | null };
    // La base de pruebas es compartida: se mira solo la máquina de esta prueba.
    const deAqui = (x: { trabajos: T[] }) => x.trabajos.filter((t) => t.maquina_id === maquina.id);
    const codigos = deAqui(r.json()).map((t) => t.codigo);
    expect(codigos).toEqual(expect.arrayContaining(['OT-HS-1', 'OT-HS-3']));
    expect(codigos).not.toContain('OT-HS-2');
    const contr = deAqui((await sup.c.get(`/api/mantenimiento/supervisor/trabajos?desde=${d}&hasta=${d}&origen=contratista`)).json()).map((t) => t.codigo);
    expect(contr).toEqual(['OT-HS-3']);
    const planta = deAqui((await sup.c.get(`/api/mantenimiento/supervisor/trabajos?desde=${d}&hasta=${d}&origen=planta&estado=terminados`)).json());
    expect(planta.map((t) => t.codigo)).toEqual(['OT-HS-1']);
    expect(planta[0]?.ejecutada_por).toMatch(/^Prueba Usuario/);

    const t = await sup.c.get(`/api/mantenimiento/supervisor/tecnicos-turno?desde=${d}&hasta=${d}`);
    expect(t.statusCode).toBe(200);
    const tt = t.json();
    const ids = tt.tecnicos.map((x: { id: string }) => x.id);
    expect(ids).toContain(tec.id);
    expect(ids).not.toContain(mec.id); // el mecánico no es de su especialidad
    const suyas = tt.intervenciones.filter((i: { tecnico_id: string }) => i.tecnico_id === tec.id);
    expect(suyas.map((i: { solicitud_id: string }) => i.solicitud_id)).toEqual([sol]);
    expect(suyas[0].turno).toBe('C');
    expect(tt.resumen.find((x: { tecnico_id: string }) => x.tecnico_id === tec.id)).toMatchObject({ tecnico_id: tec.id, intervenciones: 1, como_responsable: 1 });

    // Un técnico no ve el historial del supervisor.
    expect((await tec.c.get('/api/mantenimiento/supervisor/trabajos')).statusCode).toBe(403);
    expect((await tec.c.get('/api/mantenimiento/supervisor/tecnicos-turno')).statusCode).toBe(403);
  });
});
