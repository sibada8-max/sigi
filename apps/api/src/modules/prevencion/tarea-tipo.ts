import { sql } from 'kysely';
import type { Db, Trx } from '../../core/db';

/**
 * Lo que la tarea tipo (procedimiento) manda: energías, puntos a bloquear (de la máquina indicada, si se da) y permisos de
 * trabajo requeridos. exige_loto: algún permiso lo exige o hay energías o puntos que bloquear.
 */
export async function tareaTipo(db: Db | Trx, ids: string[], maquinaId?: string) {
  const mapa = new Map<string, { energias: string[]; tipos_permiso: { id: string; codigo: string; nombre: string; exige_loto: boolean; requisitos_na: string[] }[];
    puntos: { id: string; maquina_id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string }[]; exige_loto: boolean }>();
  if (!ids.length) return mapa;
  const [procs, tipos, puntos] = await Promise.all([
    db.selectFrom('procedimiento_trabajo').select(['id', 'energias']).where('id', 'in', ids).execute(),
    db.selectFrom('procedimiento_tipo_permiso as x').innerJoin('tipo_permiso_trabajo as t', 't.id', 'x.tipo_permiso_id')
      .select(['x.procedimiento_id', 't.id', 't.codigo', 't.nombre', 't.exige_loto', 'x.requisitos_na']).where('x.procedimiento_id', 'in', ids).orderBy('t.nombre').execute(),
    (() => {
      let q = db.selectFrom('procedimiento_punto as x').innerJoin('punto_aislamiento as pa', 'pa.id', 'x.punto_id')
        .select(['x.procedimiento_id', 'pa.id', 'pa.maquina_id', 'pa.codigo', 'pa.tipo_energia', 'pa.descripcion', 'pa.ubicacion', 'pa.dispositivo'])
        .where('x.procedimiento_id', 'in', ids).where('pa.activo', '=', true);
      if (maquinaId) q = q.where('pa.maquina_id', '=', maquinaId);
      return q.orderBy('pa.orden').orderBy('pa.codigo').execute();
    })(),
  ]);
  for (const p of procs) {
    const tp = tipos.filter((t) => t.procedimiento_id === p.id).map(({ procedimiento_id: _x, ...t }) => t);
    const pu = puntos.filter((t) => t.procedimiento_id === p.id).map(({ procedimiento_id: _x, ...t }) => t);
    const energias = [...new Set([...p.energias, ...pu.map((x) => x.tipo_energia)])];
    mapa.set(p.id, { energias, tipos_permiso: tp, puntos: pu, exige_loto: tp.some((t) => t.exige_loto) || energias.length > 0 });
  }
  return mapa;
}

const normalizarTexto = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Reconoce la tarea tipo por el nombre del trabajo (órdenes manuales, carta Gantt y contratistas sin procedimiento elegido):
 * el procedimiento vigente de la máquina (o general) cuyo nombre coincide con el título o está contenido en él. Si hay
 * varios, gana el nombre más largo (el más específico). Devuelve null si no hay ninguno.
 */
export async function reconocerTareaTipo(db: Db | Trx, maquinaId: string, titulo: string) {
  const t = ` ${normalizarTexto(titulo)} `;
  if (t.trim().length < 3) return null;
  const candidatos = await db.selectFrom('procedimiento_trabajo as p').select(['p.id', 'p.familia_id', 'p.nombre_actividad',
      sql<string | null>`(SELECT r.familia_id FROM matriz_riesgo r WHERE r.familia_id = p.matriz_familia_id AND r.estado = 'VIGENTE')`.as('matriz_familia_id')])
    .where('p.estado', '=', 'VIGENTE')
    .where((eb) => eb.or([
      eb.exists(eb.selectFrom('procedimiento_maquina as pm').select('pm.procedimiento_id').whereRef('pm.procedimiento_id', '=', 'p.id').where('pm.maquina_id', '=', maquinaId)),
      eb.not(eb.exists(eb.selectFrom('procedimiento_maquina as pm').select('pm.procedimiento_id').whereRef('pm.procedimiento_id', '=', 'p.id'))),
    ])).execute();
  const hallado = candidatos.map((c) => ({ ...c, n: normalizarTexto(c.nombre_actividad) }))
    .filter((c) => c.n.length >= 3 && t.includes(` ${c.n} `))
    .sort((a, b) => b.n.length - a.n.length)[0];
  if (!hallado) return null;
  const tarea = (await tareaTipo(db, [hallado.id], maquinaId)).get(hallado.id)!;
  return { procedimiento_id: hallado.id, familia_id: hallado.familia_id, matriz_familia_id: hallado.matriz_familia_id, ...tarea };
}

/** La tarea tipo de la versión vigente de un procedimiento (por familia). */
export async function tareaDeFamilia(db: Db | Trx, familiaId: string, maquinaId?: string) {
  const p = await db.selectFrom('procedimiento_trabajo').select('id').where('familia_id', '=', familiaId).where('estado', '=', 'VIGENTE').executeTakeFirst();
  return p ? (await tareaTipo(db, [p.id], maquinaId)).get(p.id)! : null;
}
