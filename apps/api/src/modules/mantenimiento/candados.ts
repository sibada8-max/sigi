import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaAprobarRetiro, esquemaBloqueoPunto, esquemaCandadoPersonal, esquemaEjecutarRetiro, esquemaMotivo, esquemaRetiroPropio, esquemaSolicitarRetiro } from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { verificarCredencial } from '../../core/credencial';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { crearNotificacion, prevencionistasDestino, publicarAviso, supervisoresDestino } from '../notificaciones/servicio';
import { puntosABloquear } from './bloqueo-pedido';

const idParam = z.object({ id: z.string().uuid() });
const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;
type Permiso = { id: string; codigo: string; maquina_id: string; solicitud_id: string | null; orden_id: string | null; iniciado_por: string;
  terminado_en: Date | null; firmado_en: Date | null; retiro_declarado_en: Date | null; grupal?: boolean; exige_supervisor?: boolean; modo?: string; caja_departamental?: string | null };

/** Quienes trabajan bajo el permiso: técnicos de la intervención, o responsable, ejecutores e iniciador de la orden. */
export async function trabajadoresPermiso(trx: Trx | Db, p: Pick<Permiso, 'solicitud_id' | 'orden_id' | 'iniciado_por'> & { id?: string }): Promise<Set<string>> {
  // En el bloqueo grupal quien lo pide (por ejemplo, el supervisor que organiza la carta Gantt) no trabaja por eso bajo el permiso.
  // Lo mismo cuando pide los bloqueos por trabajo desde la carta Gantt (v0.17.0): el permiso queda con programa_id.
  const desdePrograma = p.orden_id && p.id
    ? !!(await trx.selectFrom('permiso_loto').select('programa_id').where('id', '=', p.id).executeTakeFirst())?.programa_id : false;
  const ids = new Set<string>((p.solicitud_id || p.orden_id) && !desdePrograma ? [p.iniciado_por] : []);
  if (p.solicitud_id) {
    for (const t of await trx.selectFrom('intervencion').select('tecnico_id').where('solicitud_id', '=', p.solicitud_id).where('reemplazada_en', 'is', null).execute()) ids.add(t.tecnico_id);
  }
  for (const oid of await ordenesPermiso(trx, p)) {
    const o = await trx.selectFrom('orden_trabajo').select('responsable_id').where('id', '=', oid).executeTakeFirst();
    if (o?.responsable_id) ids.add(o.responsable_id);
    for (const e of await trx.selectFrom('orden_ejecutor').select('usuario_id').where('orden_id', '=', oid).execute()) ids.add(e.usuario_id);
  }
  // Los técnicos de turno que bloquearon puntos también trabajan bajo el permiso.
  if (p.id) for (const b of await trx.selectFrom('loto_punto_bloqueo').select('registrado_por').distinct().where('permiso_loto_id', '=', p.id).execute()) ids.add(b.registrado_por);
  return ids;
}

/** Órdenes que cubre el permiso: la propia o las del bloqueo grupal. */
export async function ordenesPermiso(trx: Trx | Db, p: { id?: string; orden_id: string | null }): Promise<string[]> {
  if (p.orden_id) return [p.orden_id];
  if (!p.id) return [];
  return (await trx.selectFrom('permiso_loto_orden').select('orden_id').where('permiso_loto_id', '=', p.id).execute()).map((x) => x.orden_id);
}

/** Técnico de turno: atiende fallas y ejecuta bloqueos (decisión de Luis Sibada: los bloqueos los hacen el eléctrico y el mecánico de turno). */
export const esTecnicoTurno = (u: UsuarioSesion) => u.permisos.has('solicitud.atender') && u.permisos.has('loto.ejecutar') && !u.permisos.has('loto.candado_supervisor');

/** Especialidades de turno que deben bloquear la máquina: según la energía de sus puntos (eléctrica → ELEC; resto → MEC). Sin ficha, ambas. */
export async function especialidadesBloqueo(trx: Trx | Db, maquinaId: string): Promise<string[]> {
  const r = await trx.selectFrom('punto_aislamiento').select(sql<string>`sigi_especialidad_energia(tipo_energia)`.as('c')).distinct()
    .where('maquina_id', '=', maquinaId).where('activo', '=', true).execute();
  return r.length ? r.map((x) => x.c).sort() : ['ELEC', 'MEC'];
}

/** Técnicos de turno (en su turno ahora) de las especialidades que deben bloquear la máquina. */
export async function tecnicosTurnoBloqueo(trx: Trx | Db, maquinaId: string): Promise<string[]> {
  const esp = await especialidadesBloqueo(trx, maquinaId);
  const r = await sql<{ id: string }>`
    SELECT DISTINCT u.id FROM usuario u JOIN especialidad e ON e.id = u.especialidad_id JOIN usuario_alcance ua ON ua.usuario_id = u.id
     WHERE u.activo AND e.codigo = ANY(${esp}::text[]) AND sigi_tiene_permiso(u.id, 'solicitud.atender') AND sigi_tiene_permiso(u.id, 'loto.ejecutar') AND NOT sigi_tiene_permiso(u.id, 'loto.candado_supervisor')
       AND sigi_alcance_vigente(u.id, ${maquinaId}::uuid) AND (ua.turno_id IS NULL OR ua.turno_id = sigi_turno_vigente(ua.planta_id))`.execute(trx);
  return r.rows.map((x) => x.id);
}

/**
 * Cierre del permiso de órdenes: cuando no queda ningún candado puesto y ninguna orden cubierta sigue abierta.
 * Lo dispara la última acción (orden terminada o candado retirado). Devuelve si se cerró.
 */
export async function cerrarPermisoSiCorresponde(trx: Trx, p: Permiso, usuarioId: string, ip: string): Promise<boolean> {
  if (p.retiro_declarado_en || !p.firmado_en) return false;
  const activos = await trx.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', p.id).where('retirado_en', 'is', null).executeTakeFirst();
  if (activos) return false;
  if (p.solicitud_id) {
    // Falla: se cierra cuando todos los técnicos finalizaron su parte.
    const abierta = await trx.selectFrom('intervencion').select('id').where('solicitud_id', '=', p.solicitud_id).where('reemplazada_en', 'is', null)
      .where('finalizada_en', 'is', null).executeTakeFirst();
    if (abierta) return false;
  }
  const ordenes = p.solicitud_id ? [] : await ordenesPermiso(trx, p);
  const abiertas = ordenes.length ? await trx.selectFrom('orden_trabajo').select('id').where('id', 'in', ordenes)
    .where('estado', 'in', ['PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION']).executeTakeFirst() : undefined;
  if (abiertas) return false;
  await trx.updateTable('permiso_loto').set({ retiro_declarado_por: usuarioId, retiro_declarado_en: sql`clock_timestamp()` as never }).where('id', '=', p.id).execute();
  await registrarEvento(trx, { tipo: 'LOTO_RETIRO_DECLARADO', usuarioId, entidad: 'permiso_loto', entidadId: p.id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
    observaciones: `Permiso ${p.codigo} cerrado: sin candados en la caja y trabajos terminados`, datos: { ordenes }, ip });
  return true;
}

/** Registra el candado personal de un trabajador (uno activo por persona y permiso). */
export async function ponerCandado(trx: Trx, p: Permiso, usuarioId: string, candado: string, ip: string, tipo: 'PERSONAL' | 'SUPERVISOR' = 'PERSONAL') {
  const ya = await trx.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', p.id).where('usuario_id', '=', usuarioId)
    .where('retirado_en', 'is', null).executeTakeFirst();
  if (ya) return ya.id;
  const c = await trx.insertInto('loto_candado_personal').values({ permiso_loto_id: p.id, usuario_id: usuarioId, candado, tipo }).returning('id').executeTakeFirstOrThrow();
  await registrarEvento(trx, { tipo: tipo === 'SUPERVISOR' ? 'LOTO_CANDADO_SUPERVISOR_COLOCADO' : 'LOTO_CANDADO_PERSONAL_COLOCADO', usuarioId, entidad: 'loto_candado_personal',
    entidadId: c.id, solicitudId: p.solicitud_id, maquinaId: p.maquina_id, observaciones: `Candado ${candado} en ${p.codigo}`, datos: { permiso: p.id, orden: p.orden_id }, ip });
  return c.id;
}

/** Declaración del propio trabajador: retiró su candado personal. Devuelve si tenía uno puesto. */
export async function retirarCandadoPropio(trx: Trx, p: Permiso, usuarioId: string, ip: string): Promise<boolean> {
  const c = await trx.selectFrom('loto_candado_personal').select(['id', 'candado', 'tipo']).where('permiso_loto_id', '=', p.id).where('usuario_id', '=', usuarioId)
    .where('retirado_en', 'is', null).forUpdate().executeTakeFirst();
  if (!c) return false;
  if (c.tipo === 'SUPERVISOR') {
    const quedan = await trx.selectFrom('loto_candado_personal as k').leftJoin('usuario as u', 'u.id', 'k.usuario_id').leftJoin('trabajador_contratista as w', 'w.id', 'k.trabajador_contratista_id')
      .select(sql<string>`coalesce(u.nombres || ' ' || u.apellidos, w.nombres || ' ' || w.apellidos || ' (contratista)')`.as('n'))
      .where('k.permiso_loto_id', '=', p.id).where('k.tipo', '=', 'PERSONAL').where('k.retirado_en', 'is', null).execute();
    if (quedan.length) throw new ErrorSigi(409, 'SUPERVISOR_ULTIMO', `El candado del supervisor es el último en salir. Aún tienen su candado: ${quedan.map((x) => x.n).join(', ')}`);
  }
  await trx.updateTable('loto_candado_personal').set({ retirado_en: sql`clock_timestamp()` as never, retiro_modo: 'PROPIO' }).where('id', '=', c.id).execute();
  await registrarEvento(trx, { tipo: 'LOTO_CANDADO_PERSONAL_RETIRADO', usuarioId, entidad: 'loto_candado_personal', entidadId: c.id, solicitudId: p.solicitud_id,
    maquinaId: p.maquina_id, observaciones: `Candado ${c.candado} retirado por su dueño (${p.codigo})`, datos: { permiso: p.id, orden: p.orden_id }, ip });
  return true;
}

/** Antes de cerrar el trabajo: no debe quedar ningún candado personal puesto. */
export async function exigirSinCandados(trx: Trx, permisoId: string, soloDe?: string[]) {
  const r = await trx.selectFrom('loto_candado_personal as c').leftJoin('usuario as u', 'u.id', 'c.usuario_id').leftJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id')
    .select(sql<string>`coalesce(u.nombres || ' ' || u.apellidos, w.nombres || ' ' || w.apellidos || ' (contratista)')`.as('n')).where('c.permiso_loto_id', '=', permisoId).where('c.retirado_en', 'is', null).where('c.tipo', '=', 'PERSONAL')
    .$if(!!soloDe, (q) => q.where('c.usuario_id', 'in', soloDe!.length ? soloDe! : ['00000000-0000-0000-0000-000000000000'])).execute();
  if (r.length) {
    throw new ErrorSigi(409, 'CANDADOS_ACTIVOS', `Aún tienen su candado personal puesto: ${r.map((x) => x.n).join(', ')}. Cada uno debe declarar su retiro; si no es posible, solicite el retiro excepcional.`);
  }
}

/**
 * Caja lista para la firma de prevención: bloqueos terminados, sin firma, y en las argollas todos los candados que exigen los
 * triggers de firma (el del supervisor en órdenes y el de cada persona contratista del trabajo). Desde v0.17.3 no se exige un
 * candado personal de planta: para firmar basta el bloqueo del técnico de turno (Luis Sibada, 2026-12-19).
 * Luis Sibada (2026-12-19): cuando el supervisor pone su candado no había cómo avisar a prevención que todo quedó listo.
 */
export async function estadoCaja(trx: Trx | Db, permisoId: string): Promise<{ lista: boolean; faltan: string[]; avisada_en: Date | null }> {
  const p = await trx.selectFrom('permiso_loto').select(['id', 'codigo', 'orden_id', 'solicitud_id', 'terminado_en', 'firmado_en', 'retiro_declarado_en', 'exige_supervisor'])
    .where('id', '=', permisoId).executeTakeFirstOrThrow();
  if (!p.terminado_en || p.firmado_en || p.retiro_declarado_en) return { lista: false, faltan: [], avisada_en: null };
  const activos = await trx.selectFrom('loto_candado_personal').select(['tipo', 'trabajador_contratista_id']).where('permiso_loto_id', '=', p.id).where('retirado_en', 'is', null).execute();
  const faltan: string[] = [];
  if (p.exige_supervisor && !p.solicitud_id && !activos.some((c) => c.tipo === 'SUPERVISOR')) faltan.push('el candado del supervisor');
  const ordenes = await ordenesPermiso(trx, p);
  if (ordenes.length) {
    const puestos = new Set(activos.map((c) => c.trabajador_contratista_id).filter(Boolean));
    const w = await trx.selectFrom('trabajo_contratista as t').innerJoin('trabajo_contratista_trabajador as x', 'x.trabajo_id', 't.id').innerJoin('trabajador_contratista as w', 'w.id', 'x.trabajador_id')
      .select(['w.id', sql<string>`w.nombres || ' ' || w.apellidos`.as('n')]).where('t.orden_id', 'in', ordenes).where('t.estado', 'not in', ['ANULADO', 'CERRADO']).execute();
    for (const x of w) if (!puestos.has(x.id)) faltan.push(`el candado personal de ${x.n} (contratista)`);
  }
  const aviso = await trx.selectFrom('notificacion').select('creada_en').where('tipo', '=', 'BLOQUEOS_TERMINADOS').where('titulo', 'like', `Todo listo para firmar · %${p.codigo}`)
    .where('creada_en', '>=', p.terminado_en).orderBy('creada_en', 'desc').executeTakeFirst();
  return { lista: faltan.length === 0, faltan, avisada_en: aviso?.creada_en ?? null };
}

/**
 * Avisa a prevención que la caja está completa y puede revisar en terreno y firmar (y, en contratistas, autorizar el permiso de trabajo).
 * Automático: solo la primera vez que queda lista. Manual (botón "Avisar a prevención"): cada vez que se pide.
 */
export async function avisarCajaLista(trx: Trx, permisoId: string, usuarioId: string | null, opciones: { manual?: string } = {}): Promise<boolean> {
  const e = await estadoCaja(trx, permisoId);
  if (!e.lista || (e.avisada_en && !opciones.manual)) return false;
  const p = await trx.selectFrom('permiso_loto as p').innerJoin('maquina as m', 'm.id', 'p.maquina_id')
    .select(['p.id', 'p.codigo', 'p.maquina_id', 'p.orden_id', 'p.solicitud_id', 'p.en_camino_por', 'p.caja_departamental', 'm.nombre as maquina']).where('p.id', '=', permisoId).executeTakeFirstOrThrow();
  const ordenes = await ordenesPermiso(trx, p);
  const ctr = ordenes.length ? await trx.selectFrom('trabajo_contratista as t').innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id').leftJoin('permiso_trabajo as pt', 'pt.id', 't.permiso_trabajo_id')
    .select(['t.id', 't.orden_id', 'e.razon_social as empresa', 'pt.id as permiso_id', 'pt.codigo as permiso_codigo']).where('t.orden_id', 'in', ordenes).executeTakeFirst() : undefined;
  const candados = await trx.selectFrom('loto_candado_personal as c').leftJoin('usuario as u', 'u.id', 'c.usuario_id').leftJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id')
    .select(['c.candado', 'c.tipo', sql<string>`coalesce(u.nombres || ' ' || u.apellidos, w.nombres || ' ' || w.apellidos)`.as('n')])
    .where('c.permiso_loto_id', '=', p.id).where('c.retirado_en', 'is', null).orderBy('c.colocado_en').execute();
  const lista = candados.map((c) => `${c.n}${c.tipo === 'SUPERVISOR' ? ' (supervisor)' : ''}: ${c.candado}`).join('; ');
  const dest = p.en_camino_por ? [p.en_camino_por] : await prevencionistasDestino(trx, p.maquina_id);
  await crearNotificacion(trx, { tipo: 'BLOQUEOS_TERMINADOS', ordenId: ordenes[0] ?? undefined, solicitudId: p.solicitud_id ?? undefined, maquinaId: p.maquina_id, prioridad: 'ALTA',
    requiereReconocimiento: true, trabajoContratistaId: ctr?.id, permisoTrabajoId: ctr?.permiso_id ?? undefined,
    titulo: `Todo listo para firmar · ${p.maquina} · ${p.codigo}`,
    cuerpo: `${opciones.manual ? `${opciones.manual} avisa: ` : ''}bloqueos terminados con las llaves en la caja departamental${p.caja_departamental ? ` ${p.caja_departamental}` : ''} y en las argollas están todos los candados (${lista}). `
      + (ctr ? `Revise en terreno, autorice el permiso de trabajo${ctr.permiso_codigo ? ` ${ctr.permiso_codigo}` : ''} y firme el LOTO para que ${ctr.empresa} inicie.` : 'Revise en terreno y firme el LOTO para que inicie el trabajo.'),
    destinatarios: dest.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
  await registrarEvento(trx, { tipo: 'LOTO_CAJA_LISTA', usuarioId, entidad: 'permiso_loto', entidadId: p.id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
    observaciones: `Aviso a prevención: caja completa (${lista})${opciones.manual ? `, enviado por ${opciones.manual}` : ''}`, datos: { manual: !!opciones.manual } });
  return true;
}

/** Antes de declarar terminados los bloqueos: con ficha obligatoria, todos los puntos activos bloqueados. Devuelve advertencias. */
export async function revisarPuntos(trx: Trx, p: Permiso): Promise<string | null> {
  const f = await trx.selectFrom('maquina_ficha_loto').select('obligatoria').where('maquina_id', '=', p.maquina_id).executeTakeFirst();
  const faltan = await trx.selectFrom('punto_aislamiento as pa').select(['pa.codigo']).where('pa.maquina_id', '=', p.maquina_id).where('pa.activo', '=', true)
    .where(({ not, exists, selectFrom }) => not(exists(selectFrom('loto_punto_bloqueo as b').select('b.punto_id').whereRef('b.punto_id', '=', 'pa.id').where('b.permiso_loto_id', '=', p.id))))
    .orderBy('pa.orden').execute();
  const total = await trx.selectFrom('punto_aislamiento').select(sql<number>`count(*)::int`.as('n')).where('maquina_id', '=', p.maquina_id).where('activo', '=', true).executeTakeFirstOrThrow();
  // Puntos que manda bloquear el procedimiento (tarea tipo de prevención) de las órdenes cubiertas: siempre obligatorios.
  const exigidos = (await sql<{ codigo: string }>`
    SELECT DISTINCT pa.codigo, pa.orden FROM orden_trabajo o
      JOIN procedimiento_trabajo pr ON pr.familia_id = o.procedimiento_familia_id AND pr.estado = 'VIGENTE'
      JOIN procedimiento_punto pp ON pp.procedimiento_id = pr.id
      JOIN punto_aislamiento pa ON pa.id = pp.punto_id AND pa.activo AND pa.maquina_id = ${p.maquina_id}
     WHERE (o.id = ${p.orden_id ?? null}::uuid OR o.id IN (SELECT orden_id FROM permiso_loto_orden WHERE permiso_loto_id = ${p.id}))
       AND NOT EXISTS (SELECT 1 FROM loto_punto_bloqueo b WHERE b.permiso_loto_id = ${p.id} AND b.punto_id = pa.id)
     ORDER BY pa.orden`.execute(trx)).rows;
  if (exigidos.length) {
    throw new ErrorSigi(409, 'PUNTOS_PENDIENTES', `El procedimiento de prevención exige bloquear ${exigidos.map((x) => x.codigo).join(', ')}`);
  }
  // Trabajo de una orden (v0.17.0, Luis Sibada): se bloquea solo el entorno del trabajo. Con procedimiento, sus equipos;
  // sin él, los puntos de la parte de la máquina que se interviene (obligatorios con ficha obligatoria) y lo que decida el
  // técnico de turno. Las demás partes (moldeadora, secador, stacker...) no se bloquean ni se advierten.
  if (p.orden_id && !p.grupal) {
    const { origen, puntos, partes } = await puntosABloquear(trx, p.orden_id, p.id);
    if (origen === 'PROCEDIMIENTO') return null;
    const pendientes = puntos.filter((x) => x.obligatorio && !x.candado);
    if (pendientes.length) {
      throw new ErrorSigi(409, 'PUNTOS_PENDIENTES', `La ficha de la máquina es obligatoria: falta registrar el bloqueo de ${pendientes.map((x) => x.codigo).join(', ')} (${partes.join(' y ')})`);
    }
    if (!total.n) return 'La máquina no tiene ficha de puntos de aislamiento: el bloqueo se registró sin puntos.';
    const sinParte = puntos.filter((x) => x.de_la_parte && !x.candado);
    if (sinParte.length) return `Sin procedimiento con equipos: el técnico de turno decidió qué bloquear (no bloqueó ${sinParte.map((x) => x.codigo).join(', ')} de ${partes.join(' y ')}); prevención lo revisa en terreno.`;
    return partes.length ? null : 'Sin procedimiento con equipos ni parte de la máquina reconocida: el técnico de turno decidió qué bloquear; prevención lo revisa en terreno.';
  }
  if (f?.obligatoria && faltan.length) {
    throw new ErrorSigi(409, 'PUNTOS_PENDIENTES', `La ficha de la máquina es obligatoria: falta registrar el bloqueo de ${faltan.map((x) => x.codigo).join(', ')}`);
  }
  if (!total.n) return 'La máquina no tiene ficha de puntos de aislamiento: el bloqueo se registró sin puntos.';
  if (faltan.length) return `No se registró el bloqueo de los puntos ${faltan.map((x) => x.codigo).join(', ')} de la ficha.`;
  return null;
}

/**
 * Candados personales, bloqueo por punto y retiro excepcional (etapa 5, decisiones aprobadas por Luis Sibada).
 * Rutas por permiso LOTO: sirven igual para fallas (solicitudes) y órdenes de trabajo.
 */
export const rutasCandados: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const verLoto = exigirPermiso('loto.ver', 'loto.autorizar', 'loto.ejecutar', 'solicitud.atender', 'orden.ejecutar', 'supervision.panel');
  const gestionaRetiro = exigirPermiso('loto.retiro.aprobar_prevencion', 'loto.retiro.aprobar_supervision');

  async function permisoVisible(trx: Trx | Db, u: UsuarioSesion, id: string, bloquear = false): Promise<Permiso> {
    let q = trx.selectFrom('permiso_loto').select(['id', 'codigo', 'maquina_id', 'solicitud_id', 'orden_id', 'iniciado_por', 'terminado_en', 'firmado_en', 'retiro_declarado_en', 'grupal', 'exige_supervisor', 'modo', 'caja_departamental'])
      .where('id', '=', id);
    if (bloquear) q = q.forUpdate();
    const p = await q.executeTakeFirst();
    if (!p || !(await consultaMaquinas(trx, u, true).where('m.id', '=', p.maquina_id).executeTakeFirst())) throw noEncontrado('Permiso LOTO');
    return p;
  }
  const aviso = async (trx: Trx, p: Permiso) => {
    if (p.solicitud_id) return publicarAviso(trx, { t: 'solicitud', id: p.solicitud_id });
    for (const o of await ordenesPermiso(trx, p)) await publicarAviso(trx, { t: 'orden', id: o });
  };

  /** Detalle del bloqueo: puntos de la ficha con su registro, candados personales y retiros excepcionales. */
  app.get('/loto/:id/candados', { preHandler: verLoto }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const p = await permisoVisible(db, u, id);
    const [ficha, puntos, candados, retiros, trabajadores] = await Promise.all([
      db.selectFrom('maquina_ficha_loto').select(['energias', 'otras_energias', 'obligatoria', 'revisada_en']).where('maquina_id', '=', p.maquina_id).executeTakeFirst(),
      db.selectFrom('punto_aislamiento as pa').leftJoin('loto_punto_bloqueo as b', (j) => j.onRef('b.punto_id', '=', 'pa.id').on('b.permiso_loto_id', '=', id))
        .leftJoin('usuario as ub', 'ub.id', 'b.registrado_por')
        .select(['pa.id', 'pa.codigo', 'pa.orden', sql<string>`sigi_especialidad_energia(pa.tipo_energia)`.as('especialidad_requerida'), 'pa.descripcion', 'pa.ubicacion', 'pa.tipo_energia', 'pa.dispositivo', 'pa.instrucciones', 'pa.metodo_verificacion', 'pa.foto_id',
          'b.candado', 'b.verificacion', 'b.foto_id as bloqueo_foto_id', 'b.registrado_en', sql<string | null>`ub.nombres || ' ' || ub.apellidos`.as('registrado_por'),
          // Lo manda bloquear el procedimiento (tarea tipo) de alguna orden cubierta por este bloqueo.
          sql<boolean>`EXISTS (SELECT 1 FROM orden_trabajo o JOIN procedimiento_trabajo pr ON pr.familia_id = o.procedimiento_familia_id AND pr.estado = 'VIGENTE'
            JOIN procedimiento_punto pp ON pp.procedimiento_id = pr.id AND pp.punto_id = pa.id
            WHERE o.id = ${p.orden_id ?? null}::uuid OR o.id IN (SELECT orden_id FROM permiso_loto_orden WHERE permiso_loto_id = ${id}))`.as('exigido_procedimiento')])
        .where('pa.maquina_id', '=', p.maquina_id).where((w) => w.or([w('pa.activo', '=', true), w('b.punto_id', 'is not', null)])).orderBy('pa.orden').orderBy('pa.codigo').execute(),
      db.selectFrom('loto_candado_personal as c').leftJoin('usuario as uc', 'uc.id', 'c.usuario_id').leftJoin('especialidad as es', 'es.id', 'uc.especialidad_id')
        .leftJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id').leftJoin('empresa_contratista as ec', 'ec.id', 'w.empresa_id')
        .select(['c.id', 'c.usuario_id', 'c.trabajador_contratista_id', 'c.candado', 'c.tipo', 'c.colocado_en', 'c.retirado_en', 'c.retiro_modo',
          sql<string>`coalesce(uc.nombres || ' ' || uc.apellidos, w.nombres || ' ' || w.apellidos)`.as('trabajador'), sql<string | null>`coalesce(es.nombre, ec.razon_social)`.as('especialidad')])
        .where('c.permiso_loto_id', '=', id).orderBy('c.colocado_en').execute(),
      db.selectFrom('loto_retiro_excepcional as r').innerJoin('loto_candado_personal as c', 'c.id', 'r.candado_id')
        .select(['r.id', 'r.codigo', 'r.candado_id', 'r.estado', 'r.motivo', 'r.intento_ubicacion', 'r.solicitado_en', 'r.aprobado_prevencion_en', 'r.aprobado_supervision_en',
          'r.rechazado_en', 'r.motivo_rechazo', 'r.ejecutado_en', 'r.observaciones_ejecucion', 'r.aprobado_prevencion_por', 'r.aprobado_supervision_por',
          sql<string>`(SELECT nombres || ' ' || apellidos FROM usuario WHERE id = r.solicitado_por)`.as('solicitado_por'),
          sql<string | null>`(SELECT nombres || ' ' || apellidos FROM usuario WHERE id = r.aprobado_prevencion_por)`.as('prevencion'),
          sql<string | null>`(SELECT nombres || ' ' || apellidos FROM usuario WHERE id = r.aprobado_supervision_por)`.as('supervision'),
          sql<string | null>`(SELECT nombres || ' ' || apellidos FROM usuario WHERE id = r.ejecutado_por)`.as('ejecutado_por'),
          sql<string | null>`(SELECT nombres || ' ' || apellidos FROM usuario WHERE id = r.rechazado_por)`.as('rechazado_por')])
        .where('c.permiso_loto_id', '=', id).orderBy('r.solicitado_en', 'desc').execute(),
      trabajadoresPermiso(db, p),
    ]);
    const mio = candados.find((c) => c.usuario_id === u.id && !c.retirado_en);
    const miEsp = (await db.selectFrom('usuario as us').leftJoin('especialidad as e', 'e.id', 'us.especialidad_id').select('e.codigo').where('us.id', '=', u.id).executeTakeFirst())?.codigo ?? null;
    const ordenes = await ordenesPermiso(db, p);
    const cubiertas = ordenes.length ? await db.selectFrom('orden_trabajo').select(['id', 'codigo', 'titulo', 'estado']).where('id', 'in', ordenes).orderBy('codigo').execute() : [];
    return {
      permiso: p, caja: await estadoCaja(db, p.id), ordenes: cubiertas, ficha: ficha ?? null, puntos, candados, retiros: retiros.map(({ aprobado_prevencion_por: ap, aprobado_supervision_por: as, ...r }) => ({ ...r, aprobe: ap === u.id || as === u.id })),
      yo: {
        trabajador: trabajadores.has(u.id), candado_activo: mio?.id ?? null,
        especialidad: miEsp, exige_supervisor: !!p.exige_supervisor && !p.solicitud_id,
        puede_bloquear_puntos: esTecnicoTurno(u) && !p.terminado_en && !p.firmado_en && !p.retiro_declarado_en,
        puede_poner_candado: trabajadores.has(u.id) && !mio && !p.retiro_declarado_en,
        puede_poner_supervisor: u.permisos.has('loto.candado_supervisor') && !mio && !p.retiro_declarado_en && !trabajadores.has(u.id),
        aprueba_prevencion: u.permisos.has('loto.retiro.aprobar_prevencion'), aprueba_supervision: u.permisos.has('loto.retiro.aprobar_supervision'),
      },
    };
  });

  /** Bloqueo de un punto de la ficha, con energía cero verificada. Solo mientras los bloqueos están en curso. */
  app.post('/loto/:id/puntos', { preHandler: exigirPermiso('loto.ejecutar') }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaBloqueoPunto.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      if (!esTecnicoTurno(u)) throw new ErrorSigi(403, 'NO_TURNO', 'Los bloqueos los realizan el eléctrico y el mecánico de turno');
      if (p.terminado_en || p.firmado_en || p.retiro_declarado_en) throw new ErrorSigi(409, 'ESTADO', 'Los bloqueos ya se declararon terminados');
      const pa = await trx.selectFrom('punto_aislamiento').select(['id', 'codigo', sql<string>`sigi_especialidad_energia(tipo_energia)`.as('esp')])
        .where('id', '=', d.punto_id).where('maquina_id', '=', p.maquina_id).where('activo', '=', true).executeTakeFirst();
      if (!pa) throw new ErrorSigi(400, 'VALIDACION', 'El punto no pertenece a la máquina o está inactivo', { campos: { punto_id: 'Punto inválido' } });
      const mia = await trx.selectFrom('usuario as u').leftJoin('especialidad as e', 'e.id', 'u.especialidad_id').select('e.codigo').where('u.id', '=', u.id).executeTakeFirst();
      if (mia?.codigo !== pa.esp) throw new ErrorSigi(403, 'OTRA_ESPECIALIDAD', `El punto ${pa.codigo} lo bloquea el técnico ${pa.esp === 'ELEC' ? 'eléctrico' : 'mecánico'} de turno`);
      if (d.foto_id) {
        const a = await trx.selectFrom('archivo').select('tipo_mime').where('id', '=', d.foto_id).where('subido_por', '=', u.id).executeTakeFirst();
        if (!a?.tipo_mime.startsWith('image/')) throw new ErrorSigi(400, 'VALIDACION', 'La fotografía debe ser una imagen subida por usted', { campos: { foto_id: 'Imagen inválida' } });
      }
      const valores = { candado: d.candado, energia_cero: true, verificacion: d.verificacion ?? null, foto_id: d.foto_id ?? null, registrado_por: u.id, registrado_en: sql`clock_timestamp()` as never };
      await trx.insertInto('loto_punto_bloqueo').values({ permiso_loto_id: id, punto_id: d.punto_id, ...valores })
        .onConflict((oc) => oc.columns(['permiso_loto_id', 'punto_id']).doUpdateSet(valores)).execute();
      await registrarEvento(trx, { tipo: 'LOTO_PUNTO_BLOQUEADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: id, solicitudId: p.solicitud_id, maquinaId: p.maquina_id,
        observaciones: `${pa.codigo}: ${d.candado}. Energía cero verificada${d.verificacion ? `: ${d.verificacion}` : ''}`, datos: { punto: pa.id, orden: p.orden_id }, ip: req.ip });
      await aviso(trx, p);
      return { ok: true };
    });
    return reply.status(201).send(r);
  });

  /** Un trabajador del permiso pone su candado personal (también quien se suma después de la firma). */
  app.post('/loto/:id/candados', { preHandler: verLoto }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCandadoPersonal.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      if (!(await trabajadoresPermiso(trx, p)).has(u.id)) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Solo quienes trabajan bajo este permiso ponen su candado personal');
      if (p.retiro_declarado_en) throw new ErrorSigi(409, 'ESTADO', 'El trabajo de este permiso ya terminó');
      const ya = await trx.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', id).where('usuario_id', '=', u.id).where('retirado_en', 'is', null).executeTakeFirst();
      if (ya) throw new ErrorSigi(409, 'YA_TIENE_CANDADO', 'Ya tiene su candado personal registrado en este permiso');
      const cid = await ponerCandado(trx, p, u.id, d.candado, req.ip);
      await avisarCajaLista(trx, p.id, u.id);
      await aviso(trx, p);
      return { id: cid };
    });
    return reply.status(201).send(r);
  });

  /** El supervisor de electrocontrol o mecánico pone su candado en las argollas de la caja (primero en poner, último en sacar). */
  app.post('/loto/:id/candado-supervisor', { preHandler: exigirPermiso('loto.candado_supervisor') }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCandadoPersonal.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      if (p.retiro_declarado_en) throw new ErrorSigi(409, 'ESTADO', 'El bloqueo de este permiso ya terminó');
      if ((await trabajadoresPermiso(trx, p)).has(u.id)) throw new ErrorSigi(409, 'TRABAJA', 'Quien trabaja bajo el permiso pone su candado personal, no el de supervisor');
      const ya = await trx.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', id).where('usuario_id', '=', u.id).where('retirado_en', 'is', null).executeTakeFirst();
      if (ya) throw new ErrorSigi(409, 'YA_TIENE_CANDADO', 'Ya tiene su candado registrado en este permiso');
      const cid = await ponerCandado(trx, p, u.id, d.candado, req.ip, 'SUPERVISOR');
      await avisarCajaLista(trx, p.id, u.id);
      await aviso(trx, p);
      return { id: cid };
    });
    return reply.status(201).send(r);
  });

  /** Botón "Avisar a prevención": con la caja completa, cualquiera que ve el bloqueo vuelve a avisar que está todo listo para firmar. */
  app.post('/loto/:id/avisar-prevencion', { preHandler: verLoto }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      const e = await estadoCaja(trx, p.id);
      if (!e.lista) {
        throw new ErrorSigi(409, 'CAJA_INCOMPLETA', p.firmado_en ? 'Prevención ya firmó este permiso LOTO'
          : !p.terminado_en ? 'Los técnicos de turno aún no terminan los bloqueos' : `Aún falta ${e.faltan.join(', ')} en la caja departamental`);
      }
      await avisarCajaLista(trx, p.id, u.id, { manual: nombre(u) });
      await aviso(trx, p);
      return { ok: true };
    });
  });

  /** El dueño declara, identificándose, que retiró su candado personal. */
  app.post('/loto/:id/candados/retirar', { preHandler: verLoto }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaRetiroPropio.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      if (!(await retirarCandadoPropio(trx, p, u.id, req.ip))) throw new ErrorSigi(409, 'SIN_CANDADO', 'No tiene un candado personal puesto en este permiso');
      const cerrado = await cerrarPermisoSiCorresponde(trx, p, u.id, req.ip);
      await aviso(trx, p);
      return { ok: true, permiso_cerrado: cerrado };
    });
  });

  // ------------------------------------------------------------------ Retiro excepcional (dos aprobaciones distintas)
  async function datosRetiro(trx: Trx, rid: string) {
    const r = await trx.selectFrom('loto_retiro_excepcional as r').innerJoin('loto_candado_personal as c', 'c.id', 'r.candado_id')
      .leftJoin('usuario as uc', 'uc.id', 'c.usuario_id').leftJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id')
      .select(['r.id', 'r.codigo', 'r.estado', 'r.candado_id', 'r.aprobado_prevencion_por', 'r.aprobado_supervision_por', 'c.permiso_loto_id', 'c.usuario_id as dueno_id',
        'c.candado', 'uc.especialidad_id as dueno_especialidad', sql<string>`coalesce(uc.nombres || ' ' || uc.apellidos, w.nombres || ' ' || w.apellidos)`.as('dueno')])
      .where('r.id', '=', rid).forUpdate(['r', 'c']).executeTakeFirst();
    if (!r) throw noEncontrado('Retiro excepcional');
    return r;
  }
  async function avisarRetiro(trx: Trx, p: Permiso, r: { codigo: string; dueno_id: string | null; dueno_especialidad: string | null }, titulo: string, cuerpo: string, excluir: string) {
    const prev = await prevencionistasDestino(trx, p.maquina_id);
    const sup = await supervisoresDestino(trx, p.maquina_id, r.dueno_especialidad ? [r.dueno_especialidad] : []);
    const dest = new Map<string, 'PREVENCION' | 'RESPONSABLE' | 'PARTICIPANTE'>();
    for (const x of prev) dest.set(x, 'PREVENCION');
    for (const x of sup) if (!dest.has(x)) dest.set(x, 'RESPONSABLE');
    if (r.dueno_id) dest.set(r.dueno_id, 'PARTICIPANTE');
    dest.delete(excluir);
    await crearNotificacion(trx, { tipo: 'RETIRO_EXCEPCIONAL', solicitudId: p.solicitud_id ?? undefined, ordenId: p.orden_id ?? undefined, maquinaId: p.maquina_id, prioridad: 'ALTA',
      titulo, cuerpo, destinatarios: [...dest].map(([usuarioId, motivo]) => ({ usuarioId, motivo })) });
  }

  app.post('/loto/candados/:id/retiro-excepcional', { preHandler: gestionaRetiro }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaSolicitarRetiro.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const c = await trx.selectFrom('loto_candado_personal as c').leftJoin('usuario as uc', 'uc.id', 'c.usuario_id').leftJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id')
        .select(['c.id', 'c.permiso_loto_id', 'c.usuario_id', 'c.candado', 'c.retirado_en', 'uc.especialidad_id',
          sql<string>`coalesce(uc.nombres || ' ' || uc.apellidos, w.nombres || ' ' || w.apellidos || ' (contratista)')`.as('dueno')])
        .where('c.id', '=', id).forUpdate('c').executeTakeFirst();
      if (!c) throw noEncontrado('Candado personal');
      const p = await permisoVisible(trx, u, c.permiso_loto_id);
      if (c.retirado_en) throw new ErrorSigi(409, 'YA_RETIRADO', 'Ese candado ya fue retirado');
      if (c.usuario_id === u.id) throw new ErrorSigi(409, 'CANDADO_PROPIO', 'Su propio candado lo retira usted mismo, declarando el retiro');
      const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('RET') AS c`.execute(trx)).rows[0]!.c;
      const nuevo = await trx.insertInto('loto_retiro_excepcional').values({ codigo, candado_id: id, solicitado_por: u.id, motivo: d.motivo, intento_ubicacion: d.intento_ubicacion,
        area_verificada: true }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_RETIRO_EXCEPCIONAL_SOLICITADO', usuarioId: u.id, entidad: 'loto_retiro_excepcional', entidadId: nuevo.id, solicitudId: p.solicitud_id,
        maquinaId: p.maquina_id, observaciones: `${codigo}: candado ${c.candado} de ${c.dueno}. Motivo: ${d.motivo}. Intento de ubicarlo: ${d.intento_ubicacion}`,
        datos: { permiso: p.id, orden: p.orden_id, candado: id }, ip: req.ip });
      await avisarRetiro(trx, p, { codigo, dueno_id: c.usuario_id, dueno_especialidad: c.especialidad_id }, `Retiro excepcional de candado · ${p.codigo} · ${codigo}`,
        `${nombre(u)} solicita retirar el candado ${c.candado} de ${c.dueno}: ${d.motivo}. Requiere la aprobación de prevención y del supervisor de la especialidad.`, u.id);
      await aviso(trx, p);
      return nuevo;
    });
    return reply.status(201).send(r);
  });

  /** Aprobación con identificación. Prevención y supervisión son personas distintas; nadie aprueba el retiro de su propio candado. */
  app.post('/loto/retiros/:id/aprobar', { preHandler: gestionaRetiro }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaAprobarRetiro.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await datosRetiro(trx, id);
      const p = await permisoVisible(trx, u, r.permiso_loto_id);
      if (r.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', 'El retiro ya no está pendiente de aprobación');
      if (r.dueno_id === u.id) throw new ErrorSigi(409, 'CANDADO_PROPIO', 'No puede aprobar el retiro de su propio candado');
      if (r.aprobado_prevencion_por === u.id || r.aprobado_supervision_por === u.id) throw new ErrorSigi(409, 'YA_APROBO', 'Ya aprobó este retiro: falta la aprobación de otra persona');
      let rol: 'prevencion' | 'supervision';
      if (!r.aprobado_prevencion_por && u.permisos.has('loto.retiro.aprobar_prevencion')) rol = 'prevencion';
      else if (!r.aprobado_supervision_por && u.permisos.has('loto.retiro.aprobar_supervision')) rol = 'supervision';
      else throw new ErrorSigi(403, 'SIN_PERMISO', 'La aprobación que le corresponde ya fue dada; falta la de la otra función');
      if (rol === 'supervision' && r.dueno_especialidad) {
        const yo = await trx.selectFrom('usuario').select('especialidad_id').where('id', '=', u.id).executeTakeFirstOrThrow();
        if (yo.especialidad_id && yo.especialidad_id !== r.dueno_especialidad) throw new ErrorSigi(403, 'OTRA_ESPECIALIDAD', 'Debe aprobar el supervisor de la especialidad del trabajador');
      }
      const ahora = sql`clock_timestamp()` as never;
      const completo = rol === 'prevencion' ? !!r.aprobado_supervision_por : !!r.aprobado_prevencion_por;
      await trx.updateTable('loto_retiro_excepcional').set({
        ...(rol === 'prevencion' ? { aprobado_prevencion_por: u.id, aprobado_prevencion_en: ahora } : { aprobado_supervision_por: u.id, aprobado_supervision_en: ahora }),
        ...(completo ? { estado: 'APROBADO' } : {}),
      }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_RETIRO_EXCEPCIONAL_APROBADO', usuarioId: u.id, entidad: 'loto_retiro_excepcional', entidadId: id, solicitudId: p.solicitud_id,
        maquinaId: p.maquina_id, observaciones: d.observaciones ?? null, datos: { rol, completo, metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      await avisarRetiro(trx, p, { codigo: r.codigo, dueno_id: r.dueno_id, dueno_especialidad: r.dueno_especialidad },
        completo ? `Retiro excepcional aprobado · ${r.codigo}` : `Retiro excepcional: falta una aprobación · ${r.codigo}`,
        completo ? `Con las dos aprobaciones, quien aprobó debe registrar el retiro del candado ${r.candado} de ${r.dueno} una vez hecho.`
          : `${nombre(u)} aprobó como ${rol === 'prevencion' ? 'prevención' : 'supervisor de especialidad'}. Falta la aprobación de ${rol === 'prevencion' ? 'supervisión' : 'prevención'}.`, u.id);
      await aviso(trx, p);
      return { ok: true, estado: completo ? 'APROBADO' : 'SOLICITADO' };
    });
  });

  app.post('/loto/retiros/:id/rechazar', { preHandler: gestionaRetiro }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await datosRetiro(trx, id);
      const p = await permisoVisible(trx, u, r.permiso_loto_id);
      if (!['SOLICITADO', 'APROBADO'].includes(r.estado)) throw new ErrorSigi(409, 'ESTADO', 'El retiro ya está cerrado');
      await trx.updateTable('loto_retiro_excepcional').set({ estado: 'RECHAZADO', rechazado_por: u.id, rechazado_en: sql`clock_timestamp()` as never, motivo_rechazo: motivo })
        .where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_RETIRO_EXCEPCIONAL_RECHAZADO', usuarioId: u.id, entidad: 'loto_retiro_excepcional', entidadId: id, solicitudId: p.solicitud_id,
        maquinaId: p.maquina_id, observaciones: motivo, ip: req.ip });
      await avisarRetiro(trx, p, r, `Retiro excepcional rechazado · ${r.codigo}`, `${nombre(u)} rechazó retirar el candado ${r.candado} de ${r.dueno}: ${motivo}`, u.id);
      await aviso(trx, p);
      return { ok: true };
    });
  });

  /** Registro del retiro hecho en terreno, por una de las personas que aprobó. SIGI no retira candados por sí solo. */
  app.post('/loto/retiros/:id/ejecutar', { preHandler: gestionaRetiro }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaEjecutarRetiro.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await datosRetiro(trx, id);
      const p = await permisoVisible(trx, u, r.permiso_loto_id, true);
      if (r.estado !== 'APROBADO') throw new ErrorSigi(409, 'ESTADO', 'El retiro necesita las dos aprobaciones antes de registrarse');
      if (u.id !== r.aprobado_prevencion_por && u.id !== r.aprobado_supervision_por) throw new ErrorSigi(403, 'NO_APROBO', 'Solo una de las personas que aprobó registra el retiro');
      await trx.updateTable('loto_retiro_excepcional').set({ estado: 'EJECUTADO', ejecutado_por: u.id, ejecutado_en: sql`clock_timestamp()` as never, observaciones_ejecucion: d.observaciones ?? null })
        .where('id', '=', id).execute();
      await trx.updateTable('loto_candado_personal').set({ retirado_en: sql`clock_timestamp()` as never, retiro_modo: 'EXCEPCIONAL', retiro_excepcional_id: id })
        .where('id', '=', r.candado_id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_RETIRO_EXCEPCIONAL_EJECUTADO', usuarioId: u.id, entidad: 'loto_retiro_excepcional', entidadId: id, solicitudId: p.solicitud_id,
        maquinaId: p.maquina_id, observaciones: `Candado ${r.candado} de ${r.dueno} retirado${d.observaciones ? `: ${d.observaciones}` : ''}`,
        datos: { metodo: d.credencial.pin ? 'pin' : 'password', candado: r.candado_id }, ip: req.ip });
      await avisarRetiro(trx, p, r, `Candado retirado en forma excepcional · ${r.codigo}`, `${nombre(u)} registró el retiro del candado ${r.candado} de ${r.dueno}.`, u.id);
      await cerrarPermisoSiCorresponde(trx, p, u.id, req.ip);
      await aviso(trx, p);
      return { ok: true };
    });
  });
};
