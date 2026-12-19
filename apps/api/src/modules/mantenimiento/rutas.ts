import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';
import { noEncontrado } from '../../core/errores';
import { consultaMaquinas } from '../activos/consultas';
import type { Db } from '../../core/db';
import { VIGENTE } from '../notificaciones/servicio';
import { rutasAtencion } from './atencion';
import { rutasLoto } from './loto';
import { rutasCandados } from './candados';
import { rutasVerificadorLoto } from './verificador-loto';
import { rutasHistorialSupervisor } from './historial-supervisor';

const ordenPrioridad = sql<number>`CASE s.prioridad WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 WHEN 'MEDIA' THEN 3 ELSE 4 END`;

/**
 * Solicitudes de mantenimiento: consulta, panel del técnico y catálogo de repuestos. Las acciones están en atencion.ts y loto.ts.
 */
export const rutasMantenimiento: FastifyPluginAsync = async (app) => {
  const { db } = app;
  await app.register(rutasAtencion);
  await app.register(rutasLoto);
  await app.register(rutasCandados);
  await app.register(rutasVerificadorLoto);
  await app.register(rutasHistorialSupervisor);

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
    const [intervenciones, acciones, loto, repuestos, tiempos, fotos] = await Promise.all([
      db.selectFrom('intervencion as i').innerJoin('usuario as t', 't.id', 'i.tecnico_id').leftJoin('especialidad as es', 'es.id', 't.especialidad_id')
        .select(['i.id', 'i.tecnico_id', 'i.rol', 'i.aceptada_en', 'i.llegada_en', 'i.finalizada_en', 'i.diagnostico', 'i.causa', 'i.trabajo_realizado',
          'i.observaciones', 'i.estado_final', 'i.reemplazada_en', 'i.motivo_reemplazo', 'i.asignada_por', 't.nombres', 't.apellidos', 'es.nombre as especialidad'])
        .where('i.solicitud_id', '=', id).orderBy('i.aceptada_en').execute(),
      db.selectFrom('solicitud_accion as a').innerJoin('usuario as us', 'us.id', 'a.usuario_id').leftJoin('especialidad as es', 'es.id', 'a.especialidad_id')
        .select(['a.id', 'a.tipo', 'a.motivo', 'a.ocurrido_en', 'a.usuario_id', 'us.nombres', 'us.apellidos', 'es.nombre as especialidad'])
        .where('a.solicitud_id', '=', id).orderBy('a.ocurrido_en').execute(),
      db.selectFrom('permiso_loto as p').leftJoin('usuario as t', 't.id', 'p.iniciado_por').leftJoin('usuario as f', 'f.id', 'p.firmado_por')
        .leftJoin('usuario as c', 'c.id', 'p.en_camino_por')
        .select(['p.id', 'p.codigo', 'p.iniciado_en', 'p.terminado_en', 'p.candados', 'p.llaves_en_caja', 'p.en_camino_en', 'p.firmado_en', 'p.rechazado_en',
          'p.motivo_rechazo', 'p.retiro_declarado_en', 'p.observaciones_tecnico', 'p.observaciones_prevencion', 'p.modo', 'p.motivo_autoverificacion',
          'p.revisado_en', 'p.revision_resultado', 'p.revision_observaciones', 'p.prevencionistas_avisados',
          sql<boolean>`p.firmado_en IS NULL AND p.en_camino_en IS NULL AND (SELECT autoverificacion_activa FROM configuracion_loto)
            AND (p.prevencionistas_avisados = 0 OR NOT coalesce(sigi_prevencion_en_horario(p.maquina_id), false))`.as('autoverificacion_disponible'),
          sql<string>`t.nombres || ' ' || t.apellidos`.as('tecnico'), sql<string | null>`f.nombres || ' ' || f.apellidos`.as('firmado_por'),
          sql<string | null>`c.nombres || ' ' || c.apellidos`.as('en_camino_por')])
        .where('p.solicitud_id', '=', id).orderBy('p.iniciado_en').execute(),
      db.selectFrom('repuesto_usado as r').innerJoin('intervencion as i', 'i.id', 'r.intervencion_id').innerJoin('usuario as t', 't.id', 'i.tecnico_id')
        .select(['r.id', 'r.descripcion', 'r.cantidad', 'r.unidad', 'r.registrado_en', 't.nombres', 't.apellidos'])
        .where('i.solicitud_id', '=', id).orderBy('r.registrado_en').execute(),
      tiemposSolicitud(db, id),
      db.selectFrom('intervencion_archivo as ia').innerJoin('intervencion as i', 'i.id', 'ia.intervencion_id').select(['ia.archivo_id', 'i.tecnico_id'])
        .where('i.solicitud_id', '=', id).execute(),
    ]);
    const tramos = await db.selectFrom('solicitud_tramo as t').innerJoin('estado_solicitud as e', 'e.codigo', 't.estado').leftJoin('usuario as us', 'us.id', 't.usuario_id')
      .select(['t.id', 't.estado', 'e.nombre', 'e.fase', 't.inicio', 't.fin', 't.motivo', 'us.nombres', 'us.apellidos',
        sql<number>`round(extract(epoch FROM coalesce(t.fin, now()) - t.inicio))::integer`.as('segundos')])
      .where('t.solicitud_id', '=', id).orderBy('t.inicio').orderBy('t.id').execute();
    const u2 = req.usuario!;
    const mia = intervenciones.find((i) => i.tecnico_id === u2.id && !i.reemplazada_en) ?? null;
    const responsable = intervenciones.find((i) => i.rol === 'PRINCIPAL' && !i.reemplazada_en) ?? null;
    return { ...s, maquina, eventos, intervenciones, acciones, loto, repuestos, tiempos, tramos, fotos, mi_intervencion: mia,
      responsable_sin_llegar: !!responsable && !responsable.llegada_en && responsable.tecnico_id !== u2.id,
      rechazada_por_mi: acciones.some((a) => a.tipo === 'RECHAZO' && a.usuario_id === u2.id), hora_servidor: new Date().toISOString() };
  });

  /** Panel principal del técnico (6.1): pendientes de su especialidad, asignadas, en curso e historial. */
  app.get('/mantenimiento/panel', { preHandler: exigirPermiso('solicitud.atender') }, async (req) => {
    const u = req.usuario!;
    const visibles = consultaMaquinas(db, u, true).clearSelect().select('m.id');
    const base = db.selectFrom('solicitud_mantenimiento as s')
      .innerJoin('maquina as m', 'm.id', 's.maquina_id').innerJoin('area as ar', 'ar.id', 'm.area_id')
      .innerJoin('falla as f', 'f.id', 's.falla_id').innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id')
      .innerJoin('estado_solicitud as e', 'e.codigo', 's.estado')
      .select(['s.id', 's.codigo', 's.prioridad', 's.estado', 'e.nombre as estado_nombre', 's.descripcion', 's.creada_en', 's.maquina_id',
        'm.nombre as maquina', 'm.ubicacion', 'ar.nombre as area', 't.nombre as tipo', 'f.estado_maquina',
        sql<number>`round(extract(epoch FROM now() - s.creada_en))::integer`.as('segundos_desde_reporte'),
        sql<boolean>`EXISTS (SELECT 1 FROM notificacion_destinatario nd JOIN notificacion n ON n.id = nd.notificacion_id
                       WHERE n.solicitud_id = s.id AND nd.usuario_id = ${u.id} AND ${VIGENTE})`.as('alerta_pendiente'),
        sql<boolean>`EXISTS (SELECT 1 FROM solicitud_accion a WHERE a.solicitud_id = s.id AND a.tipo = 'APOYO')`.as('pide_apoyo')])
      .where('s.maquina_id', 'in', visibles).where('s.cerrada_en', 'is', null);
    const yo = await db.selectFrom('usuario').select('especialidad_id').where('id', '=', u.id).executeTakeFirstOrThrow();
    const [pendientes, mias, apoyo, historial, loto] = await Promise.all([
      base.where('s.estado', 'in', ['FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA'])
        .where((eb) => eb.or([
          eb.not(eb.exists(eb.selectFrom('solicitud_especialidad as se').select('se.solicitud_id').whereRef('se.solicitud_id', '=', 's.id'))),
          eb.exists(eb.selectFrom('solicitud_especialidad as se').select('se.solicitud_id').whereRef('se.solicitud_id', '=', 's.id').where('se.especialidad_id', '=', yo.especialidad_id)),
        ]))
        .where((eb) => eb.not(eb.exists(eb.selectFrom('solicitud_accion as a').select('a.id').whereRef('a.solicitud_id', '=', 's.id').where('a.usuario_id', '=', u.id).where('a.tipo', '=', 'RECHAZO'))))
        .orderBy(ordenPrioridad).orderBy('s.creada_en').execute(),
      base.innerJoin('intervencion as i', (j) => j.onRef('i.solicitud_id', '=', 's.id').on('i.tecnico_id', '=', u.id).on('i.reemplazada_en', 'is', null))
        .select(['i.rol', 'i.llegada_en', 'i.finalizada_en']).orderBy(ordenPrioridad).orderBy('s.creada_en').execute(),
      base.where('s.estado', 'not in', ['FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA'])
        .where((eb) => eb.exists(eb.selectFrom('solicitud_accion as a').select('a.id').whereRef('a.solicitud_id', '=', 's.id').where('a.tipo', '=', 'APOYO')))
        .where((eb) => eb.not(eb.exists(eb.selectFrom('intervencion as i').select('i.id').whereRef('i.solicitud_id', '=', 's.id').where('i.tecnico_id', '=', u.id))))
        .orderBy(ordenPrioridad).execute(),
      db.selectFrom('intervencion as i').innerJoin('solicitud_mantenimiento as s', 's.id', 'i.solicitud_id').innerJoin('maquina as m', 'm.id', 's.maquina_id')
        .select(['s.id', 's.codigo', 'm.nombre as maquina', 'i.rol', 'i.finalizada_en', 'i.estado_final', 'i.trabajo_realizado', 's.cerrada_en'])
        .where('i.tecnico_id', '=', u.id).where('i.finalizada_en', 'is not', null).orderBy('i.finalizada_en', 'desc').limit(20).execute(),
      db.selectFrom('permiso_loto as p').innerJoin('intervencion as i', (j) => j.onRef('i.solicitud_id', '=', 'p.solicitud_id').on('i.tecnico_id', '=', u.id).on('i.reemplazada_en', 'is', null))
        .innerJoin('maquina as m', 'm.id', 'p.maquina_id')
        .select(['p.id', 'p.codigo', 'p.solicitud_id', 'm.nombre as maquina', 'p.iniciado_en', 'p.terminado_en', 'p.firmado_en', 'p.rechazado_en', 'p.motivo_rechazo'])
        .where('p.retiro_declarado_en', 'is', null).execute(),
    ]);
    // Tareas programadas (etapa 4): órdenes abiertas asignadas a mí, o sin responsable de mi especialidad, hasta 7 días adelante.
    const programadas = await db.selectFrom('orden_trabajo as o').innerJoin('maquina as m', 'm.id', 'o.maquina_id')
      .select(['o.id', 'o.codigo', 'o.titulo', 'o.estado', 'o.fecha_programada', 'o.requiere_loto', 'o.responsable_id', 'm.nombre as maquina',
        sql<number>`(o.fecha_programada - sigi_hoy_maquina(o.maquina_id))`.as('dias')])
      .where('o.maquina_id', 'in', visibles).where('o.estado', 'in', ['PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION'])
      .where(sql<boolean>`o.fecha_programada <= sigi_hoy_maquina(o.maquina_id) + 7`)
      .where((eb) => eb.or([eb('o.responsable_id', '=', u.id), eb('o.iniciada_por', '=', u.id),
        eb.exists(eb.selectFrom('orden_ejecutor as oe').select('oe.orden_id').whereRef('oe.orden_id', '=', 'o.id').where('oe.usuario_id', '=', u.id)),
        eb.and([eb('o.responsable_id', 'is', null), eb.not(eb.exists(eb.selectFrom('orden_ejecutor as oe2').select('oe2.orden_id').whereRef('oe2.orden_id', '=', 'o.id'))),
          eb.or([eb('o.especialidad_id', 'is', null), eb('o.especialidad_id', '=', yo.especialidad_id)])])]))
      .orderBy('o.fecha_programada').limit(50).execute();
    return { hora_servidor: new Date().toISOString(), pendientes, mias, apoyo, historial, loto, programadas };
  });

  /** Catálogo de repuestos para registrar consumos. */
  app.get('/repuestos', { preHandler: exigirPermiso('solicitud.atender', 'orden.ejecutar', 'repuestos.gestionar') }, async () =>
    db.selectFrom('repuesto').select(['id', 'codigo', 'nombre', 'unidad']).where('activo', '=', true).orderBy('nombre').execute());
};

/** Tiempos separados de una solicitud (16.2) a partir de sus tramos, más la detención total de la máquina. */
export async function tiemposSolicitud(db: Db, id: string) {
  const r = await sql<{ fase: string; segundos: number }>`
    SELECT e.fase, round(sum(extract(epoch FROM coalesce(t.fin, now()) - t.inicio)))::integer AS segundos
      FROM solicitud_tramo t JOIN estado_solicitud e ON e.codigo = t.estado
     WHERE t.solicitud_id = ${id} AND e.fase IS NOT NULL GROUP BY e.fase`.execute(db);
  const fases: Record<string, number> = { NOTIFICACION: 0, RECONOCIMIENTO: 0, ASIGNACION: 0, LLEGADA: 0, DIAGNOSTICO: 0, REPARACION: 0, ESPERA: 0, PUESTA_EN_MARCHA: 0 };
  for (const f of r.rows) fases[f.fase] = f.segundos;
  const det = await sql<{ segundos: number | null }>`
    SELECT round(extract(epoch FROM coalesce(d.fin, now()) - d.inicio))::integer AS segundos
      FROM solicitud_mantenimiento s JOIN falla f ON f.id = s.falla_id JOIN detencion d ON d.id = f.detencion_id WHERE s.id = ${id}`.execute(db);
  const total = await sql<{ segundos: number }>`
    SELECT round(extract(epoch FROM coalesce(cerrada_en, now()) - creada_en))::integer AS segundos FROM solicitud_mantenimiento WHERE id = ${id}`.execute(db);
  return { ...fases, total_solicitud: total.rows[0]?.segundos ?? 0, detencion_total: det.rows[0]?.segundos ?? null };
}
