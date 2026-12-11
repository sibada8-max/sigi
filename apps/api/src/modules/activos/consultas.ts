import { sql } from 'kysely';
import type { Db } from '../../core/db';
import type { UsuarioSesion } from '../../core/acceso';

/** Turno vigente en cada planta según su zona horaria (considera turnos que cruzan medianoche). */
export async function turnosActuales(db: Db) {
  const r = await sql<{ planta_id: string; planta: string; turno_id: string; turno: string; codigo: string; hora_inicio: string; hora_fin: string }>`
    SELECT p.id AS planta_id, p.nombre AS planta, t.id AS turno_id, t.nombre AS turno, t.codigo,
           to_char(t.hora_inicio, 'HH24:MI') AS hora_inicio, to_char(t.hora_fin, 'HH24:MI') AS hora_fin
      FROM planta p
      JOIN turno t ON t.planta_id = p.id AND t.activo
     WHERE p.activo
       AND CASE WHEN t.cruza_medianoche
                THEN (now() AT TIME ZONE p.zona_horaria)::time >= t.hora_inicio OR (now() AT TIME ZONE p.zona_horaria)::time < t.hora_fin
                ELSE (now() AT TIME ZONE p.zona_horaria)::time >= t.hora_inicio AND (now() AT TIME ZONE p.zona_horaria)::time < t.hora_fin
           END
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
      'm.descripcion', 'm.activo', 'm.area_id', 'ar.nombre as area', 'nv.id as nave_id', 'nv.nombre as nave',
      'pl.id as planta_id', 'pl.nombre as planta']);
  if (!incluirInactivas) q = q.where('m.activo', '=', true);
  if (!u.permisos.has('maquinas.ver_todas')) q = q.where(filtroAlcance(u.id));
  return q;
}
