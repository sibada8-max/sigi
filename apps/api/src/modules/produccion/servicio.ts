import { sql } from 'kysely';
import type { Db, Trx } from '../../core/db';
import type { UsuarioSesion } from '../../core/acceso';
import { noEncontrado } from '../../core/errores';
import { consultaMaquinas } from '../activos/consultas';

/** Devuelve la máquina si está activa y dentro del alcance del usuario; si no, 404 (no revela su existencia). */
export async function maquinaAccesible(db: Db | Trx, u: UsuarioSesion, maquinaId: string) {
  const m = await consultaMaquinas(db as Db, u).where('m.id', '=', maquinaId).executeTakeFirst();
  if (!m) throw noEncontrado('Máquina');
  return m;
}

/** Turno vigente de la planta y la fecha del turno (un turno nocturno pertenece al día en que empezó). */
export async function turnoVigente(db: Db | Trx, plantaId: string): Promise<{ turno_id: string | null; fecha_turno: string }> {
  const r = await sql<{ turno_id: string | null; fecha_turno: string }>`
    WITH ahora AS (SELECT (now() AT TIME ZONE p.zona_horaria) AS local FROM planta p WHERE p.id = ${plantaId})
    SELECT t.id AS turno_id,
           to_char(CASE WHEN t.cruza_medianoche AND a.local::time < t.hora_fin THEN a.local::date - 1 ELSE a.local::date END, 'YYYY-MM-DD') AS fecha_turno
      FROM ahora a
      LEFT JOIN turno t ON t.planta_id = ${plantaId} AND t.activo AND
           CASE WHEN t.cruza_medianoche THEN a.local::time >= t.hora_inicio OR a.local::time < t.hora_fin
                ELSE a.local::time >= t.hora_inicio AND a.local::time < t.hora_fin END
     ORDER BY t.hora_inicio LIMIT 1`.execute(db);
  return r.rows[0] ?? { turno_id: null, fecha_turno: new Date().toISOString().slice(0, 10) };
}

/** Bloquea la fila de la máquina para serializar operaciones concurrentes sobre ella (reportes simultáneos). */
export async function bloquearMaquina(trx: Trx, maquinaId: string) {
  await trx.selectFrom('maquina').select('id').where('id', '=', maquinaId).forUpdate().executeTakeFirstOrThrow();
}

export const codigo = async (trx: Trx, prefijo: 'FAL' | 'SOL' | 'DET') =>
  (await sql<{ c: string }>`SELECT sigi_siguiente_codigo(${prefijo}) AS c`.execute(trx)).rows[0]!.c;

/**
 * Tiempos de un registro de producción, calculados con la hora del servidor:
 * duración total, tiempo detenido (unión de detenciones, sin doble conteo) y tiempo efectivo.
 */
export function columnasTiempos() {
  return [
    sql<number>`round(extract(epoch FROM coalesce(r.hora_fin, now()) - r.hora_inicio))::integer`.as('segundos_totales'),
    sql<number>`round(sigi_segundos_detenido(r.maquina_id, r.hora_inicio, coalesce(r.hora_fin, now())))::integer`.as('segundos_detenido'),
  ] as const;
}
