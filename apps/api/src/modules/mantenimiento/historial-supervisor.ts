import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';
import { consultaMaquinas } from '../activos/consultas';

const FECHA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const TECNICOS_DE_TURNO = ['TECNICO_ELECTRICO', 'TECNICO_MECANICO'];

/**
 * Historial del supervisor de especialidad (pedido de Luis, 2026-12-19):
 *  - "Trabajos a mi cargo": todas las órdenes (preventivas, programadas y de contratistas) de su especialidad
 *    (eléctrica o mecánica) más las que él creó, programó o tiene como responsable, hechas por contratistas o por personal de planta.
 *  - "Técnicos de turno": las intervenciones por fallas que cerraron los técnicos de turno de su especialidad.
 * Un supervisor sin especialidad (matricería, jefaturas) ve solo las órdenes a su nombre y a los técnicos de turno de todas las especialidades.
 */
export const rutasHistorialSupervisor: FastifyPluginAsync = async (app) => {
  const { db } = app;

  const rango = (f: { desde?: string; hasta?: string }) => ({
    hasta: f.hasta ?? new Date().toISOString().slice(0, 10),
    desde: f.desde ?? new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10),
  });

  app.get('/mantenimiento/supervisor/trabajos', { preHandler: exigirPermiso('supervision.panel') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({
      desde: FECHA.optional(), hasta: FECHA.optional(),
      origen: z.enum(['todos', 'contratista', 'planta']).default('todos'),
      estado: z.enum(['todos', 'terminados', 'pendientes']).default('todos'),
    }).parse(req.query);
    const { desde, hasta } = rango(f);
    const yo = await db.selectFrom('usuario as u').leftJoin('especialidad as e', 'e.id', 'u.especialidad_id')
      .select(['u.especialidad_id', 'e.nombre as especialidad']).where('u.id', '=', u.id).executeTakeFirstOrThrow();
    const ids = (await consultaMaquinas(db, u, true).clearSelect().select('m.id').execute()).map((x) => x.id);
    const base = { desde, hasta, especialidad: yo.especialidad ?? null };
    if (!ids.length) return { ...base, trabajos: [] };
    const zona = (await sql<{ z: string }>`SELECT sigi_zona_maquina(${ids[0]}::uuid) AS z`.execute(db)).rows[0]!.z;
    const esp = yo.especialidad_id ?? null;
    const r = await sql<Record<string, unknown>>`
      SELECT o.id, o.codigo, o.tipo, o.titulo, o.estado, o.fecha_programada::text AS fecha_programada,
             (o.fecha_programada - sigi_hoy_maquina(o.maquina_id)) AS dias,
             coalesce(tc.finalizado_en, o.ejecutada_en) AS terminado_en,
             coalesce(tc.trabajo_realizado, o.trabajo_realizado) AS trabajo_realizado, o.motivo_cierre,
             m.id AS maquina_id, m.nombre AS maquina, esp.nombre AS especialidad,
             tc.id AS trabajo_contratista_id, tc.codigo AS codigo_contratista, tc.estado AS estado_contratista, tc.area_recibida_en,
             coalesce(ec.nombre_fantasia, ec.razon_social) AS empresa,
             nullif(concat_ws(' ', tr.nombres, tr.apellidos), '') AS responsable_contratista,
             nullif(concat_ws(' ', ur.nombres, ur.apellidos), '') AS responsable,
             nullif(concat_ws(' ', ue.nombres, ue.apellidos), '') AS ejecutada_por,
             (SELECT string_agg(x.nombres || ' ' || x.apellidos, ', ' ORDER BY x.apellidos)
                FROM orden_ejecutor oe JOIN usuario x ON x.id = oe.usuario_id WHERE oe.orden_id = o.id) AS ejecutores,
             (o.creada_por = ${u.id} OR o.responsable_id = ${u.id} OR tc.creado_por = ${u.id}) AS a_mi_nombre
        FROM orden_trabajo o
        JOIN maquina m ON m.id = o.maquina_id
        LEFT JOIN especialidad esp ON esp.id = o.especialidad_id
        LEFT JOIN trabajo_contratista tc ON tc.orden_id = o.id
        LEFT JOIN empresa_contratista ec ON ec.id = tc.empresa_id
        LEFT JOIN trabajador_contratista tr ON tr.id = tc.responsable_id
        LEFT JOIN usuario ur ON ur.id = o.responsable_id
        LEFT JOIN usuario ue ON ue.id = o.ejecutada_por
       WHERE o.maquina_id = ANY(${ids}::uuid[])
         AND (o.creada_por = ${u.id} OR o.responsable_id = ${u.id} OR tc.creado_por = ${u.id}
              OR (${esp}::uuid IS NOT NULL AND (o.especialidad_id = ${esp}::uuid
                  OR (o.especialidad_id IS NULL AND (ur.especialidad_id = ${esp}::uuid OR ue.especialidad_id = ${esp}::uuid
                      OR EXISTS (SELECT 1 FROM orden_ejecutor oe JOIN usuario x ON x.id = oe.usuario_id
                                  WHERE oe.orden_id = o.id AND x.especialidad_id = ${esp}::uuid))))))
         AND coalesce((coalesce(tc.finalizado_en, o.ejecutada_en) AT TIME ZONE ${zona})::date, o.fecha_programada) BETWEEN ${desde}::date AND ${hasta}::date
         AND (${f.origen} = 'todos' OR (${f.origen} = 'contratista') = (o.tipo = 'CONTRATISTA'))
         AND (${f.estado} = 'todos'
              OR (${f.estado} = 'terminados' AND (o.estado = 'EJECUTADA' OR tc.estado IN ('FINALIZADO', 'CERRADO')))
              OR (${f.estado} = 'pendientes' AND o.estado IN ('PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION')
                  AND coalesce(tc.estado, '') NOT IN ('FINALIZADO', 'CERRADO', 'ANULADO')))
       ORDER BY coalesce((coalesce(tc.finalizado_en, o.ejecutada_en) AT TIME ZONE ${zona})::date, o.fecha_programada) DESC, o.codigo DESC
       LIMIT 500`.execute(db);
    return { ...base, trabajos: r.rows };
  });

  app.get('/mantenimiento/supervisor/tecnicos-turno', { preHandler: exigirPermiso('supervision.panel') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ desde: FECHA.optional(), hasta: FECHA.optional(), tecnico_id: z.string().uuid().optional() }).parse(req.query);
    const { desde, hasta } = rango(f);
    const yo = await db.selectFrom('usuario as u').leftJoin('especialidad as e', 'e.id', 'u.especialidad_id')
      .select(['u.especialidad_id', 'e.nombre as especialidad']).where('u.id', '=', u.id).executeTakeFirstOrThrow();
    const esp = yo.especialidad_id ?? null;
    // Técnicos de turno: perfil de responsabilidad técnico eléctrico o mecánico asociado a un turno.
    const tecnicos = await sql<{ id: string; nombre: string; turno: string | null; especialidad: string | null }>`
      SELECT DISTINCT ON (x.id) x.id, x.nombres || ' ' || x.apellidos AS nombre, t.codigo AS turno, e.nombre AS especialidad
        FROM responsabilidad r JOIN usuario x ON x.id = r.usuario_id
        LEFT JOIN turno t ON t.id = r.turno_id LEFT JOIN especialidad e ON e.id = x.especialidad_id
       WHERE r.activo AND r.turno_id IS NOT NULL AND r.tipo = ANY(${TECNICOS_DE_TURNO}::text[])
         AND (${esp}::uuid IS NULL OR x.especialidad_id = ${esp}::uuid)
       ORDER BY x.id, t.codigo`.execute(db);
    const lista = tecnicos.rows.sort((a, b) => (a.turno ?? '').localeCompare(b.turno ?? '') || a.nombre.localeCompare(b.nombre));
    const base = { desde, hasta, especialidad: yo.especialidad ?? null, tecnicos: lista };
    const ids = (await consultaMaquinas(db, u, true).clearSelect().select('m.id').execute()).map((x) => x.id);
    const idsTec = lista.map((t) => t.id).filter((t) => !f.tecnico_id || t === f.tecnico_id);
    if (!ids.length || !idsTec.length) return { ...base, intervenciones: [], resumen: [] };
    const zona = (await sql<{ z: string }>`SELECT sigi_zona_maquina(${ids[0]}::uuid) AS z`.execute(db)).rows[0]!.z;
    const r = await sql<{
      id: string; solicitud_id: string; codigo: string; maquina: string; tipo: string; descripcion: string; rol: string;
      llegada_en: string | null; finalizada_en: string; estado_final: string | null; diagnostico: string | null; causa: string | null;
      trabajo_realizado: string | null; cerrada_en: string | null; tecnico_id: string; segundos_trabajo: number | null;
    }>`
      SELECT i.id, s.id AS solicitud_id, s.codigo, m.nombre AS maquina, td.nombre AS tipo, s.descripcion, i.rol,
             i.llegada_en, i.finalizada_en, i.estado_final, i.diagnostico, i.causa, i.trabajo_realizado, s.cerrada_en,
             i.tecnico_id, round(extract(epoch FROM i.finalizada_en - coalesce(i.llegada_en, i.aceptada_en)))::integer AS segundos_trabajo
        FROM intervencion i
        JOIN solicitud_mantenimiento s ON s.id = i.solicitud_id
        JOIN maquina m ON m.id = s.maquina_id
        JOIN falla fa ON fa.id = s.falla_id
        JOIN tipo_detencion td ON td.id = fa.tipo_detencion_id
       WHERE i.finalizada_en IS NOT NULL AND i.reemplazada_en IS NULL
         AND i.tecnico_id = ANY(${idsTec}::uuid[]) AND s.maquina_id = ANY(${ids}::uuid[])
         AND (i.finalizada_en AT TIME ZONE ${zona})::date BETWEEN ${desde}::date AND ${hasta}::date
       ORDER BY i.finalizada_en DESC
       LIMIT 500`.execute(db);
    const porId = new Map(lista.map((t) => [t.id, t]));
    const intervenciones = r.rows.map((i) => ({ ...i, tecnico: porId.get(i.tecnico_id)?.nombre ?? '—', turno: porId.get(i.tecnico_id)?.turno ?? null }));
    const resumen = lista.filter((t) => idsTec.includes(t.id)).map((t) => {
      const suyas = intervenciones.filter((i) => i.tecnico_id === t.id);
      return {
        tecnico_id: t.id, tecnico: t.nombre, turno: t.turno, intervenciones: suyas.length,
        como_responsable: suyas.filter((i) => i.rol === 'PRINCIPAL').length,
        provisorias: suyas.filter((i) => i.estado_final === 'PROVISORIA').length,
        segundos_trabajo: suyas.reduce((a, i) => a + (i.segundos_trabajo ?? 0), 0),
      };
    });
    return { ...base, intervenciones, resumen };
  });
};
