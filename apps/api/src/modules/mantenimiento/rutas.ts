import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';
import { noEncontrado } from '../../core/errores';
import { consultaMaquinas } from '../activos/consultas';

const ordenPrioridad = sql<number>`CASE s.prioridad WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 WHEN 'MEDIA' THEN 3 ELSE 4 END`;

/**
 * Solicitudes de mantenimiento (etapa 2: creación y consulta).
 * La atención por el técnico (aceptar, llegar, diagnosticar, reparar) y las notificaciones llegan en la etapa 3.
 */
export const rutasMantenimiento: FastifyPluginAsync = async (app) => {
  const { db } = app;

  app.get('/solicitudes', { preHandler: exigirPermiso('solicitud.ver') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({
      estado: z.enum(['abiertas', 'cerradas', 'todas']).default('abiertas'),
      maquina_id: z.string().uuid().optional(),
      limite: z.coerce.number().int().min(1).max(500).default(200),
    }).parse(req.query);
    const visibles = consultaMaquinas(db, u, true).clearSelect().select('m.id');
    let q = db.selectFrom('solicitud_mantenimiento as s')
      .innerJoin('maquina as m', 'm.id', 's.maquina_id')
      .innerJoin('area as ar', 'ar.id', 'm.area_id')
      .innerJoin('falla as f', 'f.id', 's.falla_id')
      .innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id')
      .innerJoin('estado_solicitud as e', 'e.codigo', 's.estado')
      .innerJoin('usuario as c', 'c.id', 's.creada_por')
      .select(['s.id', 's.codigo', 's.prioridad', 's.estado', 'e.nombre as estado_nombre', 's.descripcion', 's.creada_en', 's.cerrada_en',
        'm.id as maquina_id', 'm.nombre as maquina', 'm.codigo as maquina_codigo', 'ar.nombre as area', 'm.ubicacion',
        't.nombre as tipo', 'f.codigo as falla_codigo', 'f.estado_maquina', 'c.nombres as creada_por_nombres', 'c.apellidos as creada_por_apellidos',
        sql<string[]>`coalesce((SELECT array_agg(es.nombre ORDER BY es.nombre) FROM solicitud_especialidad se JOIN especialidad es ON es.id = se.especialidad_id WHERE se.solicitud_id = s.id), '{}')`.as('especialidades'),
        sql<number>`round(extract(epoch FROM coalesce(s.cerrada_en, now()) - s.creada_en))::integer`.as('segundos_desde_reporte')])
      .where('s.maquina_id', 'in', visibles);
    if (f.estado === 'abiertas') q = q.where('s.cerrada_en', 'is', null);
    if (f.estado === 'cerradas') q = q.where('s.cerrada_en', 'is not', null);
    if (f.maquina_id) q = q.where('s.maquina_id', '=', f.maquina_id);
    // Orden de la sección 6.1: prioridad y antigüedad.
    return q.orderBy(ordenPrioridad).orderBy('s.creada_en').limit(f.limite).execute();
  });

  app.get('/solicitudes/:id', { preHandler: exigirPermiso('solicitud.ver') }, async (req) => {
    const u = req.usuario!;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const s = await db.selectFrom('solicitud_mantenimiento as s')
      .innerJoin('estado_solicitud as e', 'e.codigo', 's.estado')
      .innerJoin('falla as f', 'f.id', 's.falla_id')
      .innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id')
      .innerJoin('usuario as r', 'r.id', 'f.reportado_por')
      .leftJoin('detencion as d', 'd.id', 'f.detencion_id')
      .select(['s.id', 's.codigo', 's.prioridad', 's.estado', 'e.nombre as estado_nombre', 's.descripcion', 's.creada_en', 's.cerrada_en', 's.maquina_id',
        'f.codigo as falla_codigo', 'f.estado_maquina', 'f.observaciones', 'f.foto_id', 't.nombre as tipo', 't.categoria',
        'r.nombres as reportado_nombres', 'r.apellidos as reportado_apellidos', 'd.codigo as detencion_codigo', 'd.inicio as detencion_inicio', 'd.fin as detencion_fin',
        sql<number>`round(extract(epoch FROM coalesce(s.cerrada_en, now()) - s.creada_en))::integer`.as('segundos_desde_reporte')])
      .where('s.id', '=', id).executeTakeFirst();
    if (!s) throw noEncontrado('Solicitud');
    const maquina = await consultaMaquinas(db, u, true).where('m.id', '=', s.maquina_id).executeTakeFirst();
    if (!maquina) throw noEncontrado('Solicitud');
    const eventos = await db.selectFrom('evento as ev').leftJoin('usuario as us', 'us.id', 'ev.usuario_id')
      .select(['ev.id', 'ev.ocurrido_en', 'ev.tipo', 'ev.estado_anterior', 'ev.estado_nuevo', 'ev.observaciones', 'us.nombres', 'us.apellidos'])
      .where('ev.solicitud_id', '=', id).orderBy('ev.ocurrido_en').execute();
    return { ...s, maquina, eventos };
  });
};
