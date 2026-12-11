import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaCambioCalendario } from '@sigi/shared';
import { exigirPermiso, exigirSesionActiva } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';

/** Calendario de turnos rotativos (A, B, C, D) y técnicos de turno. */
export const rutasTurnos: FastifyPluginAsync = async (app) => {
  const { db } = app;

  app.get('/turnos/calendario', { preHandler: exigirSesionActiva() }, async (req) => {
    const f = z.object({
      planta_id: z.string().uuid().optional(),
      desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }).parse(req.query);
    const dias = (new Date(f.hasta).getTime() - new Date(f.desde).getTime()) / 86400000;
    if (dias < 0 || dias > 62) throw new ErrorSigi(400, 'VALIDACION', 'El rango debe ser de 0 a 62 días');
    const planta = f.planta_id
      ? await db.selectFrom('planta').select(['id', 'nombre']).where('id', '=', f.planta_id).executeTakeFirst()
      : await db.selectFrom('planta').select(['id', 'nombre']).where('activo', '=', true).orderBy('nombre').executeTakeFirst();
    if (!planta) throw noEncontrado('Planta');
    const [horarios, turnos, celdas, tecnicos, rotacion, actual] = await Promise.all([
      db.selectFrom('horario_turno').select(['id', 'codigo', 'nombre', 'inicio_min', 'fin_min', 'orden']).where('planta_id', '=', planta.id).where('activo', '=', true).orderBy('orden').execute(),
      db.selectFrom('turno').select(['id', 'codigo', 'nombre', 'rotativo']).where('planta_id', '=', planta.id).where('activo', '=', true).orderBy('codigo').execute(),
      // Incluye los cambios "nadie trabaja" (turno nulo) para que el calendario los muestre.
      sql<{ fecha: string; horario_id: string; turno_id: string | null; cambio: boolean }>`
        SELECT to_char(fecha, 'YYYY-MM-DD') AS fecha, horario_id, turno_id, cambio FROM sigi_calendario(${planta.id}::uuid, ${f.desde}::date, ${f.hasta}::date)
        UNION ALL
        SELECT to_char(fecha, 'YYYY-MM-DD'), horario_id, NULL, true FROM calendario_cambio
         WHERE planta_id = ${planta.id} AND turno_id IS NULL AND fecha BETWEEN ${f.desde}::date AND ${f.hasta}::date
         ORDER BY 1`.execute(db).then((r) => r.rows),
      db.selectFrom('responsabilidad as r').innerJoin('usuario as u', 'u.id', 'r.usuario_id').innerJoin('turno as t', 't.id', 'r.turno_id')
        .select(['r.id', 'r.tipo', 'r.turno_id', 't.codigo as turno', 'u.id as usuario_id', 'u.nombres', 'u.apellidos', 'u.telefono'])
        .where('r.planta_id', '=', planta.id).where('r.activo', '=', true).where('u.activo', '=', true)
        .where('r.tipo', 'in', ['TECNICO_ELECTRICO', 'TECNICO_MECANICO', 'SUPERVISOR_TURNO']).orderBy('t.codigo').orderBy('r.tipo').execute(),
      db.selectFrom('rotacion_turno').select(['id', 'nombre', 'fecha_ancla', 'largo_dias']).where('planta_id', '=', planta.id).where('activo', '=', true).executeTakeFirst(),
      sql<{ turno_id: string; horario_id: string | null; fecha: string }>`SELECT turno_id, horario_id, to_char(fecha, 'YYYY-MM-DD') AS fecha FROM sigi_turno_actual(${planta.id}::uuid)`.execute(db).then((r) => r.rows[0] ?? null),
    ]);
    return { planta, horarios, turnos, celdas, tecnicos, rotacion: rotacion ?? null, actual, hora_servidor: new Date().toISOString() };
  });

  /** Cambio puntual (feriado, cambio de turno acordado): reemplaza lo que dice la rotación para ese día y horario. */
  app.put('/admin/calendario/cambios', { preHandler: exigirPermiso('admin.turnos.gestionar') }, async (req) => {
    const u = req.usuario!;
    const d = esquemaCambioCalendario.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const h = await trx.selectFrom('horario_turno').select(['planta_id', 'nombre']).where('id', '=', d.horario_id).executeTakeFirst();
      if (!h) throw new ErrorSigi(400, 'VALIDACION', 'Horario inválido');
      if (d.turno_id) {
        const t = await trx.selectFrom('turno').select('planta_id').where('id', '=', d.turno_id).where('activo', '=', true).executeTakeFirst();
        if (!t || t.planta_id !== h.planta_id) throw new ErrorSigi(400, 'VALIDACION', 'Turno inválido');
      }
      const r = await trx.insertInto('calendario_cambio').values({ planta_id: h.planta_id, fecha: d.fecha, horario_id: d.horario_id, turno_id: d.turno_id, motivo: d.motivo, creado_por: u.id })
        .onConflict((oc) => oc.columns(['planta_id', 'fecha', 'horario_id']).doUpdateSet({ turno_id: d.turno_id, motivo: d.motivo, creado_por: u.id }))
        .returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'CALENDARIO_CAMBIO', usuarioId: u.id, entidad: 'calendario_cambio', entidadId: r.id, observaciones: d.motivo,
        datos: { fecha: d.fecha, horario: h.nombre, turno_id: d.turno_id }, ip: req.ip });
      return r;
    });
  });

  /** Quita un cambio puntual: vuelve a regir la rotación. */
  app.delete('/admin/calendario/cambios/:id', { preHandler: exigirPermiso('admin.turnos.gestionar') }, async (req) => {
    const u = req.usuario!;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await trx.deleteFrom('calendario_cambio').where('id', '=', id).returningAll().executeTakeFirst();
      if (!r) throw noEncontrado('Cambio');
      await registrarEvento(trx, { tipo: 'CALENDARIO_CAMBIO_ANULADO', usuarioId: u.id, entidad: 'calendario_cambio', entidadId: id, datos: { fecha: r.fecha, motivo: r.motivo }, ip: req.ip });
      return { ok: true };
    });
  });

  app.get('/admin/calendario/cambios', { preHandler: exigirPermiso('admin.turnos.gestionar') }, async () =>
    db.selectFrom('calendario_cambio as c').innerJoin('horario_turno as h', 'h.id', 'c.horario_id').leftJoin('turno as t', 't.id', 'c.turno_id')
      .innerJoin('usuario as u', 'u.id', 'c.creado_por')
      .select(['c.id', 'c.fecha', 'c.motivo', 'c.creado_en', 'h.nombre as horario', 't.codigo as turno', sql<string>`u.nombres || ' ' || u.apellidos`.as('creado_por')])
      .orderBy('c.fecha', 'desc').limit(200).execute());
};
