import { sql } from 'kysely';
import type { Db, Trx } from '../../core/db';
import { registrarEvento } from '../../core/eventos';
import { crearNotificacion, supervisoresDestino, type MotivoDestino } from '../notificaciones/servicio';

export const ESTADOS_ABIERTOS = ['PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION'] as const;
export const esContador = (f: string) => f === 'HORAS' || f === 'CICLOS';

export const codigoOrden = async (trx: Trx) => (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('OT') AS c`.execute(trx)).rows[0]!.c;
export const codigoPlan = async (trx: Trx) => (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('PM') AS c`.execute(trx)).rows[0]!.c;

/** Última lectura de horómetro o contador de ciclos de una máquina. */
export async function ultimaLectura(db: Db | Trx, maquinaId: string, tipo: 'HORAS' | 'CICLOS'): Promise<number | null> {
  const r = await db.selectFrom('maquina_lectura').select('valor').where('maquina_id', '=', maquinaId).where('tipo', '=', tipo)
    .orderBy('registrada_en', 'desc').limit(1).executeTakeFirst();
  return r ? Number(r.valor) : null;
}

/**
 * Genera la siguiente orden de cada plan activo que no tenga una orden abierta:
 * - calendario: en la fecha del plan; luego la fecha del plan avanza un periodo (saltando los ya vencidos);
 * - horas o ciclos: cuando la última lectura alcanza la base más el intervalo (con fecha de hoy).
 * Devuelve las órdenes creadas.
 */
export async function generarOrdenes(trx: Trx, planId?: string): Promise<string[]> {
  let q = trx.selectFrom('plan_preventivo as p').selectAll('p')
    .select(sql<string>`to_char(sigi_hoy_maquina(p.maquina_id), 'YYYY-MM-DD')`.as('hoy'))
    .where('p.activo', '=', true)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('orden_trabajo as o').select('o.id').whereRef('o.plan_id', '=', 'p.id').where('o.estado', 'in', [...ESTADOS_ABIERTOS]))));
  if (planId) q = q.where('p.id', '=', planId);
  const planes = await q.forUpdate().execute();
  const creadas: string[] = [];
  for (const p of planes) {
    let fecha: string;
    if (esContador(p.frecuencia)) {
      const lectura = await ultimaLectura(trx, p.maquina_id, p.frecuencia as 'HORAS' | 'CICLOS');
      if (lectura === null || lectura < Number(p.contador_base) + p.intervalo) continue;
      fecha = p.hoy;
    } else {
      fecha = p.proxima_fecha!;
      // La fecha del plan pasa al periodo siguiente que todavía no vence.
      const r = await sql<{ f: string }>`
        WITH RECURSIVE s(f) AS (SELECT sigi_avanzar_fecha(${fecha}::date, ${p.frecuencia}, ${p.intervalo})
                                UNION ALL SELECT sigi_avanzar_fecha(f, ${p.frecuencia}, ${p.intervalo}) FROM s WHERE f <= ${p.hoy}::date)
        SELECT to_char(max(f), 'YYYY-MM-DD') AS f FROM s`.execute(trx);
      await trx.updateTable('plan_preventivo').set({ proxima_fecha: r.rows[0]!.f }).where('id', '=', p.id).execute();
    }
    const o = await trx.insertInto('orden_trabajo').values({
      codigo: await codigoOrden(trx), plan_id: p.id, maquina_id: p.maquina_id, tipo: 'PREVENTIVA', titulo: p.titulo, descripcion: p.descripcion,
      especialidad_id: p.especialidad_id, responsable_id: p.responsable_id, fecha_programada: fecha, duracion_estimada_min: p.duracion_estimada_min,
      requiere_loto: p.requiere_loto, creada_por: null, matriz_familia_id: p.matriz_familia_id, procedimiento_familia_id: p.procedimiento_familia_id,
    }).returning(['id', 'codigo']).executeTakeFirstOrThrow();
    await registrarEvento(trx, { tipo: 'ORDEN_GENERADA', usuarioId: null, entidad: 'orden_trabajo', entidadId: o.id, maquinaId: p.maquina_id,
      observaciones: `${o.codigo} desde el plan ${p.codigo} para el ${fecha}`, datos: { plan: p.id, fecha } });
    creadas.push(o.id);
  }
  return creadas;
}

/** Al cerrar una orden de un plan por contador, la base del plan queda en la lectura de cierre (o la última registrada). */
export async function actualizarBaseContador(trx: Trx, planId: string | null, valor: number | null) {
  if (!planId) return;
  const p = await trx.selectFrom('plan_preventivo').select(['id', 'frecuencia', 'maquina_id']).where('id', '=', planId).executeTakeFirst();
  if (!p || !esContador(p.frecuencia)) return;
  const base = valor ?? (await ultimaLectura(trx, p.maquina_id, p.frecuencia as 'HORAS' | 'CICLOS'));
  if (base !== null) await trx.updateTable('plan_preventivo').set({ contador_base: base }).where('id', '=', p.id).execute();
}

/** Destinatarios de avisos de una orden: su responsable (o técnicos de la especialidad con alcance) y la supervisión de la máquina. */
export async function destinatariosOrden(trx: Trx | Db, o: { id?: string; maquina_id: string; responsable_id: string | null; especialidad_id: string | null }) {
  const dest: { usuarioId: string; motivo: MotivoDestino }[] = [];
  const ejecutores = o.id ? await trx.selectFrom('orden_ejecutor').select('usuario_id').where('orden_id', '=', o.id).execute() : [];
  for (const e of ejecutores) dest.push({ usuarioId: e.usuario_id, motivo: 'PARTICIPANTE' });
  if (o.responsable_id) dest.push({ usuarioId: o.responsable_id, motivo: 'RESPONSABLE' });
  else if (!ejecutores.length) {
    const r = await sql<{ id: string }>`SELECT u.id FROM usuario u WHERE u.activo AND sigi_tiene_permiso(u.id, 'orden.ejecutar') AND u.especialidad_id IS NOT NULL
        AND (${o.especialidad_id}::uuid IS NULL OR u.especialidad_id = ${o.especialidad_id}::uuid) AND sigi_alcance_vigente(u.id, ${o.maquina_id}::uuid)`.execute(trx);
    for (const x of r.rows) dest.push({ usuarioId: x.id, motivo: 'ESPECIALIDAD' });
  }
  for (const s of await supervisoresDestino(trx, o.maquina_id, o.especialidad_id ? [o.especialidad_id] : [])) dest.push({ usuarioId: s, motivo: 'RESPONSABLE' });
  return dest;
}

/**
 * Revisión periódica del preventivo (la ejecuta el trabajador de alertas): genera órdenes y avisa las próximas a vencer
 * y las atrasadas, una sola vez cada una (sección 13).
 */
export async function procesarPreventivo(db: Db): Promise<{ generadas: number; proximas: number; atrasadas: number }> {
  const res = { generadas: 0, proximas: 0, atrasadas: 0 };
  // El bloqueo consultivo es de sesión: se toma y se libera en la misma conexión.
  await db.connection().execute(async (c) => {
    const lock = await sql<{ ok: boolean }>`SELECT pg_try_advisory_lock(735002) AS ok`.execute(c);
    if (!lock.rows[0]!.ok) return;
    try {
      await revisar(db, res);
    } finally {
      await sql`SELECT pg_advisory_unlock(735002)`.execute(c);
    }
  });
  return res;
}

async function revisar(db: Db, res: { generadas: number; proximas: number; atrasadas: number }) {
  res.generadas = (await db.transaction().execute((trx) => generarOrdenes(trx))).length;
  const pendientes = await db.selectFrom('orden_trabajo as o').innerJoin('maquina as m', 'm.id', 'o.maquina_id').leftJoin('plan_preventivo as p', 'p.id', 'o.plan_id')
    .select(['o.id', 'o.codigo', 'o.titulo', 'o.maquina_id', 'o.responsable_id', 'o.especialidad_id', 'o.fecha_programada', 'o.aviso_proximo_en', 'o.aviso_atraso_en', 'm.nombre as maquina',
      sql<number>`(o.fecha_programada - sigi_hoy_maquina(o.maquina_id))`.as('dias'), sql<number>`coalesce(p.aviso_dias, 3)`.as('aviso_dias')])
    .where('o.estado', '=', 'PROGRAMADA')
    .where((eb) => eb.or([eb('o.aviso_proximo_en', 'is', null), eb('o.aviso_atraso_en', 'is', null)])).limit(500).execute();
  for (const o of pendientes) {
    const atrasada = o.dias < 0;
    if (atrasada ? o.aviso_atraso_en : (o.aviso_proximo_en || o.dias > o.aviso_dias)) continue;
    await db.transaction().execute(async (trx) => {
      await crearNotificacion(trx, {
        tipo: atrasada ? 'PREVENTIVO_ATRASADO' : 'PREVENTIVO_PROXIMO', ordenId: o.id, maquinaId: o.maquina_id, prioridad: atrasada ? 'ALTA' : 'MEDIA',
        titulo: `${atrasada ? 'Mantenimiento atrasado' : 'Mantenimiento próximo'} · ${o.maquina} · ${o.codigo}`,
        cuerpo: atrasada ? `${o.titulo}: estaba programado para el ${o.fecha_programada} (${-o.dias} día(s) de atraso).`
          : `${o.titulo}: programado para el ${o.fecha_programada}${o.dias === 0 ? ' (hoy)' : ` (en ${o.dias} día(s))`}.`,
        destinatarios: await destinatariosOrden(trx, o),
      });
      await trx.updateTable('orden_trabajo').set(atrasada ? { aviso_atraso_en: sql`clock_timestamp()` as never, aviso_proximo_en: o.aviso_proximo_en ?? (sql`clock_timestamp()` as never) }
        : { aviso_proximo_en: sql`clock_timestamp()` as never }).where('id', '=', o.id).execute();
    });
    if (atrasada) res.atrasadas += 1; else res.proximas += 1;
  }
}
