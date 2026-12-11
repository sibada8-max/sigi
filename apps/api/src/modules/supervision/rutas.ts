import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaAsignar, esquemaPrioridad } from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { columnasEstadoMaquina, consultaMaquinas, turnosActuales } from '../activos/consultas';
import { cambiarEstado, crearNotificacion, datosSolicitud, participantes, publicarAviso } from '../notificaciones/servicio';
import { solicitudParaAccion } from '../mantenimiento/atencion';

const idParam = z.object({ id: z.string().uuid() });
const ANTES_DE_ASIGNAR = ['FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA'];
const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;
const ordenPrioridad = sql`CASE s.prioridad WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 WHEN 'MEDIA' THEN 3 ELSE 4 END`;

/**
 * Técnicos que pueden atender en las plantas indicadas, con su turno, si están en turno ahora y su trabajo abierto.
 * "Disponible" = en turno (o sin restricción de turno) y sin una intervención abierta.
 */
export async function tecnicosPlanta(db: Db | Trx, plantas: string[], maquinaId?: string, permiso: 'solicitud.atender' | 'orden.ejecutar' = 'solicitud.atender') {
  if (!plantas.length) return [];
  const r = await sql<{
    id: string; nombres: string; apellidos: string; especialidad_id: string | null; especialidad: string | null; turnos: string | null; en_turno: boolean;
    alcance_maquina: boolean | null; trabajo: { solicitud_id: string; codigo: string; maquina: string; rol: string; llegada_en: string | null; estado: string }[] | null;
  }>`
    SELECT u.id, u.nombres, u.apellidos, u.especialidad_id, es.nombre AS especialidad,
           string_agg(DISTINCT t.nombre, ', ') AS turnos,
           bool_or(ua.turno_id IS NULL OR ua.turno_id = sigi_turno_vigente(ua.planta_id)) AS en_turno,
           ${maquinaId ? sql`bool_or(EXISTS (SELECT 1 FROM maquina m JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id
                 WHERE m.id = ${maquinaId}::uuid AND nv.planta_id = ua.planta_id AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id)))` : sql`NULL::boolean`} AS alcance_maquina,
           (SELECT json_agg(json_build_object('solicitud_id', s.id, 'codigo', s.codigo, 'maquina', m.nombre, 'rol', i.rol, 'llegada_en', i.llegada_en, 'estado', e.nombre) ORDER BY i.aceptada_en)
              FROM intervencion i JOIN solicitud_mantenimiento s ON s.id = i.solicitud_id JOIN maquina m ON m.id = s.maquina_id JOIN estado_solicitud e ON e.codigo = s.estado
             WHERE i.tecnico_id = u.id AND i.finalizada_en IS NULL AND i.reemplazada_en IS NULL AND s.cerrada_en IS NULL) AS trabajo
      FROM usuario u
      JOIN usuario_alcance ua ON ua.usuario_id = u.id
      LEFT JOIN turno t ON t.id = ua.turno_id
      LEFT JOIN especialidad es ON es.id = u.especialidad_id
     WHERE u.activo AND u.especialidad_id IS NOT NULL AND sigi_tiene_permiso(u.id, ${permiso}) AND ua.planta_id = ANY(${plantas}::uuid[])
     GROUP BY u.id, es.nombre
     ORDER BY es.nombre, u.apellidos, u.nombres`.execute(db);
  return r.rows.map((x) => ({ ...x, trabajo: x.trabajo ?? [], disponible: x.en_turno && !(x.trabajo ?? []).length }));
}

/**
 * Supervisión de turno y de especialidad (secciones 7 y 8): panel general, asignación de técnicos y prioridades.
 */
export const rutasSupervision: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const asignar = exigirPermiso('solicitud.asignar');

  /** Panel general (7): estado de máquinas, fallas activas, detenciones, esperas, técnicos, solicitudes e intervenciones. */
  app.get('/supervision/panel', { preHandler: exigirPermiso('supervision.panel') }, async (req) => {
    const u = req.usuario!;
    const visibles = consultaMaquinas(db, u).clearSelect().select('m.id');
    const maquinas = await consultaMaquinas(db, u).select(columnasEstadoMaquina()).select([
      sql<number>`round(sigi_segundos_detenido(m.id, (date_trunc('day', now() AT TIME ZONE pl.zona_horaria) AT TIME ZONE pl.zona_horaria), now()))::integer`.as('segundos_detenida_hoy'),
      sql<{ volumen: string; unidad: string; operador: string; desde: string } | null>`(SELECT json_build_object('volumen', r.volumen_producido, 'unidad', r.unidad, 'desde', r.hora_inicio,
          'operador', o.nombres || ' ' || o.apellidos) FROM registro_produccion r JOIN usuario o ON o.id = r.operador_id
         WHERE r.maquina_id = m.id AND r.hora_fin IS NULL ORDER BY r.hora_inicio DESC LIMIT 1)`.as('produccion_abierta'),
    ]).orderBy('pl.nombre').orderBy('nv.nombre').orderBy('ar.nombre').orderBy('m.nombre').execute();
    const plantas = [...new Set(maquinas.map((m) => m.planta_id))];

    const solicitudes = await db.selectFrom('solicitud_mantenimiento as s')
      .innerJoin('maquina as m', 'm.id', 's.maquina_id').innerJoin('area as ar', 'ar.id', 'm.area_id').innerJoin('nave as nv', 'nv.id', 'ar.nave_id')
      .innerJoin('falla as f', 'f.id', 's.falla_id').innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id')
      .innerJoin('estado_solicitud as e', 'e.codigo', 's.estado')
      .leftJoin('intervencion as i', (j) => j.onRef('i.solicitud_id', '=', 's.id').on('i.rol', '=', 'PRINCIPAL').on('i.reemplazada_en', 'is', null))
      .leftJoin('usuario as tec', 'tec.id', 'i.tecnico_id').leftJoin('usuario as asg', 'asg.id', 'i.asignada_por')
      .select(['s.id', 's.codigo', 's.prioridad', 's.estado', 'e.nombre as estado_nombre', 's.descripcion', 's.creada_en', 's.maquina_id',
        'm.nombre as maquina', 'ar.nombre as area', 'nv.nombre as nave', 't.nombre as tipo', 'f.estado_maquina', 'i.llegada_en', 'i.aceptada_en',
        sql<string | null>`tec.nombres || ' ' || tec.apellidos`.as('responsable'), sql<string | null>`asg.nombres || ' ' || asg.apellidos`.as('asignada_por'),
        sql<string[]>`coalesce((SELECT array_agg(es.nombre ORDER BY es.nombre) FROM solicitud_especialidad se JOIN especialidad es ON es.id = se.especialidad_id WHERE se.solicitud_id = s.id), '{}')`.as('especialidades'),
        sql<number>`round(extract(epoch FROM now() - s.creada_en))::integer`.as('segundos_desde_reporte'),
        // Espera de técnico: desde el reporte hasta la llegada del responsable (o hasta ahora si aún no llega).
        sql<number>`round(extract(epoch FROM coalesce(i.llegada_en, now()) - s.creada_en))::integer`.as('segundos_espera_tecnico'),
        sql<string | null>`(SELECT CASE WHEN p.firmado_en IS NOT NULL THEN 'FIRMADO' WHEN p.terminado_en IS NOT NULL THEN 'POR_FIRMAR' ELSE 'EN_CURSO' END
                             FROM permiso_loto p WHERE p.solicitud_id = s.id AND p.retiro_declarado_en IS NULL LIMIT 1)`.as('loto')])
      .where('s.maquina_id', 'in', visibles).where('s.cerrada_en', 'is', null)
      .orderBy(ordenPrioridad).orderBy('s.creada_en').execute();

    const detenciones = await db.selectFrom('detencion as d').innerJoin('maquina as m', 'm.id', 'd.maquina_id')
      .leftJoin('falla as f', 'f.detencion_id', 'd.id').leftJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id')
      .select(['d.id', 'd.codigo', 'd.categoria', 'd.inicio', 'm.id as maquina_id', 'm.nombre as maquina', 't.nombre as tipo', 'f.descripcion',
        sql<number>`round(extract(epoch FROM now() - d.inicio))::integer`.as('segundos')])
      .where('d.fin', 'is', null).where('d.maquina_id', 'in', visibles).orderBy('d.inicio').execute();

    const tecnicos = await tecnicosPlanta(db, plantas);
    const turnos = (await turnosActuales(db)).filter((t) => plantas.includes(t.planta_id));
    return {
      hora_servidor: new Date().toISOString(), turnos, maquinas, tecnicos, detenciones,
      pendientes: solicitudes.filter((s) => ANTES_DE_ASIGNAR.includes(s.estado)),
      asignadas: solicitudes.filter((s) => !ANTES_DE_ASIGNAR.includes(s.estado) && !s.llegada_en),
      en_intervencion: solicitudes.filter((s) => !!s.llegada_en),
      resumen: {
        maquinas: maquinas.length,
        detenidas: maquinas.filter((m) => m.detencion_categoria).length,
        fallas_activas: solicitudes.length,
        sin_asignar: solicitudes.filter((s) => ANTES_DE_ASIGNAR.includes(s.estado)).length,
        tecnicos_disponibles: tecnicos.filter((t) => t.disponible).length,
        tecnicos_en_turno: tecnicos.filter((t) => t.en_turno).length,
      },
    };
  });

  /**
   * Indicadores de supervisión (secciones 8 y 17, parte de supervisión): trabajos pendientes, asignados y terminados,
   * tiempos medios de respuesta y reparación por técnico, fallas por máquina y especialidad y cumplimiento del preventivo.
   * Filtros: fechas, nave, especialidad y técnico. MTTR, MTBF y disponibilidad completos llegan con el dashboard de la etapa 7.
   */
  app.get('/supervision/indicadores', { preHandler: exigirPermiso('supervision.panel', 'indicadores.ver') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({
      desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      nave_id: z.string().uuid().optional(), especialidad_id: z.string().uuid().optional(), tecnico_id: z.string().uuid().optional(),
    }).parse(req.query);
    const hasta = f.hasta ?? new Date().toISOString().slice(0, 10);
    const desde = f.desde ?? new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const ids = (await consultaMaquinas(db, u, true).clearSelect().select('m.id').$if(!!f.nave_id, (q) => q.where('nv.id', '=', f.nave_id!)).execute()).map((x) => x.id);
    if (!ids.length) return { desde, hasta, solicitudes: null, por_tecnico: [], por_maquina: [], por_especialidad: [], preventivo: null, preventivo_por_tecnico: [] };
    const esp = f.especialidad_id ?? null; const tec = f.tecnico_id ?? null;
    // Rango en hora local de la planta (zona de la primera máquina visible: SIGI opera una zona horaria por instalación).
    const zona = (await sql<{ z: string }>`SELECT sigi_zona_maquina(${ids[0]}::uuid) AS z`.execute(db)).rows[0]!.z;
    const ini = sql`(${desde}::date::timestamp AT TIME ZONE ${zona})`; const fin = sql`((${hasta}::date + 1)::timestamp AT TIME ZONE ${zona})`;
    const filtroSol = sql`s.maquina_id = ANY(${ids}::uuid[])
      AND (${esp}::uuid IS NULL OR EXISTS (SELECT 1 FROM solicitud_especialidad se WHERE se.solicitud_id = s.id AND se.especialidad_id = ${esp}::uuid))
      AND (${tec}::uuid IS NULL OR EXISTS (SELECT 1 FROM intervencion ix WHERE ix.solicitud_id = s.id AND ix.tecnico_id = ${tec}::uuid AND ix.reemplazada_en IS NULL))`;
    const rango = sql`s.creada_en >= ${ini} AND s.creada_en < ${fin}`;
    const resumen = (await sql<{ creadas: number; terminadas: number; pendientes: number; asignadas: number; en_intervencion: number; respuesta_media_seg: number | null; reparacion_media_seg: number | null }>`
      SELECT
        count(*) FILTER (WHERE ${rango})::int AS creadas,
        count(*) FILTER (WHERE s.cerrada_en >= ${ini} AND s.cerrada_en < ${fin})::int AS terminadas,
        count(*) FILTER (WHERE s.cerrada_en IS NULL AND s.estado IN ('FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA'))::int AS pendientes,
        count(*) FILTER (WHERE s.cerrada_en IS NULL AND s.estado IN ('TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'))::int AS asignadas,
        count(*) FILTER (WHERE s.cerrada_en IS NULL AND s.estado NOT IN ('FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'))::int AS en_intervencion,
        round(avg(extract(epoch FROM i.llegada_en - s.creada_en)) FILTER (WHERE ${rango} AND i.llegada_en IS NOT NULL))::int AS respuesta_media_seg,
        round(avg(rep.seg) FILTER (WHERE ${rango} AND rep.seg IS NOT NULL))::int AS reparacion_media_seg
      FROM solicitud_mantenimiento s
      LEFT JOIN intervencion i ON i.solicitud_id = s.id AND i.rol = 'PRINCIPAL' AND i.reemplazada_en IS NULL
      LEFT JOIN LATERAL (SELECT sum(extract(epoch FROM coalesce(t.fin, now()) - t.inicio)) AS seg FROM solicitud_tramo t JOIN estado_solicitud e ON e.codigo = t.estado
                          WHERE t.solicitud_id = s.id AND e.fase IN ('DIAGNOSTICO', 'REPARACION') HAVING count(*) > 0) rep ON s.cerrada_en IS NOT NULL
      WHERE ${filtroSol}`.execute(db)).rows[0]!;
    const porTecnico = (await sql<{ tecnico_id: string; tecnico: string; atendidas: number; finalizadas: number; respuesta_media_seg: number | null; reparacion_media_seg: number | null }>`
      SELECT u.id AS tecnico_id, u.nombres || ' ' || u.apellidos AS tecnico, count(*)::int AS atendidas, count(i.finalizada_en)::int AS finalizadas,
             round(avg(extract(epoch FROM i.llegada_en - s.creada_en)) FILTER (WHERE i.rol = 'PRINCIPAL'))::int AS respuesta_media_seg,
             round(avg(extract(epoch FROM i.finalizada_en - i.llegada_en)))::int AS reparacion_media_seg
        FROM intervencion i JOIN solicitud_mantenimiento s ON s.id = i.solicitud_id JOIN usuario u ON u.id = i.tecnico_id
       WHERE i.reemplazada_en IS NULL AND ${rango} AND ${filtroSol} AND (${tec}::uuid IS NULL OR i.tecnico_id = ${tec}::uuid)
       GROUP BY u.id ORDER BY atendidas DESC, tecnico`.execute(db)).rows;
    const porMaquina = (await sql<{ maquina_id: string; maquina: string; fallas: number; segundos_detenida: number }>`
      SELECT m.id AS maquina_id, m.nombre AS maquina, count(*)::int AS fallas,
             round(sigi_segundos_detenido(m.id, ${ini}, least(${fin}, now())))::int AS segundos_detenida
        FROM solicitud_mantenimiento s JOIN maquina m ON m.id = s.maquina_id WHERE ${rango} AND ${filtroSol}
       GROUP BY m.id ORDER BY fallas DESC, maquina LIMIT 20`.execute(db)).rows;
    const porEspecialidad = (await sql<{ especialidad: string; fallas: number }>`
      SELECT coalesce(es.nombre, 'Sin especialidad') AS especialidad, count(DISTINCT s.id)::int AS fallas
        FROM solicitud_mantenimiento s LEFT JOIN solicitud_especialidad se ON se.solicitud_id = s.id LEFT JOIN especialidad es ON es.id = se.especialidad_id
       WHERE ${rango} AND ${filtroSol} GROUP BY 1 ORDER BY fallas DESC`.execute(db)).rows;
    // Cumplimiento del preventivo: órdenes con fecha en el rango que ya vencieron o se cerraron.
    const filtroOt = sql`o.maquina_id = ANY(${ids}::uuid[]) AND o.fecha_programada BETWEEN ${desde}::date AND ${hasta}::date AND o.estado <> 'ANULADA'
      AND (${esp}::uuid IS NULL OR o.especialidad_id = ${esp}::uuid) AND (${tec}::uuid IS NULL OR o.responsable_id = ${tec}::uuid OR o.ejecutada_por = ${tec}::uuid)`;
    const prev = (await sql<{ programadas: number; ejecutadas: number; a_tiempo: number; incumplidas: number; atrasadas: number; pendientes: number }>`
      SELECT count(*)::int AS programadas,
             count(*) FILTER (WHERE o.estado = 'EJECUTADA')::int AS ejecutadas,
             count(*) FILTER (WHERE o.estado = 'EJECUTADA' AND (o.ejecutada_en AT TIME ZONE sigi_zona_maquina(o.maquina_id))::date <= o.fecha_programada)::int AS a_tiempo,
             count(*) FILTER (WHERE o.estado = 'INCUMPLIDA')::int AS incumplidas,
             count(*) FILTER (WHERE o.estado IN ('PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION') AND o.fecha_programada < sigi_hoy_maquina(o.maquina_id))::int AS atrasadas,
             count(*) FILTER (WHERE o.estado IN ('PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION') AND o.fecha_programada >= sigi_hoy_maquina(o.maquina_id))::int AS pendientes
        FROM orden_trabajo o WHERE ${filtroOt}`.execute(db)).rows[0]!;
    const vencidas = prev.ejecutadas + prev.incumplidas + prev.atrasadas;
    const prevTec = (await sql<{ tecnico: string; asignadas: number; ejecutadas: number; incumplidas: number }>`
      SELECT coalesce(u.nombres || ' ' || u.apellidos, 'Sin responsable') AS tecnico, count(*)::int AS asignadas,
             count(*) FILTER (WHERE o.estado = 'EJECUTADA')::int AS ejecutadas, count(*) FILTER (WHERE o.estado = 'INCUMPLIDA')::int AS incumplidas
        FROM orden_trabajo o LEFT JOIN usuario u ON u.id = o.responsable_id WHERE ${filtroOt} GROUP BY 1 ORDER BY asignadas DESC`.execute(db)).rows;
    return { desde, hasta, solicitudes: resumen, por_tecnico: porTecnico, por_maquina: porMaquina, por_especialidad: porEspecialidad,
      preventivo: { ...prev, cumplimiento_pct: vencidas ? Math.round((prev.ejecutadas / vencidas) * 1000) / 10 : null }, preventivo_por_tecnico: prevTec };
  });

  /**
   * Indicadores de un día y su peso dentro del mes (pedido de Luis): serie diaria del mes, fallas por hora del día,
   * y por máquina / especialidad lo del día frente al acumulado del mes. El mes llega hasta la hora actual si es el mes en curso.
   */
  app.get('/supervision/indicadores/dia', { preHandler: exigirPermiso('supervision.panel', 'indicadores.ver') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      nave_id: z.string().uuid().optional(), especialidad_id: z.string().uuid().optional(),
    }).parse(req.query);
    const ids = (await consultaMaquinas(db, u, true).clearSelect().select('m.id').$if(!!f.nave_id, (q) => q.where('nv.id', '=', f.nave_id!)).execute()).map((x) => x.id);
    if (!ids.length) return { fecha: f.fecha ?? null, sin_maquinas: true };
    const zona = (await sql<{ z: string }>`SELECT sigi_zona_maquina(${ids[0]}::uuid) AS z`.execute(db)).rows[0]!.z;
    const hoy = (await sql<{ d: string }>`SELECT (now() AT TIME ZONE ${zona})::date::text AS d`.execute(db)).rows[0]!.d;
    const fecha = f.fecha && f.fecha <= hoy ? f.fecha : hoy;
    const esp = f.especialidad_id ?? null;
    const filtroSol = sql`s.maquina_id = ANY(${ids}::uuid[])
      AND (${esp}::uuid IS NULL OR EXISTS (SELECT 1 FROM solicitud_especialidad se WHERE se.solicitud_id = s.id AND se.especialidad_id = ${esp}::uuid))`;
    const filtroOt = sql`o.maquina_id = ANY(${ids}::uuid[]) AND o.estado <> 'ANULADA' AND (${esp}::uuid IS NULL OR o.especialidad_id = ${esp}::uuid)`;
    const mesIni = sql`date_trunc('month', ${fecha}::date)::date`;
    // Último día del mes considerado: fin de mes, o hoy si el mes está en curso.
    const mesFin = sql`least((date_trunc('month', ${fecha}::date) + interval '1 month - 1 day')::date, ${hoy}::date)`;
    const local = (col: string) => sql`(${sql.ref(col)} AT TIME ZONE ${zona})`;
    const serie = (await sql<{ fecha: string; fallas: number; terminadas: number; segundos_detenida: number; ot_programadas: number; ot_ejecutadas: number }>`
      WITH dias AS (SELECT g::date AS dia FROM generate_series(${mesIni}, ${mesFin}, interval '1 day') g)
      SELECT d.dia::text AS fecha,
        (SELECT count(*)::int FROM solicitud_mantenimiento s WHERE ${local('s.creada_en')}::date = d.dia AND ${filtroSol}) AS fallas,
        (SELECT count(*)::int FROM solicitud_mantenimiento s WHERE ${local('s.cerrada_en')}::date = d.dia AND ${filtroSol}) AS terminadas,
        (SELECT coalesce(round(sum(sigi_segundos_detenido(m, (d.dia::timestamp AT TIME ZONE ${zona}), least(((d.dia + 1)::timestamp AT TIME ZONE ${zona}), now())))), 0)::int
           FROM unnest(${ids}::uuid[]) m) AS segundos_detenida,
        (SELECT count(*)::int FROM orden_trabajo o WHERE o.fecha_programada = d.dia AND ${filtroOt}) AS ot_programadas,
        (SELECT count(*)::int FROM orden_trabajo o WHERE o.estado = 'EJECUTADA' AND ${local('o.ejecutada_en')}::date = d.dia AND ${filtroOt}) AS ot_ejecutadas
      FROM dias d ORDER BY d.dia`.execute(db)).rows;
    const porHora = (await sql<{ hora: number; fallas: number }>`
      SELECT h AS hora, (SELECT count(*)::int FROM solicitud_mantenimiento s
                          WHERE ${local('s.creada_en')}::date = ${fecha}::date AND extract(hour FROM ${local('s.creada_en')}) = h AND ${filtroSol}) AS fallas
        FROM generate_series(0, 23) h ORDER BY h`.execute(db)).rows;
    const porMaquina = (await sql<{ maquina_id: string; maquina: string; fallas_dia: number; fallas_mes: number; segundos_dia: number; segundos_mes: number }>`
      SELECT m.id AS maquina_id, m.nombre AS maquina,
        (SELECT count(*)::int FROM solicitud_mantenimiento s WHERE s.maquina_id = m.id AND ${local('s.creada_en')}::date = ${fecha}::date AND ${filtroSol}) AS fallas_dia,
        (SELECT count(*)::int FROM solicitud_mantenimiento s WHERE s.maquina_id = m.id AND ${local('s.creada_en')}::date BETWEEN ${mesIni} AND ${mesFin} AND ${filtroSol}) AS fallas_mes,
        round(sigi_segundos_detenido(m.id, (${fecha}::date::timestamp AT TIME ZONE ${zona}), least(((${fecha}::date + 1)::timestamp AT TIME ZONE ${zona}), now())))::int AS segundos_dia,
        round(sigi_segundos_detenido(m.id, (${mesIni}::timestamp AT TIME ZONE ${zona}), least(((${mesFin} + 1)::timestamp AT TIME ZONE ${zona}), now())))::int AS segundos_mes
        FROM maquina m WHERE m.id = ANY(${ids}::uuid[])`.execute(db)).rows
      .filter((m) => m.fallas_mes > 0 || m.segundos_mes > 0)
      .sort((a, b) => b.segundos_mes - a.segundos_mes || b.fallas_mes - a.fallas_mes || a.maquina.localeCompare(b.maquina));
    const porEspecialidad = (await sql<{ especialidad: string; fallas_dia: number; fallas_mes: number }>`
      SELECT coalesce(es.nombre, 'Sin especialidad') AS especialidad,
             count(DISTINCT s.id) FILTER (WHERE ${local('s.creada_en')}::date = ${fecha}::date)::int AS fallas_dia, count(DISTINCT s.id)::int AS fallas_mes
        FROM solicitud_mantenimiento s LEFT JOIN solicitud_especialidad se ON se.solicitud_id = s.id LEFT JOIN especialidad es ON es.id = se.especialidad_id
       WHERE ${local('s.creada_en')}::date BETWEEN ${mesIni} AND ${mesFin} AND ${filtroSol} GROUP BY 1 ORDER BY fallas_mes DESC, 1`.execute(db)).rows;
    const dia = serie.find((x) => x.fecha === fecha)!;
    const suma = (k: 'fallas' | 'terminadas' | 'segundos_detenida' | 'ot_programadas' | 'ot_ejecutadas') => serie.reduce((a, x) => a + x[k], 0);
    const mes = { fallas: suma('fallas'), terminadas: suma('terminadas'), segundos_detenida: suma('segundos_detenida'), ot_programadas: suma('ot_programadas'), ot_ejecutadas: suma('ot_ejecutadas') };
    return { fecha, hoy, mes_desde: serie[0]?.fecha ?? fecha, mes_hasta: serie.at(-1)?.fecha ?? fecha, mes_en_curso: fecha.slice(0, 7) === hoy.slice(0, 7),
      dia, mes, serie, por_hora: porHora, por_maquina: porMaquina, por_especialidad: porEspecialidad };
  });

  /** Técnicos que se pueden asignar a una solicitud (alcance sobre la máquina), indicando especialidad, turno y ocupación. */
  app.get('/solicitudes/:id/candidatos', { preHandler: asignar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const s = await db.selectFrom('solicitud_mantenimiento as s').innerJoin('maquina as m', 'm.id', 's.maquina_id').innerJoin('area as ar', 'ar.id', 'm.area_id')
      .innerJoin('nave as nv', 'nv.id', 'ar.nave_id').select(['s.id', 's.maquina_id', 'nv.planta_id']).where('s.id', '=', id)
      .where('s.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id')).executeTakeFirst();
    if (!s) throw new ErrorSigi(404, 'NO_ENCONTRADO', 'Solicitud no encontrada');
    const esp = (await db.selectFrom('solicitud_especialidad').select('especialidad_id').where('solicitud_id', '=', id).execute()).map((x) => x.especialidad_id);
    const tecnicos = (await tecnicosPlanta(db, [s.planta_id], s.maquina_id)).filter((t) => t.alcance_maquina);
    return tecnicos.map((t) => ({ ...t, especialidad_requerida: !esp.length || (!!t.especialidad_id && esp.includes(t.especialidad_id)) }))
      .sort((a, b) => Number(b.especialidad_requerida) - Number(a.especialidad_requerida) || Number(b.disponible) - Number(a.disponible));
  });

  /**
   * Asignar técnico responsable (8): antes de que alguien acepte, o reasignar mientras el responsable no llega (con motivo).
   * El técnico recibe una alerta que se repite hasta que la reconoce; la intervención guarda quién la asignó.
   */
  app.post('/solicitudes/:id/asignar', { preHandler: asignar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaAsignar.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const tec = (await sql<{ id: string; nombres: string; apellidos: string; activo: boolean; atiende: boolean; alcance: boolean }>`
        SELECT u.id, u.nombres, u.apellidos, u.activo, sigi_tiene_permiso(u.id, 'solicitud.atender') AS atiende,
               EXISTS (SELECT 1 FROM usuario_alcance ua JOIN maquina m ON m.id = ${s.maquina_id}::uuid JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id
                        WHERE ua.usuario_id = u.id AND ua.planta_id = nv.planta_id AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id)) AS alcance
          FROM usuario u WHERE u.id = ${d.tecnico_id}::uuid`.execute(trx)).rows[0];
      if (!tec || !tec.activo || !tec.atiende) throw new ErrorSigi(400, 'VALIDACION', 'El usuario elegido no es un técnico activo', { campos: { tecnico_id: 'Elija un técnico activo' } });
      if (!tec.alcance) throw new ErrorSigi(400, 'VALIDACION', 'El técnico no tiene alcance sobre esta máquina', { campos: { tecnico_id: 'Sin alcance sobre la máquina' } });
      const actual = await trx.selectFrom('intervencion').selectAll().where('solicitud_id', '=', id).where('rol', '=', 'PRINCIPAL').where('reemplazada_en', 'is', null).forUpdate().executeTakeFirst();
      const nombreTec = `${tec.nombres} ${tec.apellidos}`;
      let anterior: string | null = null;
      if (ANTES_DE_ASIGNAR.includes(s.estado)) {
        if (actual) throw new ErrorSigi(409, 'ESTADO', 'La solicitud ya tiene responsable');
      } else if (['TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'].includes(s.estado) && actual && !actual.llegada_en) {
        if (actual.tecnico_id === tec.id) throw new ErrorSigi(409, 'YA_RESPONSABLE', 'Ese técnico ya es el responsable');
        if (!d.motivo || d.motivo.length < 3) throw new ErrorSigi(400, 'VALIDACION', 'Indique el motivo de la reasignación', { campos: { motivo: 'Indique el motivo de la reasignación' } });
        await trx.updateTable('intervencion').set({ reemplazada_en: sql`clock_timestamp()` as never, reemplazada_por: u.id, motivo_reemplazo: d.motivo }).where('id', '=', actual.id).execute();
        anterior = actual.tecnico_id;
      } else {
        throw new ErrorSigi(409, 'YA_LLEGO', 'El responsable ya está en la máquina: no se puede reasignar');
      }
      const otra = await trx.selectFrom('intervencion').select('id').where('solicitud_id', '=', id).where('tecnico_id', '=', tec.id).where('reemplazada_en', 'is', null).executeTakeFirst();
      if (otra) throw new ErrorSigi(409, 'YA_PARTICIPA', 'Ese técnico ya participa como apoyo en esta solicitud');
      const i = await trx.insertInto('intervencion').values({ solicitud_id: id, tecnico_id: tec.id, rol: 'PRINCIPAL', asignada_por: u.id }).returningAll().executeTakeFirstOrThrow();
      if (ANTES_DE_ASIGNAR.includes(s.estado)) {
        await cambiarEstado(trx, id, 'TECNICO_ASIGNADO', u.id, { observaciones: `Asignada a ${nombreTec} por ${nombre(u)}`, datos: { intervencion: i.id }, ip: req.ip });
      }
      await registrarEvento(trx, { tipo: 'SOLICITUD_ASIGNADA', usuarioId: u.id, entidad: 'intervencion', entidadId: i.id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: d.motivo ?? null, datos: { tecnico: tec.id, tecnico_anterior: anterior }, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      await crearNotificacion(trx, { tipo: 'TECNICO_ASIGNADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad, requiereReconocimiento: true,
        titulo: `Trabajo asignado · ${datos.maquina} · ${datos.codigo}`,
        cuerpo: `${nombre(u)} le asignó ${datos.tipo} en ${datos.maquina}. ${datos.descripcion}${d.motivo ? ` (Motivo: ${d.motivo})` : ''}`,
        destinatarios: [{ usuarioId: tec.id, motivo: 'RESPONSABLE' as const }] });
      if (anterior) {
        await crearNotificacion(trx, { tipo: 'TECNICO_ASIGNADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
          titulo: `Solicitud reasignada · ${datos.maquina} · ${datos.codigo}`, cuerpo: `${nombre(u)} reasignó la solicitud a ${nombreTec}. Motivo: ${d.motivo}`,
          destinatarios: [{ usuarioId: anterior, motivo: 'PARTICIPANTE' as const }] });
      }
      await crearNotificacion(trx, { tipo: 'TECNICO_ASIGNADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Técnico asignado · ${datos.maquina} · ${datos.codigo}`, cuerpo: `${nombreTec} quedó a cargo (asignado por ${nombre(u)}).`,
        destinatarios: (await participantes(trx, id)).filter((x) => x.motivo === 'SOLICITANTE' && x.usuarioId !== u.id) });
      await publicarAviso(trx, { t: 'solicitud', id });
      return i;
    });
  });

  /** Priorizar (8): cambia la prioridad de una solicitud abierta con motivo; queda en la línea de tiempo y se avisa a los participantes. */
  app.post('/solicitudes/:id/prioridad', { preHandler: asignar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaPrioridad.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (s.prioridad === d.prioridad) throw new ErrorSigi(409, 'SIN_CAMBIO', 'La solicitud ya tiene esa prioridad');
      await trx.updateTable('solicitud_mantenimiento').set({ prioridad: d.prioridad }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'SOLICITUD_PRIORIDAD', usuarioId: u.id, entidad: 'solicitud_mantenimiento', entidadId: id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: d.motivo, datos: { anterior: s.prioridad, nueva: d.prioridad }, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      await crearNotificacion(trx, { tipo: 'TECNICO_ASIGNADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: d.prioridad,
        titulo: `Prioridad ${d.prioridad.toLowerCase()} · ${datos.maquina} · ${datos.codigo}`, cuerpo: `${nombre(u)} cambió la prioridad de ${s.prioridad.toLowerCase()} a ${d.prioridad.toLowerCase()}: ${d.motivo}`,
        destinatarios: (await participantes(trx, id)).filter((x) => x.usuarioId !== u.id) });
      await publicarAviso(trx, { t: 'solicitud', id });
      return { ok: true, prioridad: d.prioridad };
    });
  });
};
