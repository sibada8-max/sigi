import { sql } from 'kysely';
import type { Db, Trx } from '../../core/db';
import { crearNotificacion, prevencionistasDestino, type MotivoDestino } from '../notificaciones/servicio';
import { tecnicosTurnoBloqueo } from './candados';

/**
 * Bloqueo pedido al técnico de turno (v0.16.0, pedido de Luis Sibada, 2026-12-19).
 * Cuando la contratista (o un ejecutor de día) pide el bloqueo, el técnico eléctrico o mecánico de turno que solo bloquea
 * recibe quién lo pide, para qué trabajo y qué equipos debe bloquear; él registra solo los números de candado.
 */

export type Especialidad = 'ELEC' | 'MEC';
export const NOMBRE_ESPECIALIDAD: Record<Especialidad, string> = { ELEC: 'eléctrico', MEC: 'mecánico' };

export interface PuntoABloquear {
  id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string;
  especialidad: Especialidad; obligatorio: boolean; candado: string | null; registrado_por: string | null;
}

/**
 * Equipos (bombas, válvulas, interruptores: puntos de aislamiento) que hay que bloquear para la orden, un candado por cada
 * uno. Luis Sibada, 2026-12-19: la cantidad de candados la define el procedimiento del prevencionista; si aún no hay
 * procedimiento con equipos, el técnico de turno indica qué bloquea y prevención lo revisa al autorizar. En ese caso se
 * ofrecen como sugerencia los puntos de la ficha de la máquina (no obligatorios) y el técnico puede agregar otros.
 */
export async function puntosABloquear(db: Db | Trx, ordenId: string, permisoId?: string | null): Promise<{ origen: 'PROCEDIMIENTO' | 'TECNICO'; puntos: PuntoABloquear[] }> {
  const registro = permisoId
    ? sql<string | null>`(SELECT b.candado FROM loto_punto_bloqueo b WHERE b.permiso_loto_id = ${permisoId}::uuid AND b.punto_id = pa.id)`
    : sql<string | null>`NULL::text`;
  const quien = permisoId
    ? sql<string | null>`(SELECT u.nombres || ' ' || u.apellidos FROM loto_punto_bloqueo b JOIN usuario u ON u.id = b.registrado_por WHERE b.permiso_loto_id = ${permisoId}::uuid AND b.punto_id = pa.id)`
    : sql<string | null>`NULL::text`;
  const delProcedimiento = await db.selectFrom('orden_trabajo as o')
    .innerJoin('procedimiento_trabajo as pr', (j) => j.onRef('pr.familia_id', '=', 'o.procedimiento_familia_id').on('pr.estado', '=', 'VIGENTE'))
    .innerJoin('procedimiento_punto as pp', 'pp.procedimiento_id', 'pr.id')
    .innerJoin('punto_aislamiento as pa', (j) => j.onRef('pa.id', '=', 'pp.punto_id').onRef('pa.maquina_id', '=', 'o.maquina_id').on('pa.activo', '=', true))
    .select(['pa.id', 'pa.codigo', 'pa.tipo_energia', 'pa.descripcion', 'pa.ubicacion', 'pa.dispositivo',
      sql<Especialidad>`sigi_especialidad_energia(pa.tipo_energia)`.as('especialidad'), sql<boolean>`true`.as('obligatorio'),
      registro.as('candado'), quien.as('registrado_por')])
    .where('o.id', '=', ordenId).orderBy('pa.orden').orderBy('pa.codigo').execute();
  if (delProcedimiento.length) return { origen: 'PROCEDIMIENTO', puntos: delProcedimiento };
  const ficha = await db.selectFrom('orden_trabajo as o').innerJoin('punto_aislamiento as pa', 'pa.maquina_id', 'o.maquina_id')
    .select(['pa.id', 'pa.codigo', 'pa.tipo_energia', 'pa.descripcion', 'pa.ubicacion', 'pa.dispositivo',
      sql<Especialidad>`sigi_especialidad_energia(pa.tipo_energia)`.as('especialidad'), sql<boolean>`false`.as('obligatorio'),
      registro.as('candado'), quien.as('registrado_por')])
    .where('o.id', '=', ordenId).where('pa.activo', '=', true).orderBy('pa.orden').orderBy('pa.codigo').execute();
  return { origen: 'TECNICO', puntos: ficha };
}

/** Una línea por punto: "E-01 Interruptor principal · Tablero TG-1 (candado y tarjeta)". */
export const textoPunto = (p: Pick<PuntoABloquear, 'codigo' | 'descripcion' | 'ubicacion' | 'dispositivo'>) =>
  `${p.codigo} ${p.descripcion}${p.ubicacion ? ` · ${p.ubicacion}` : ''}${p.dispositivo ? ` (${p.dispositivo})` : ''}`;

/** Quién pide el bloqueo y para qué trabajo: la contratista (responsable y empresa) o quien lo pidió en la planta. */
export async function solicitanteBloqueo(db: Db | Trx, ordenId: string) {
  const o = await db.selectFrom('orden_trabajo as o').innerJoin('maquina as m', 'm.id', 'o.maquina_id')
    .select(['o.id', 'o.codigo', 'o.titulo', 'o.tipo', 'o.maquina_id', 'o.responsable_id', 'm.nombre as maquina', 'm.ubicacion'])
    .where('o.id', '=', ordenId).executeTakeFirstOrThrow();
  const ctr = o.tipo === 'CONTRATISTA'
    ? await db.selectFrom('trabajo_contratista as t').innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id').innerJoin('trabajador_contratista as r', 'r.id', 't.responsable_id')
      .select(['t.codigo', 't.ubicacion', 't.bloqueo_solicitado_en', 'e.razon_social as empresa', 'r.rut', sql<string>`r.nombres || ' ' || r.apellidos`.as('responsable'),
        sql<number>`(SELECT count(*)::int FROM trabajo_contratista_trabajador x WHERE x.trabajo_id = t.id)`.as('personas')])
      .where('t.orden_id', '=', ordenId).executeTakeFirst()
    : undefined;
  if (ctr) {
    return { ...o, quien: `${ctr.responsable} (${ctr.empresa})`, empresa: ctr.empresa, contratista: ctr, pedido_en: ctr.bloqueo_solicitado_en,
      ubicacion_trabajo: ctr.ubicacion ?? o.ubicacion };
  }
  const p = await db.selectFrom('permiso_loto as p').innerJoin('usuario as u', 'u.id', 'p.iniciado_por')
    .select(['p.iniciado_en', sql<string>`u.nombres || ' ' || u.apellidos`.as('nombre')])
    .where((eb) => eb.or([eb('p.orden_id', '=', ordenId), eb('p.id', 'in', eb.selectFrom('permiso_loto_orden').select('permiso_loto_id').where('orden_id', '=', ordenId))]))
    .where('p.retiro_declarado_en', 'is', null).orderBy('p.iniciado_en', 'desc').executeTakeFirst();
  return { ...o, quien: p?.nombre ?? null, empresa: null, contratista: null, pedido_en: p?.iniciado_en ?? null, ubicacion_trabajo: o.ubicacion };
}

/**
 * Avisa a cada técnico de turno lo que le toca: quién pide, para qué trabajo y qué equipos de SU especialidad bloquear
 * (eléctrica → eléctrico de turno; neumática, hidráulica, mecánica y demás → mecánico de turno).
 */
export async function avisarBloqueoPedido(trx: Trx, ordenId: string, opciones: { quien: string; excluir?: string[]; trabajoContratistaId?: string; extra?: { usuarioId: string; motivo: MotivoDestino }[] }) {
  const s = await solicitanteBloqueo(trx, ordenId);
  const { puntos, origen } = await puntosABloquear(trx, ordenId);
  const turno = (await tecnicosTurnoBloqueo(trx, s.maquina_id)).filter((x) => !opciones.excluir?.includes(x));
  const esp = turno.length
    ? await trx.selectFrom('usuario as u').innerJoin('especialidad as e', 'e.id', 'u.especialidad_id').select(['u.id', 'e.codigo']).where('u.id', 'in', turno).execute()
    : [];
  const avisados: string[] = [];
  if (origen === 'TECNICO') {
    // Sin procedimiento con equipos: el técnico de turno indica qué bloquea y prevención lo revisa al autorizar.
    const prev = await prevencionistasDestino(trx, s.maquina_id);
    await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'MEDIA',
      titulo: `Bloqueo sin procedimiento con equipos · ${s.maquina} · ${s.codigo}`,
      cuerpo: `${opciones.quien} pidió el bloqueo para "${s.titulo}". No hay procedimiento con los equipos a bloquear: el técnico de turno indicará qué bloquea (un candado por equipo) y usted lo revisa en terreno al autorizar. Para los próximos trabajos, cargue los equipos en el procedimiento (tarea tipo).`,
      destinatarios: prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
    for (const codigo of ['ELEC', 'MEC'] as const) {
      const ids = esp.filter((x) => x.codigo === codigo).map((x) => x.id);
      if (!ids.length) continue;
      const sugeridos = puntos.filter((p) => p.especialidad === codigo);
      await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'ALTA', requiereReconocimiento: true,
        titulo: `Bloqueo pedido por ${opciones.quien} · ${s.maquina} · ${s.codigo}`,
        cuerpo: `Solicita: ${opciones.quien}. Trabajo: "${s.titulo}" (${s.codigo}${s.contratista ? ` · ${s.contratista.codigo}` : ''})${s.ubicacion_trabajo ? ` en ${s.ubicacion_trabajo}` : ''}. No hay procedimiento con los equipos a bloquear: usted indica en SIGI qué equipos bloquea, con un candado por cada uno.${sugeridos.length ? ` Ficha de la máquina: ${sugeridos.map(textoPunto).join('; ')}.` : ''}`,
        destinatarios: ids.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })) });
      avisados.push(...ids);
    }
  }
  for (const codigo of ['ELEC', 'MEC'] as const) {
    if (origen !== 'PROCEDIMIENTO') break;
    const ids = esp.filter((x) => x.codigo === codigo).map((x) => x.id);
    const mios = puntos.filter((p) => p.especialidad === codigo);
    // Solo se avisa a la especialidad que tiene equipos que bloquear.
    if (!ids.length || !mios.length) continue;
    const equipos = `Bloquee (un candado por equipo): ${mios.map(textoPunto).join('; ')}.`;
    await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'ALTA', requiereReconocimiento: true,
      titulo: `Bloqueo pedido por ${opciones.quien} · ${s.maquina} · ${s.codigo}`,
      cuerpo: `Solicita: ${opciones.quien}. Trabajo: "${s.titulo}" (${s.codigo}${s.contratista ? ` · ${s.contratista.codigo}` : ''})${s.ubicacion_trabajo ? ` en ${s.ubicacion_trabajo}` : ''}. ${equipos} Usted solo registra el número de candado de cada uno en SIGI.`,
      destinatarios: ids.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })) });
    avisados.push(...ids);
  }
  if (opciones.extra?.length) {
    await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'ALTA',
      titulo: `Bloqueo pedido por ${opciones.quien} · ${s.maquina} · ${s.codigo}`,
      cuerpo: `${opciones.quien} pidió el bloqueo para "${s.titulo}". Se avisó a ${avisados.length} técnico(s) de turno con los equipos a bloquear.`,
      destinatarios: opciones.extra.filter((x) => !avisados.includes(x.usuarioId)) });
  }
  return avisados;
}
