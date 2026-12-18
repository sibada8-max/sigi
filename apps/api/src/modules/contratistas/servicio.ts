import { randomInt } from 'node:crypto';
import { sql } from 'kysely';
import type { Db, Trx } from '../../core/db';

/** Alfabeto del código de acceso: sin 0/O, 1/I/L para dictarlo sin confusiones. */
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const nuevoCodigoAcceso = () => Array.from({ length: 8 }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');
export const codigoLegible = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;
/** El código vence 12 horas después del término previsto del trabajo. */
export const venceCodigo = (fin: Date | string) => new Date(new Date(fin).getTime() + 12 * 3600_000);

/**
 * Seguridad del trabajo (11.1): matriz de riesgo y procedimiento aprobados (vigentes) de la orden, o los asociados a la
 * máquina, y la ficha de energías con sus puntos de aislamiento. SIGI nunca genera procedimientos: solo muestra los
 * que prevención publicó.
 */
export async function seguridadDelTrabajo(db: Db | Trx, o: { maquina_id: string; matriz_familia_id: string | null; procedimiento_familia_id: string | null }) {
  const matrices = await db.selectFrom('matriz_riesgo as r').select(['r.id', 'r.codigo', 'r.version', 'r.titulo', 'r.actividad', 'r.descripcion'])
    .where('r.estado', '=', 'VIGENTE')
    .where((eb) => o.matriz_familia_id ? eb('r.familia_id', '=', o.matriz_familia_id)
      : eb.exists(eb.selectFrom('matriz_maquina as mm').select('mm.matriz_id').whereRef('mm.matriz_id', '=', 'r.id').where('mm.maquina_id', '=', o.maquina_id)))
    .orderBy('r.codigo').execute();
  const peligros = matrices.length ? await db.selectFrom('matriz_peligro').selectAll().where('matriz_id', 'in', matrices.map((m) => m.id)).orderBy('orden').execute() : [];
  const procedimientos = await db.selectFrom('procedimiento_trabajo as p').leftJoin('archivo as a', 'a.id', 'p.archivo_id')
    .select(['p.id', 'p.codigo', 'p.version', 'p.nombre_actividad', 'p.descripcion', 'p.riesgos', 'p.epp', 'p.secuencia', 'p.medidas_preventivas',
      'p.condiciones_seguridad', 'p.herramientas', 'p.archivo_id', 'a.nombre_original as archivo_nombre'])
    .where('p.estado', '=', 'VIGENTE')
    .where((eb) => o.procedimiento_familia_id ? eb('p.familia_id', '=', o.procedimiento_familia_id)
      : eb.exists(eb.selectFrom('procedimiento_maquina as pm').select('pm.procedimiento_id').whereRef('pm.procedimiento_id', '=', 'p.id').where('pm.maquina_id', '=', o.maquina_id)))
    .orderBy('p.codigo').execute();
  // exigido: el procedimiento (tarea tipo de prevención) manda bloquear ese punto (v0.9.0).
  const ids = procedimientos.map((p) => p.id);
  const puntos = await db.selectFrom('punto_aislamiento as pa').select(['pa.id', 'pa.codigo', 'pa.tipo_energia', 'pa.descripcion', 'pa.ubicacion', 'pa.dispositivo', 'pa.metodo_verificacion',
    (ids.length ? sql<boolean>`EXISTS (SELECT 1 FROM procedimiento_punto pp WHERE pp.punto_id = pa.id AND pp.procedimiento_id IN (${sql.join(ids)}))` : sql<boolean>`false`).as('exigido')])
    .where('pa.maquina_id', '=', o.maquina_id).where('pa.activo', '=', true).orderBy('pa.orden').execute();
  return {
    matrices: matrices.map((m) => ({ ...m, peligros: peligros.filter((p) => p.matriz_id === m.id) })),
    procedimientos,
    puntos,
  };
}

/** Personas con un permiso dado y alcance sobre la máquina (destinatarios de avisos del módulo). */
export async function conPermisoSobreMaquina(trx: Trx | Db, permiso: string, maquinaId: string | null): Promise<string[]> {
  const r = await sql<{ id: string }>`
    SELECT u.id FROM usuario u WHERE u.activo AND sigi_tiene_permiso(u.id, ${permiso})
       AND (${maquinaId}::uuid IS NULL OR sigi_tiene_permiso(u.id, 'maquinas.ver_todas') OR sigi_alcance_vigente(u.id, ${maquinaId}::uuid))`.execute(trx);
  return r.rows.map((x) => x.id);
}
