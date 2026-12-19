import { sql } from 'kysely';
import type { Db } from '../../core/db';
import type { UsuarioSesion } from '../../core/acceso';

/** Turno que trabaja ahora en cada planta: rotación del calendario (A-D) o, si no hay, turno de horario fijo. */
export async function turnosActuales(db: Db) {
  const r = await sql<{ planta_id: string; planta: string; turno_id: string; turno: string; codigo: string; hora_inicio: string; hora_fin: string; horario: string | null; fecha: string }>`
    SELECT p.id AS planta_id, p.nombre AS planta, t.id AS turno_id, t.nombre AS turno, t.codigo,
           coalesce(to_char(a.inicio, 'HH24:MI'), to_char(t.hora_inicio, 'HH24:MI')) AS hora_inicio,
           coalesce(CASE WHEN a.fin::time = '00:00' THEN '24:00' ELSE to_char(a.fin, 'HH24:MI') END, to_char(t.hora_fin, 'HH24:MI')) AS hora_fin,
           h.nombre AS horario, to_char(a.fecha, 'YYYY-MM-DD') AS fecha
      FROM planta p
      CROSS JOIN LATERAL sigi_turno_actual(p.id) a
      JOIN turno t ON t.id = a.turno_id
      LEFT JOIN horario_turno h ON h.id = a.horario_id
     WHERE p.activo
     ORDER BY p.nombre`.execute(db);
  return r.rows;
}

/** Condición SQL: la máquina `m` (con área `ar` y nave `nv`) está dentro del alcance del usuario. */
function filtroAlcance(usuarioId: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM usuario_alcance ua
     WHERE ua.usuario_id = ${usuarioId}
       AND ua.planta_id = nv.planta_id
       AND (ua.nave_id IS NULL OR ua.nave_id = nv.id)
       AND (ua.area_id IS NULL OR ua.area_id = ar.id))`;
}

export function consultaMaquinas(db: Db, u: UsuarioSesion, incluirInactivas = false) {
  let q = db.selectFrom('maquina as m')
    .innerJoin('area as ar', 'ar.id', 'm.area_id')
    .innerJoin('nave as nv', 'nv.id', 'ar.nave_id')
    .innerJoin('planta as pl', 'pl.id', 'nv.planta_id')
    .select(['m.id', 'm.codigo', 'm.nombre', 'm.ubicacion', 'm.fabricante', 'm.modelo', 'm.numero_serie', 'm.fecha_instalacion',
      'm.descripcion', 'm.activo', 'm.produccion_por_gpm', 'm.piezas_por_golpe', 'm.unidad_velocidad', 'm.area_id', 'ar.nombre as area', 'nv.id as nave_id', 'nv.nombre as nave',
      'pl.id as planta_id', 'pl.nombre as planta']);
  if (!incluirInactivas) q = q.where('m.activo', '=', true);
  if (!u.permisos.has('maquinas.ver_todas')) q = q.where(filtroAlcance(u.id));
  return q;
}

/** Estado operativo de la máquina `m` para tarjetas y paneles: detención abierta, solicitudes abiertas y restricción. */
export function columnasEstadoMaquina() {
  return [
    sql<string | null>`(SELECT d.categoria FROM detencion d WHERE d.maquina_id = m.id AND d.fin IS NULL)`.as('detencion_categoria'),
    sql<Date | null>`(SELECT d.inicio FROM detencion d WHERE d.maquina_id = m.id AND d.fin IS NULL)`.as('detenida_desde'),
    sql<number>`(SELECT count(*)::int FROM solicitud_mantenimiento s WHERE s.maquina_id = m.id AND s.cerrada_en IS NULL)`.as('solicitudes_abiertas'),
    sql<string | null>`(SELECT e.nombre FROM solicitud_mantenimiento s JOIN estado_solicitud e ON e.codigo = s.estado WHERE s.maquina_id = m.id AND s.cerrada_en IS NULL
      ORDER BY CASE s.prioridad WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 WHEN 'MEDIA' THEN 3 ELSE 4 END, s.creada_en LIMIT 1)`.as('solicitud_estado'),
    sql<boolean>`EXISTS (SELECT 1 FROM solicitud_mantenimiento s JOIN falla f ON f.id = s.falla_id WHERE s.maquina_id = m.id AND s.cerrada_en IS NULL
      AND f.estado_maquina = 'OPERANDO_RESTRINGIDA')`.as('restringida'),
  ] as const;
}
