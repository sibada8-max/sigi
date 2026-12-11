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

/** Turno vigente de la planta y la fecha del turno según el calendario de la planta (rotación o horario fijo). */
export async function turnoVigente(db: Db | Trx, plantaId: string): Promise<{ turno_id: string | null; fecha_turno: string }> {
  const r = await sql<{ turno_id: string | null; fecha_turno: string }>`
    SELECT a.turno_id, to_char(a.fecha, 'YYYY-MM-DD') AS fecha_turno FROM sigi_turno_actual(${plantaId}::uuid) a`.execute(db);
  if (r.rows[0]) return r.rows[0];
  const hoy = await sql<{ f: string }>`SELECT to_char((now() AT TIME ZONE p.zona_horaria)::date, 'YYYY-MM-DD') AS f FROM planta p WHERE p.id = ${plantaId}::uuid`.execute(db);
  return { turno_id: null, fecha_turno: hoy.rows[0]?.f ?? new Date().toISOString().slice(0, 10) };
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

/** GPM vigente, golpes y bandejas brutas acumuladas (hasta ahora) de un registro de producción `r`. */
export function columnasGpm() {
  return [
    sql<string | null>`(SELECT g.gpm FROM registro_gpm g WHERE g.registro_produccion_id = r.id ORDER BY g.desde DESC LIMIT 1)`.as('gpm_actual'),
    sql<string | null>`(SELECT g.piezas_por_golpe FROM registro_gpm g WHERE g.registro_produccion_id = r.id ORDER BY g.desde DESC LIMIT 1)`.as('piezas_actual'),
    sql<string | null>`(SELECT g.desde FROM registro_gpm g WHERE g.registro_produccion_id = r.id ORDER BY g.desde DESC LIMIT 1)`.as('gpm_desde'),
    sql<string | null>`CASE WHEN EXISTS (SELECT 1 FROM registro_gpm g WHERE g.registro_produccion_id = r.id)
                         THEN (SELECT golpes FROM sigi_produccion_bruta(r.id)) END`.as('golpes_en_curso'),
    sql<string | null>`CASE WHEN EXISTS (SELECT 1 FROM registro_gpm g WHERE g.registro_produccion_id = r.id)
                         THEN (SELECT piezas FROM sigi_produccion_bruta(r.id)) END`.as('piezas_en_curso'),
  ] as const;
}

/** Formato vigente de una máquina (el último asignado por el jefe de turno) o undefined. */
export async function formatoVigente(db: Db | Trx, maquinaId: string) {
  return (db as Db).selectFrom('maquina_formato as mf').innerJoin('formato_fabricacion as f', 'f.id', 'mf.formato_id')
    .select(['f.id', 'f.codigo', 'f.nombre', 'f.piezas_por_golpe', 'mf.color', 'mf.desde'])
    .where('mf.maquina_id', '=', maquinaId).orderBy('mf.desde', 'desc').limit(1).executeTakeFirst();
}

/**
 * Bandejas por golpe vigentes: las del formato asignado si las define; si no, los moldes de la máquina.
 * Devuelve también el formato y color vigentes para dejarlos en el tramo.
 */
export async function bandejasVigentes(db: Db | Trx, maquina: { id: string; piezas_por_golpe: string }) {
  const f = await formatoVigente(db, maquina.id);
  return { piezas: Number(f?.piezas_por_golpe ?? maquina.piezas_por_golpe), formato_id: f?.id ?? null, color: f?.color ?? null };
}
