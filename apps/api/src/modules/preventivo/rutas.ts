import { avisarCajaLista, cerrarPermisoSiCorresponde, esTecnicoTurno, exigirSinCandados, ordenesPermiso, ponerCandado, retirarCandadoPropio, revisarPuntos, tecnicosTurnoBloqueo, trabajadoresPermiso } from '../mantenimiento/candados';
import { datosVerificador } from '../mantenimiento/verificador-loto';
import { avisarBloqueoPedido, NOMBRE_ESPECIALIDAD, puntosABloquear, solicitanteBloqueo, type Especialidad } from '../mantenimiento/bloqueo-pedido';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  esquemaAnalizarCarta, esquemaAsignarOrden, esquemaBloqueosPrograma, esquemaCandadosBloqueo, esquemaCerrarOrden, esquemaConfirmarCarta, esquemaEjecutoresOrden, esquemaSeguridadOrden, esquemaFirmarLoto, esquemaIniciarBloqueos, esquemaLectura, esquemaMotivo, esquemaOrdenManual,
  esquemaPlanPreventivo, esquemaPrograma, esquemaReprogramar, esquemaTerminarBloqueos, esquemaTerminarOrden,
} from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { verificarCredencial } from '../../core/credencial';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { crearNotificacion, prevencionistasDestino, publicarAviso, supervisoresDestino, type MotivoDestino } from '../notificaciones/servicio';
import { tecnicosPlanta } from '../supervision/rutas';
import { claveTexto, interpretarCartaGantt, resolverCarta, textosPdf, type Conocimiento } from './carta-gantt';
import { actualizarBaseContador, codigoOrden, codigoPlan, destinatariosOrden, esContador, generarOrdenes, ultimaLectura } from './servicio';
import { reconocerTareaTipo, tareaDeFamilia, tareaTipo } from '../prevencion/tarea-tipo';

const idParam = z.object({ id: z.string().uuid() });
const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;
const fechaQ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Valida que el usuario sea un técnico activo con alcance sobre la máquina (sin importar su turno). */
async function exigirTecnico(trx: Trx, tecnicoId: string, maquinaId: string, campo = 'responsable_id') {
  const r = (await sql<{ ok: boolean }>`
    SELECT (u.activo AND sigi_tiene_permiso(u.id, 'orden.ejecutar') AND EXISTS (
      SELECT 1 FROM usuario_alcance ua JOIN maquina m ON m.id = ${maquinaId}::uuid JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id
       WHERE ua.usuario_id = u.id AND ua.planta_id = nv.planta_id AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id))) AS ok
      FROM usuario u WHERE u.id = ${tecnicoId}::uuid`.execute(trx)).rows[0];
  if (!r?.ok) throw new ErrorSigi(400, 'VALIDACION', 'El responsable debe ser un técnico activo con alcance sobre la máquina', { campos: { [campo]: 'Técnico sin alcance sobre la máquina' } });
}

async function maquinaVisible(db: Db | Trx, u: UsuarioSesion, maquinaId: string) {
  const m = await consultaMaquinas(db as Db, u, true).where('m.id', '=', maquinaId).executeTakeFirst();
  if (!m) throw noEncontrado('Máquina');
  return m;
}

async function ordenParaAccion(trx: Trx, u: UsuarioSesion, id: string) {
  const o = await trx.selectFrom('orden_trabajo').selectAll().select(sql<string>`to_char(sigi_hoy_maquina(maquina_id), 'YYYY-MM-DD')`.as('hoy'))
    .where('id', '=', id).forUpdate().executeTakeFirst();
  if (!o) throw noEncontrado('Orden de trabajo');
  await maquinaVisible(trx, u, o.maquina_id).catch(() => { throw noEncontrado('Orden de trabajo'); });
  return o;
}
type Orden = Awaited<ReturnType<typeof ordenParaAccion>>;

/** Permiso LOTO vigente de la orden: el propio o el bloqueo grupal de la carta Gantt que la cubre. */
async function permisoActivoOrden(trx: Trx, ordenId: string) {
  return trx.selectFrom('permiso_loto').selectAll().where('id', '=', sql<string>`sigi_permiso_activo_orden(${ordenId}::uuid)`).forUpdate().executeTakeFirst();
}

/** Técnicos que ejecutan la orden: el responsable y quien la inició o comenzó sus bloqueos. */
async function ejecutoresOrden(trx: Trx, o: Orden): Promise<{ usuarioId: string; motivo: MotivoDestino }[]> {
  const ids = new Set<string>();
  if (o.responsable_id) ids.add(o.responsable_id);
  if (o.iniciada_por) ids.add(o.iniciada_por);
  const p = await trx.selectFrom('permiso_loto').select('iniciado_por').where((eb) => eb.or([eb('orden_id', '=', o.id),
    eb('id', 'in', eb.selectFrom('permiso_loto_orden').select('permiso_loto_id').where('orden_id', '=', o.id))])).execute();
  for (const x of p) ids.add(x.iniciado_por);
  for (const x of await trx.selectFrom('orden_ejecutor').select('usuario_id').where('orden_id', '=', o.id).execute()) ids.add(x.usuario_id);
  return [...ids].map((usuarioId) => ({ usuarioId, motivo: 'PARTICIPANTE' as const }));
}

/**
 * Bloqueos terminados: avisa a prevención (que revisa en terreno, autoriza y firma) y a los ejecutores de las órdenes
 * cubiertas para que pongan su candado personal. En un trabajo de contratista el aviso a prevención es el momento de
 * revisar los bloqueos instalados y autorizar el inicio (Luis Sibada, 2026-12-19: primero los candados, luego prevención).
 */
async function avisarBloqueosTerminados(trx: Trx, u: UsuarioSesion, o: Orden, p: { id: string; codigo: string; orden_id: string | null; en_camino_por: string | null; caja_departamental: string | null },
  candados: string, advertencia: string | null) {
  const caja = p.caja_departamental ? `la caja departamental ${p.caja_departamental}` : 'la caja departamental';
  const dest = p.en_camino_por ? [p.en_camino_por] : await prevencionistasDestino(trx, o.maquina_id);
  const ctr = o.tipo === 'CONTRATISTA' ? await trx.selectFrom('trabajo_contratista as t').innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id')
    .leftJoin('permiso_trabajo as pt', 'pt.id', 't.permiso_trabajo_id').select(['t.id', 't.codigo', 'e.razon_social as empresa', 'pt.id as permiso_id', 'pt.codigo as permiso_codigo'])
    .where('t.orden_id', '=', o.id).executeTakeFirst() : undefined;
  await crearNotificacion(trx, { tipo: 'BLOQUEOS_TERMINADOS', ordenId: o.id, maquinaId: o.maquina_id, prioridad: 'ALTA', requiereReconocimiento: !!ctr,
    trabajoContratistaId: ctr?.id, permisoTrabajoId: ctr?.permiso_id ?? undefined,
    titulo: ctr ? `Bloqueos instalados · ${ctr.empresa} · ${o.codigo} · ${p.codigo}` : `Bloqueos terminados · ${o.codigo} · ${p.codigo}`,
    cuerpo: ctr
      ? `Los técnicos de turno instalaron los bloqueos de "${o.titulo}" (candados: ${candados}); las llaves están en ${caja}. Revise en terreno, autorice el permiso de trabajo${ctr.permiso_codigo ? ` ${ctr.permiso_codigo}` : ''} y firme el LOTO para que la contratista inicie.${advertencia ? ` Atención: ${advertencia}` : ''}`
      : `Trabajo "${o.titulo}". Candados: ${candados}. Llaves en ${caja}. Listo para su revisión y firma.${advertencia ? ` Atención: ${advertencia}` : ''}`,
    destinatarios: dest.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
  const ejec = new Map<string, { usuarioId: string; motivo: MotivoDestino }>();
  for (const oid of await ordenesPermiso(trx, p)) {
    const oc = await trx.selectFrom('orden_trabajo').selectAll().select(sql<string>`''`.as('hoy')).where('id', '=', oid).executeTakeFirstOrThrow();
    for (const x of await ejecutoresOrden(trx, oc)) if (x.usuarioId !== u.id) ejec.set(x.usuarioId, x);
  }
  await crearNotificacion(trx, { tipo: 'BLOQUEOS_TERMINADOS', ordenId: o.id, maquinaId: o.maquina_id, prioridad: 'ALTA', titulo: `Ponga su candado personal · ${p.codigo}`,
    cuerpo: `${nombre(u)} terminó los bloqueos de "${o.titulo}"; las llaves están en ${caja}. Ponga su candado personal en las argollas de esa caja antes de la firma de prevención.`,
    destinatarios: [...ejec.values()] });
}

/**
 * Pide el bloqueo LOTO de UNA orden: crea su propio permiso (su propia caja departamental), la deja esperando bloqueo y
 * avisa a prevención y a los técnicos de turno con lo que hay que bloquear en ESE trabajo (procedimiento o lo que decida
 * el técnico). Lo usan "Comenzar bloqueos" de la orden y "Pedir bloqueos por trabajo" de la carta Gantt (v0.17.0).
 * Con programa, el aviso a prevención lo manda una sola vez quien pide todos los trabajos juntos.
 */
async function iniciarBloqueoOrden(trx: Trx, u: UsuarioSesion, o: Orden, op: { observaciones: string | null; ip: string; programa?: { id: string; codigo: string } }) {
  const id = o.id;
  if (o.estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', `Los bloqueos de ${o.codigo} se inician antes de comenzar la orden`);
  if (!o.requiere_loto) throw new ErrorSigi(400, 'VALIDACION', `La orden ${o.codigo} no interviene el equipo (no requiere LOTO)`, { campos: { ordenes_ids: 'Orden sin LOTO' } });
  if (o.tipo === 'CONTRATISTA' && !(await trx.selectFrom('trabajo_contratista').select('id').where('orden_id', '=', id).where('estado', '=', 'ENVIADO').executeTakeFirst())) {
    throw new ErrorSigi(409, 'CONTRATISTA_PENDIENTE', 'La contratista aún no envía su solicitud de trabajo desde el portal');
  }
  if (await permisoActivoOrden(trx, id)) throw new ErrorSigi(409, 'LOTO_EXISTENTE', `La orden ${o.codigo} ya tiene un permiso LOTO activo`);
  const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('LOTO') AS c`.execute(trx)).rows[0]!.c;
  const prev = await prevencionistasDestino(trx, o.maquina_id);
  const p = await trx.insertInto('permiso_loto').values({ codigo, orden_id: id, maquina_id: o.maquina_id, iniciado_por: u.id, observaciones_tecnico: op.observaciones,
    prevencionistas_avisados: prev.length, programa_id: op.programa?.id ?? null }).returningAll().executeTakeFirstOrThrow();
  await trx.updateTable('orden_trabajo').set({ estado: 'ESPERA_BLOQUEO' }).where('id', '=', id).execute();
  await registrarEvento(trx, { tipo: 'LOTO_BLOQUEOS_INICIADOS', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, maquinaId: o.maquina_id,
    observaciones: op.programa ? `Bloqueo propio de ${o.codigo} pedido desde el programa ${op.programa.codigo}${op.observaciones ? `. ${op.observaciones}` : ''}` : op.observaciones,
    datos: { codigo, orden: id, programa: op.programa?.id ?? null }, ip: op.ip });
  const m = await trx.selectFrom('maquina').select(['nombre', 'ubicacion']).where('id', '=', o.maquina_id).executeTakeFirstOrThrow();
  if (!op.programa) {
    await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId: id, maquinaId: o.maquina_id, prioridad: 'ALTA', requiereReconocimiento: true,
      titulo: `Permiso LOTO (preventivo) · ${m.nombre} · ${codigo}`,
      cuerpo: `${nombre(u)} pidió los bloqueos de ${m.nombre}${m.ubicacion ? ` (${m.ubicacion})` : ''} para la orden ${o.codigo} "${o.titulo}". Diríjase al lugar para revisar y firmar.`,
      destinatarios: prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
  }
  // Cada técnico de turno recibe quién pide, para qué trabajo y qué equipos de su especialidad bloquear (v0.16.0).
  const sol = await solicitanteBloqueo(trx, id);
  const turno = await avisarBloqueoPedido(trx, id, { quien: o.tipo === 'CONTRATISTA' && sol.quien ? sol.quien : nombre(u), excluir: [u.id],
    trabajoContratistaId: sol.contratista ? (await trx.selectFrom('trabajo_contratista').select('id').where('orden_id', '=', id).executeTakeFirst())?.id : undefined });
  await publicarAviso(trx, { t: 'orden', id });
  return { ...p, orden_codigo: o.codigo, prevencionistas: prev, prevencionistas_notificados: prev.length, tecnicos_turno_notificados: turno.length };
}

/** Caja departamental del trabajo (v0.17.0): obligatoria en órdenes, porque cada trabajo de la carta Gantt usa la suya. */
function cajaDepartamental(p: { caja_departamental: string | null; grupal: boolean }, indicada: string | undefined) {
  const caja = indicada ?? p.caja_departamental ?? undefined;
  if (!caja && !p.grupal) {
    throw new ErrorSigi(400, 'VALIDACION', 'Indique la caja de bloqueo departamental de este trabajo (número o ubicación): cada trabajo usa la suya',
      { campos: { caja_departamental: 'Indique la caja departamental' } });
  }
  return caja ?? null;
}

/** Valida que la matriz y el procedimiento asociados existan y tengan una versión publicada. */
async function exigirDocumentos(trx: Trx, d: { matriz_familia_id?: string | null; procedimiento_familia_id?: string | null }) {
  if (d.matriz_familia_id && !(await trx.selectFrom('matriz_riesgo').select('id').where('familia_id', '=', d.matriz_familia_id).where('estado', '=', 'VIGENTE').executeTakeFirst())) {
    throw new ErrorSigi(400, 'VALIDACION', 'La matriz de riesgo no tiene una versión vigente', { campos: { matriz_familia_id: 'Matriz sin versión vigente' } });
  }
  if (d.procedimiento_familia_id && !(await trx.selectFrom('procedimiento_trabajo').select('id').where('familia_id', '=', d.procedimiento_familia_id).where('estado', '=', 'VIGENTE').executeTakeFirst())) {
    throw new ErrorSigi(400, 'VALIDACION', 'El procedimiento no tiene una versión vigente', { campos: { procedimiento_familia_id: 'Procedimiento sin versión vigente' } });
  }
}

/** Al iniciar el trabajo se registra qué versión de la matriz y del procedimiento estaba vigente (trazabilidad). */
const versionesAplicadas = (o: { matriz_familia_id: string | null; procedimiento_familia_id: string | null }) => ({
  matriz_aplicada_id: o.matriz_familia_id ? sql<string>`(SELECT id FROM matriz_riesgo WHERE familia_id = ${o.matriz_familia_id} AND estado = 'VIGENTE')` as never : null,
  procedimiento_aplicado_id: o.procedimiento_familia_id ? sql<string>`(SELECT id FROM procedimiento_trabajo WHERE familia_id = ${o.procedimiento_familia_id} AND estado = 'VIGENTE')` as never : null,
});

const columnasOrden = (db: Db) => db.selectFrom('orden_trabajo as o')
  .innerJoin('maquina as m', 'm.id', 'o.maquina_id').innerJoin('area as ar', 'ar.id', 'm.area_id').innerJoin('nave as nv', 'nv.id', 'ar.nave_id')
  .leftJoin('especialidad as es', 'es.id', 'o.especialidad_id').leftJoin('usuario as r', 'r.id', 'o.responsable_id').leftJoin('plan_preventivo as p', 'p.id', 'o.plan_id')
  .select(['o.id', 'o.codigo', 'o.tipo', 'o.titulo', 'o.descripcion', 'o.estado', 'o.fecha_programada', 'o.duracion_estimada_min', 'o.requiere_loto', 'o.plan_id',
    'o.maquina_id', 'o.responsable_id', 'o.especialidad_id', 'o.iniciada_en', 'o.ejecutada_en', 'o.motivo_cierre', 'o.reprogramada_desde',
    'o.matriz_familia_id', 'o.procedimiento_familia_id',
    sql<string | null>`(SELECT string_agg(ue.nombres || ' ' || ue.apellidos, ', ' ORDER BY ue.apellidos) FROM orden_ejecutor oe JOIN usuario ue ON ue.id = oe.usuario_id WHERE oe.orden_id = o.id)`.as('ejecutores_nombres'),
    'm.nombre as maquina', 'ar.nombre as area', 'nv.nombre as nave', 'es.nombre as especialidad', 'p.codigo as plan_codigo', 'p.frecuencia',
    sql<string | null>`r.nombres || ' ' || r.apellidos`.as('responsable'),
    sql<number>`(o.fecha_programada - sigi_hoy_maquina(o.maquina_id))`.as('dias'),
    sql<string | null>`(SELECT CASE WHEN l.firmado_en IS NOT NULL THEN 'FIRMADO' WHEN l.terminado_en IS NOT NULL THEN 'POR_FIRMAR' ELSE 'EN_CURSO' END
                         FROM permiso_loto l WHERE l.id = sigi_permiso_activo_orden(o.id))`.as('loto')]);

/**
 * Mantenimiento preventivo y planificado (sección 13): planes, órdenes de trabajo, ejecución con LOTO completo,
 * incumplimientos, reprogramación, lecturas de horómetro y agenda.
 */
export const rutasPreventivo: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const gestionar = exigirPermiso('preventivo.gestionar');
  const ver = exigirPermiso('preventivo.gestionar', 'orden.ejecutar', 'supervision.panel', 'loto.autorizar');
  const ejecutar = exigirPermiso('orden.ejecutar');
  const prevencion = exigirPermiso('loto.autorizar');

  // ------------------------------------------------------------- Planes
  app.get('/preventivo/planes', { preHandler: ver }, async (req) => {
    const visibles = consultaMaquinas(db, req.usuario!, true).clearSelect().select('m.id');
    const planes = await db.selectFrom('plan_preventivo as p').innerJoin('maquina as m', 'm.id', 'p.maquina_id')
      .leftJoin('especialidad as es', 'es.id', 'p.especialidad_id').leftJoin('usuario as r', 'r.id', 'p.responsable_id').leftJoin('archivo as a', 'a.id', 'p.procedimiento_id')
      .selectAll('p').select(['m.nombre as maquina', 'es.nombre as especialidad', 'a.nombre_original as procedimiento_nombre', sql<string | null>`r.nombres || ' ' || r.apellidos`.as('responsable'),
        sql<string | null>`(SELECT max(l.valor)::text FROM maquina_lectura l WHERE l.maquina_id = p.maquina_id AND l.tipo = p.frecuencia)`.as('lectura_actual'),
        sql<{ id: string; codigo: string; fecha_programada: string; estado: string } | null>`(SELECT json_build_object('id', o.id, 'codigo', o.codigo, 'fecha_programada', o.fecha_programada, 'estado', o.estado)
          FROM orden_trabajo o WHERE o.plan_id = p.id AND o.estado IN ('PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION') LIMIT 1)`.as('orden_abierta')])
      .where('p.maquina_id', 'in', visibles).orderBy('p.activo', 'desc').orderBy('m.nombre').orderBy('p.titulo').execute();
    return planes;
  });

  const validarPlan = async (trx: Trx, u: UsuarioSesion, d: z.infer<typeof esquemaPlanPreventivo>) => {
    await maquinaVisible(trx, u, d.maquina_id);
    if (d.responsable_id) await exigirTecnico(trx, d.responsable_id, d.maquina_id);
    await exigirDocumentos(trx, d);
    if (d.procedimiento_id && !(await trx.selectFrom('archivo').select('id').where('id', '=', d.procedimiento_id).executeTakeFirst())) {
      throw new ErrorSigi(400, 'VALIDACION', 'Procedimiento inválido', { campos: { procedimiento_id: 'Archivo inválido' } });
    }
  };

  app.post('/preventivo/planes', { preHandler: gestionar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaPlanPreventivo.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      await validarPlan(trx, u, d);
      const contador = esContador(d.frecuencia);
      const base = contador ? (d.contador_base ?? (await ultimaLectura(trx, d.maquina_id, d.frecuencia as 'HORAS' | 'CICLOS')) ?? 0) : null;
      const p = await trx.insertInto('plan_preventivo').values({
        codigo: await codigoPlan(trx), maquina_id: d.maquina_id, titulo: d.titulo, descripcion: d.descripcion ?? null, especialidad_id: d.especialidad_id ?? null,
        responsable_id: d.responsable_id ?? null, frecuencia: d.frecuencia, intervalo: d.intervalo, duracion_estimada_min: d.duracion_estimada_min,
        requiere_loto: d.requiere_loto, proxima_fecha: contador ? null : d.proxima_fecha!, contador_base: base, aviso_dias: d.aviso_dias,
        procedimiento_id: d.procedimiento_id ?? null, activo: d.activo ?? true, creado_por: u.id,
        matriz_familia_id: d.matriz_familia_id ?? null, procedimiento_familia_id: d.procedimiento_familia_id ?? null,
      }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'PLAN_PREVENTIVO_CREADO', usuarioId: u.id, entidad: 'plan_preventivo', entidadId: p.id, maquinaId: p.maquina_id, observaciones: p.titulo, ip: req.ip });
      const generadas = await generarOrdenes(trx, p.id);
      return { ...p, ordenes_generadas: generadas.length };
    });
    return reply.status(201).send(r);
  });

  /** Editar un plan: afecta a las órdenes futuras; la orden abierta se ajusta aparte (reprogramar o asignar). */
  app.put('/preventivo/planes/:id', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaPlanPreventivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await trx.selectFrom('plan_preventivo').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p) throw noEncontrado('Plan');
      await maquinaVisible(trx, u, p.maquina_id).catch(() => { throw noEncontrado('Plan'); });
      if (d.maquina_id !== p.maquina_id) throw new ErrorSigi(400, 'VALIDACION', 'La máquina de un plan no se cambia: cree un plan nuevo', { campos: { maquina_id: 'No se puede cambiar' } });
      await validarPlan(trx, u, d);
      const contador = esContador(d.frecuencia);
      const act = await trx.updateTable('plan_preventivo').set({
        titulo: d.titulo, descripcion: d.descripcion ?? null, especialidad_id: d.especialidad_id ?? null, responsable_id: d.responsable_id ?? null,
        frecuencia: d.frecuencia, intervalo: d.intervalo, duracion_estimada_min: d.duracion_estimada_min, requiere_loto: d.requiere_loto,
        proxima_fecha: contador ? null : d.proxima_fecha!,
        contador_base: contador ? (d.contador_base ?? p.contador_base ?? (await ultimaLectura(trx, p.maquina_id, d.frecuencia as 'HORAS' | 'CICLOS')) ?? 0) : null,
        aviso_dias: d.aviso_dias, procedimiento_id: d.procedimiento_id ?? null, activo: d.activo ?? p.activo,
        matriz_familia_id: d.matriz_familia_id ?? null, procedimiento_familia_id: d.procedimiento_familia_id ?? null,
      }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'PLAN_PREVENTIVO_MODIFICADO', usuarioId: u.id, entidad: 'plan_preventivo', entidadId: id, maquinaId: p.maquina_id, observaciones: d.titulo, ip: req.ip });
      if (act.activo) await generarOrdenes(trx, id);
      return act;
    });
  });

  // ------------------------------------------------------------- Lecturas de horómetro / ciclos
  app.post('/preventivo/lecturas', { preHandler: exigirPermiso('preventivo.gestionar', 'orden.ejecutar', 'produccion.registrar') }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaLectura.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      await maquinaVisible(trx, u, d.maquina_id);
      const anterior = await ultimaLectura(trx, d.maquina_id, d.tipo);
      if (anterior !== null && d.valor < anterior) throw new ErrorSigi(400, 'VALIDACION', `La lectura no puede ser menor que la anterior (${anterior})`, { campos: { valor: `Mínimo ${anterior}` } });
      const l = await trx.insertInto('maquina_lectura').values({ maquina_id: d.maquina_id, tipo: d.tipo, valor: d.valor, observaciones: d.observaciones ?? null, registrada_por: u.id })
        .returningAll().executeTakeFirstOrThrow();
      const planes = await trx.selectFrom('plan_preventivo').select('id').where('maquina_id', '=', d.maquina_id).where('frecuencia', '=', d.tipo).where('activo', '=', true).execute();
      let generadas = 0;
      for (const p of planes) generadas += (await generarOrdenes(trx, p.id)).length;
      return { ...l, ordenes_generadas: generadas };
    });
    return reply.status(201).send(r);
  });

  /** Técnicos con alcance sobre la máquina, para elegir responsables de planes y órdenes. */
  app.get('/maquinas/:id/tecnicos', { preHandler: ver }, async (req) => {
    const { id } = idParam.parse(req.params);
    const m = await maquinaVisible(db, req.usuario!, id);
    return (await tecnicosPlanta(db, [m.planta_id], id, 'orden.ejecutar')).filter((t) => t.alcance_maquina);
  });

  app.get('/maquinas/:id/lecturas', { preHandler: ver }, async (req) => {
    const { id } = idParam.parse(req.params);
    await maquinaVisible(db, req.usuario!, id);
    return db.selectFrom('maquina_lectura as l').innerJoin('usuario as u', 'u.id', 'l.registrada_por')
      .select(['l.id', 'l.tipo', 'l.valor', 'l.origen', 'l.observaciones', 'l.registrada_en', sql<string>`u.nombres || ' ' || u.apellidos`.as('registrada_por')])
      .where('l.maquina_id', '=', id).orderBy('l.registrada_en', 'desc').limit(50).execute();
  });

  // ------------------------------------------------------------- Órdenes y agenda
  /** Órdenes por rango de fechas y filtros (agenda por técnico, turno y especialidad, sección 8). Incluye siempre las atrasadas. */
  app.get('/ordenes', { preHandler: ver }, async (req) => {
    const u = req.usuario!;
    const f = z.object({
      desde: fechaQ.optional(), hasta: fechaQ.optional(), estado: z.string().optional(), tecnico_id: z.string().uuid().optional(),
      especialidad_id: z.string().uuid().optional(), turno_id: z.string().uuid().optional(), maquina_id: z.string().uuid().optional(), mias: z.coerce.boolean().optional(),
    }).parse(req.query);
    let q = columnasOrden(db).where('o.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id'));
    if (f.desde && f.hasta) {
      q = q.where((eb) => eb.or([
        eb.and([eb('o.fecha_programada', '>=', f.desde!), eb('o.fecha_programada', '<=', f.hasta!)]),
        eb.and([eb('o.estado', '=', 'PROGRAMADA'), eb('o.fecha_programada', '<', f.desde!)]),
      ]));
    }
    if (f.estado) q = q.where('o.estado', 'in', f.estado.split(',') as never[]);
    if (f.tecnico_id) q = q.where('o.responsable_id', '=', f.tecnico_id);
    if (f.mias) q = q.where((eb) => eb.or([eb('o.responsable_id', '=', u.id), eb('o.iniciada_por', '=', u.id),
      eb.exists(eb.selectFrom('orden_ejecutor as oe').select('oe.orden_id').whereRef('oe.orden_id', '=', 'o.id').where('oe.usuario_id', '=', u.id))]));
    if (f.especialidad_id) q = q.where('o.especialidad_id', '=', f.especialidad_id);
    if (f.maquina_id) q = q.where('o.maquina_id', '=', f.maquina_id);
    if (f.turno_id) q = q.where((eb) => eb.exists(eb.selectFrom('usuario_alcance as ua').select('ua.usuario_id').whereRef('ua.usuario_id', '=', 'o.responsable_id').where('ua.turno_id', '=', f.turno_id!)));
    return q.orderBy('o.fecha_programada').orderBy('m.nombre').limit(1000).execute();
  });

  app.get('/ordenes/:id', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const o = await columnasOrden(db).where('o.id', '=', id).where('o.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id'))
      .select(['o.trabajo_realizado', 'o.observaciones', 'o.contador_valor', 'o.iniciada_por', 'o.ejecutada_por', 'o.creada_en', 'o.creada_por']).executeTakeFirst();
    if (!o) throw noEncontrado('Orden de trabajo');
    const [loto, repuestos, eventos, plan] = await Promise.all([
      db.selectFrom('permiso_loto as p').innerJoin('usuario as t', 't.id', 'p.iniciado_por').leftJoin('usuario as f', 'f.id', 'p.firmado_por').leftJoin('usuario as c', 'c.id', 'p.en_camino_por')
        .selectAll('p').select([sql<string>`t.nombres || ' ' || t.apellidos`.as('tecnico'), sql<string | null>`f.nombres || ' ' || f.apellidos`.as('firmado_por_nombre'),
          sql<string | null>`c.nombres || ' ' || c.apellidos`.as('en_camino_por_nombre')])
        .select(sql<string[]>`ARRAY(SELECT oc.codigo FROM permiso_loto_orden po JOIN orden_trabajo oc ON oc.id = po.orden_id WHERE po.permiso_loto_id = p.id ORDER BY oc.codigo)`.as('ordenes_cubiertas'))
        .where((eb) => eb.or([eb('p.orden_id', '=', id), eb('p.id', 'in', eb.selectFrom('permiso_loto_orden').select('permiso_loto_id').where('orden_id', '=', id))]))
        .orderBy('p.iniciado_en').execute(),
      db.selectFrom('orden_repuesto').selectAll().where('orden_id', '=', id).orderBy('registrado_en').execute(),
      db.selectFrom('evento as e').leftJoin('usuario as us', 'us.id', 'e.usuario_id')
        .select(['e.id', 'e.tipo', 'e.ocurrido_en', 'e.observaciones', sql<string | null>`us.nombres || ' ' || us.apellidos`.as('usuario')])
        .where('e.entidad', 'in', ['orden_trabajo', 'permiso_loto']).where((eb) => eb.or([eb('e.entidad_id', '=', id),
          eb('e.entidad_id', 'in', eb.selectFrom('permiso_loto').select(sql<string>`id::text`.as('id')).where((w) => w.or([w('orden_id', '=', id),
            w('id', 'in', w.selectFrom('permiso_loto_orden').select('permiso_loto_id').where('orden_id', '=', id))])))]))
        .orderBy('e.ocurrido_en').execute(),
      o.plan_id ? db.selectFrom('plan_preventivo as p').leftJoin('archivo as a', 'a.id', 'p.procedimiento_id')
        .select(['p.id', 'p.codigo', 'p.frecuencia', 'p.intervalo', 'p.procedimiento_id', 'a.nombre_original as procedimiento_nombre']).where('p.id', '=', o.plan_id).executeTakeFirst() : null,
    ]);
    const activo = loto.find((p) => !p.retiro_declarado_en) ?? null;
    const extra = await db.selectFrom('orden_trabajo').select(['matriz_aplicada_id', 'procedimiento_aplicado_id']).where('id', '=', id).executeTakeFirstOrThrow();
    const [ejecutores, matriz, procedimiento, relacionados] = await Promise.all([
      db.selectFrom('orden_ejecutor as oe').innerJoin('usuario as ue', 'ue.id', 'oe.usuario_id')
        .select(['ue.id', sql<string>`ue.nombres || ' ' || ue.apellidos`.as('nombre')]).where('oe.orden_id', '=', id).orderBy('ue.apellidos').execute(),
      // La versión aplicada si el trabajo ya comenzó; si no, la vigente.
      (extra.matriz_aplicada_id || o.matriz_familia_id) ? db.selectFrom('matriz_riesgo').select(['id', 'codigo', 'version', 'titulo', 'actividad', 'estado'])
        .where((eb) => extra.matriz_aplicada_id ? eb('id', '=', extra.matriz_aplicada_id) : eb.and([eb('familia_id', '=', o.matriz_familia_id!), eb('estado', '=', 'VIGENTE')])).executeTakeFirst() : undefined,
      (extra.procedimiento_aplicado_id || o.procedimiento_familia_id) ? db.selectFrom('procedimiento_trabajo as pt').leftJoin('archivo as a', 'a.id', 'pt.archivo_id')
        .select(['pt.id', 'pt.codigo', 'pt.version', 'pt.nombre_actividad', 'pt.estado', 'pt.epp', 'pt.secuencia', 'pt.condiciones_seguridad', 'pt.archivo_id', 'a.nombre_original as archivo_nombre'])
        .where((eb) => extra.procedimiento_aplicado_id ? eb('pt.id', '=', extra.procedimiento_aplicado_id) : eb.and([eb('pt.familia_id', '=', o.procedimiento_familia_id!), eb('pt.estado', '=', 'VIGENTE')])).executeTakeFirst() : undefined,
      // Documentos vigentes de la máquina que no se asociaron directamente a la orden.
      Promise.all([
        db.selectFrom('matriz_riesgo as r').innerJoin('matriz_maquina as mm', 'mm.matriz_id', 'r.id').select(['r.id', 'r.codigo', 'r.titulo'])
          .where('mm.maquina_id', '=', o.maquina_id).where('r.estado', '=', 'VIGENTE').execute(),
        db.selectFrom('procedimiento_trabajo as p').innerJoin('procedimiento_maquina as pm', 'pm.procedimiento_id', 'p.id').select(['p.id', 'p.codigo', 'p.nombre_actividad as titulo'])
          .where('pm.maquina_id', '=', o.maquina_id).where('p.estado', '=', 'VIGENTE').execute(),
      ]),
    ]);
    const peligros = matriz ? await db.selectFrom('matriz_peligro').selectAll().where('matriz_id', '=', matriz.id).orderBy('orden').execute() : [];
    // Tarea tipo (v0.9.0): qué bloquear y qué permisos exige, con el estado de cada permiso de esta orden.
    const tarea = procedimiento ? (await tareaTipo(db, [procedimiento.id], o.maquina_id)).get(procedimiento.id)! : null;
    const permisosOrden = tarea?.tipos_permiso.length ? await db.selectFrom('permiso_trabajo').select(['id', 'codigo', 'tipo_id', 'estado',
      sql<boolean>`(estado = 'AUTORIZADO' AND autorizado_hasta > clock_timestamp())`.as('vigente')])
      .where('orden_id', '=', id).where('estado', 'in', ['SOLICITADO', 'CORRECCION', 'AUTORIZADO', 'CERRADO']).orderBy('solicitado_en', 'desc').execute() : [];
    // Bloqueo pedido (v0.16.0): quién lo pide, para qué trabajo, qué equipos bloquear y qué registró cada especialidad.
    const tecnicoTurno = esTecnicoTurno(u);
    const soloBloqueo = tecnicoTurno && o.responsable_id !== u.id && !ejecutores.some((e) => e.id === u.id);
    const ctrBloqueo = o.tipo === 'CONTRATISTA' ? await db.selectFrom('trabajo_contratista').select(['estado', 'bloqueo_solicitado_en']).where('orden_id', '=', id).executeTakeFirst() : undefined;
    const hayPedido = o.requiere_loto && ['PROGRAMADA', 'ESPERA_BLOQUEO'].includes(o.estado) && !activo?.grupal
      && (!!activo || (!!ctrBloqueo?.bloqueo_solicitado_en && ctrBloqueo.estado === 'ENVIADO'));
    let bloqueoPedido = null;
    if (hayPedido) {
      const [sol, pts, regs, mia] = await Promise.all([
        solicitanteBloqueo(db, id), puntosABloquear(db, id, activo?.id),
        activo ? db.selectFrom('loto_bloqueo_especialidad as b').innerJoin('usuario as x', 'x.id', 'b.usuario_id')
          .select(['b.especialidad', 'b.candados', 'b.registrado_en', 'b.equipos', 'b.pide_otra', sql<string>`x.nombres || ' ' || x.apellidos`.as('tecnico')])
          .where('b.permiso_loto_id', '=', activo.id).$if(!!activo.rechazado_en, (q) => q.where('b.registrado_en', '>', activo.rechazado_en as never)).execute() : [],
        db.selectFrom('usuario as x').leftJoin('especialidad as e', 'e.id', 'x.especialidad_id').select('e.codigo').where('x.id', '=', u.id).executeTakeFirst(),
      ]);
      const esp = mia?.codigo === 'ELEC' || mia?.codigo === 'MEC' ? mia.codigo as Especialidad : null;
      bloqueoPedido = { quien: o.tipo === 'CONTRATISTA' ? sol.quien : (activo ? sol.quien : null), empresa: sol.empresa, pedido_en: sol.pedido_en,
        contratista_codigo: sol.contratista?.codigo ?? null, personas: sol.contratista?.personas ?? null, ubicacion: sol.ubicacion_trabajo,
        origen: pts.origen, puntos: pts.puntos, partes: pts.partes, registros: regs, mi_especialidad: esp, caja_departamental: activo?.caja_departamental ?? null,
        solo_bloqueo: soloBloqueo, puede_registrar: soloBloqueo && !!esp && !!activo && !activo.terminado_en && !activo.firmado_en
          && (pts.origen === 'TECNICO' || pts.puntos.some((x) => x.especialidad === esp)) && !regs.some((r) => r.especialidad === esp) };
    }
    return { ...o, loto, repuestos, eventos, plan, hora_servidor: new Date().toISOString(), ejecutores_lista: ejecutores, bloqueo_pedido: bloqueoPedido,
      matriz: matriz ? { ...matriz, peligros } : null, procedimiento: procedimiento ?? null,
      tarea: tarea ? { ...tarea, tipos_permiso: tarea.tipos_permiso.map((t) => ({ ...t, permiso: permisosOrden.find((x) => x.tipo_id === t.id) ?? null })) } : null,
      documentos_maquina: { matrices: relacionados[0].filter((m) => m.id !== matriz?.id), procedimientos: relacionados[1].filter((p) => p.id !== procedimiento?.id) },
      soy_responsable: o.responsable_id === u.id, soy_ejecutor: ejecutores.some((e) => e.id === u.id), inicio_loto_mio: !!activo && activo.iniciado_por === u.id,
      soy_tecnico_turno: tecnicoTurno,
      trabajo_contratista: o.tipo === 'CONTRATISTA' ? (await db.selectFrom('trabajo_contratista as t').innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id')
        .select(['t.id', 't.codigo', 't.estado', 'e.razon_social as empresa']).where('t.orden_id', '=', o.id).executeTakeFirst()) ?? null : null,
      mi_candado_activo: !!activo && !!(await db.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', activo.id).where('usuario_id', '=', u.id)
        .where('retirado_en', 'is', null).executeTakeFirst()) };
  });

  /** Orden programada manual (sin plan): trabajos planificados puntuales. */
  /** Crea una orden de trabajo manual o de un programa; valida máquina visible, técnico con alcance y fecha del programa. */
  async function crearOrden(trx: Trx, u: UsuarioSesion, d: z.infer<typeof esquemaOrdenManual>, ip: string, programaFecha?: string) {
    await maquinaVisible(trx, u, d.maquina_id);
    if (d.responsable_id) await exigirTecnico(trx, d.responsable_id, d.maquina_id);
    if (d.programa_id) {
      const fechaPrograma = programaFecha ?? (await trx.selectFrom('programa_mantencion').select('fecha').where('id', '=', d.programa_id).executeTakeFirst())?.fecha;
      if (!fechaPrograma) throw new ErrorSigi(400, 'VALIDACION', 'Programa inválido', { campos: { programa_id: 'Programa inválido' } });
      if (fechaPrograma !== d.fecha_programada) throw new ErrorSigi(400, 'VALIDACION', 'La orden debe tener la fecha del programa', { campos: { fecha_programada: `El programa es del ${fechaPrograma}` } });
    }
    await exigirDocumentos(trx, d);
    // Tarea tipo (v0.9.0): si no se eligió procedimiento, SIGI lo reconoce por el nombre del trabajo (también en la carta Gantt).
    const tarea = d.procedimiento_familia_id ? null : await reconocerTareaTipo(trx, d.maquina_id, d.titulo);
    if (tarea) d = { ...d, procedimiento_familia_id: tarea.familia_id, matriz_familia_id: d.matriz_familia_id ?? tarea.matriz_familia_id ?? undefined };
    const lotoTarea = tarea?.exige_loto ?? (d.procedimiento_familia_id ? (await tareaDeFamilia(trx, d.procedimiento_familia_id, d.maquina_id))?.exige_loto ?? false : false);
    const ejecutores = [...new Set(d.ejecutores_ids)].filter((x) => x !== d.responsable_id);
    for (const e of ejecutores) await exigirTecnico(trx, e, d.maquina_id, 'ejecutores_ids');
    const o = await trx.insertInto('orden_trabajo').values({ codigo: await codigoOrden(trx), maquina_id: d.maquina_id, tipo: 'PROGRAMADA', titulo: d.titulo,
      matriz_familia_id: d.matriz_familia_id ?? null, procedimiento_familia_id: d.procedimiento_familia_id ?? null,
      descripcion: d.descripcion ?? null, especialidad_id: d.especialidad_id ?? null, responsable_id: d.responsable_id ?? null, fecha_programada: d.fecha_programada,
      duracion_estimada_min: d.duracion_estimada_min, requiere_loto: d.requiere_loto || lotoTarea, creada_por: u.id, programa_id: d.programa_id ?? null,
      equipo: d.equipo ?? null, ejecutores: d.ejecutores ?? null, hora_inicio: d.hora_inicio ?? null, hora_fin: d.hora_fin ?? null }).returningAll().executeTakeFirstOrThrow();
    await registrarEvento(trx, { tipo: 'ORDEN_CREADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: o.id, maquinaId: o.maquina_id, observaciones: `${o.codigo} · ${o.titulo}`, ip });
    if (ejecutores.length) await trx.insertInto('orden_ejecutor').values(ejecutores.map((e) => ({ orden_id: o.id, usuario_id: e, asignado_por: u.id }))).execute();
    await avisarAsignacion(trx, o, u, ejecutores);
    return o;
  }

  app.post('/ordenes', { preHandler: gestionar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaOrdenManual.parse(req.body);
    const r = await enTransaccion(db, u.id, (trx) => crearOrden(trx, u, d, req.ip));
    return reply.status(201).send(r);
  });

  /** Aviso de trabajo asignado al responsable y a los ejecutores (quien asigna no se avisa a sí mismo). */
  async function avisarAsignacion(trx: Trx, o: { id: string; codigo: string; titulo: string; maquina_id: string; responsable_id: string | null; fecha_programada: string },
    u: UsuarioSesion, ejecutores: string[] = []) {
    const ids = [...new Set([o.responsable_id, ...ejecutores].filter((x): x is string => !!x && x !== u.id))];
    if (!ids.length) return;
    const m = await trx.selectFrom('maquina').select('nombre').where('id', '=', o.maquina_id).executeTakeFirstOrThrow();
    await crearNotificacion(trx, { tipo: 'ORDEN_ASIGNADA', ordenId: o.id, maquinaId: o.maquina_id, prioridad: 'MEDIA',
      titulo: `Trabajo asignado · ${m.nombre} · ${o.codigo}`, cuerpo: `${nombre(u)} le asignó "${o.titulo}" para el ${o.fecha_programada}. Revise la matriz de riesgo y el procedimiento en la orden.`,
      destinatarios: ids.map((usuarioId) => ({ usuarioId, motivo: usuarioId === o.responsable_id ? 'RESPONSABLE' as const : 'PARTICIPANTE' as const })) });
  }

  /** Ejecutores de la orden (quienes figuran en la carta Gantt u otros): se avisa a los que se agregan. */
  app.put('/ordenes/:id/ejecutores', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaEjecutoresOrden.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      if (!['PROGRAMADA', 'ESPERA_BLOQUEO'].includes(o.estado)) throw new ErrorSigi(409, 'ESTADO', 'Los ejecutores se cambian antes de iniciar el trabajo');
      const nuevos = [...new Set(d.ejecutores_ids)].filter((x) => x !== o.responsable_id);
      for (const e of nuevos) await exigirTecnico(trx, e, o.maquina_id, 'ejecutores_ids');
      const antes = (await trx.selectFrom('orden_ejecutor').select('usuario_id').where('orden_id', '=', id).execute()).map((x) => x.usuario_id);
      const quitar = antes.filter((x) => !nuevos.includes(x)); const agregar = nuevos.filter((x) => !antes.includes(x));
      if (quitar.length) await trx.deleteFrom('orden_ejecutor').where('orden_id', '=', id).where('usuario_id', 'in', quitar).execute();
      if (agregar.length) await trx.insertInto('orden_ejecutor').values(agregar.map((e) => ({ orden_id: id, usuario_id: e, asignado_por: u.id }))).execute();
      await registrarEvento(trx, { tipo: 'ORDEN_EJECUTORES', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id, maquinaId: o.maquina_id, datos: { agregados: agregar, quitados: quitar }, ip: req.ip });
      if (agregar.length) await avisarAsignacion(trx, { ...o, responsable_id: null }, u, agregar);
      await publicarAviso(trx, { t: 'orden', id });
      return { agregados: agregar.length, quitados: quitar.length };
    });
  });

  /** Matriz de riesgo y procedimiento de la orden (versión vigente; se congela al iniciar). */
  app.put('/ordenes/:id/seguridad', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaSeguridadOrden.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      if (!['PROGRAMADA', 'ESPERA_BLOQUEO'].includes(o.estado)) throw new ErrorSigi(409, 'ESTADO', 'La matriz y el procedimiento se cambian antes de iniciar el trabajo');
      await exigirDocumentos(trx, d);
      // Si la tarea tipo exige LOTO, la orden queda con LOTO obligatorio (solo se agrega antes de iniciar los bloqueos).
      const lotoTarea = o.estado === 'PROGRAMADA' && d.procedimiento_familia_id ? (await tareaDeFamilia(trx, d.procedimiento_familia_id, o.maquina_id))?.exige_loto ?? false : false;
      await trx.updateTable('orden_trabajo').set({ matriz_familia_id: d.matriz_familia_id ?? null, procedimiento_familia_id: d.procedimiento_familia_id ?? null,
        ...(lotoTarea ? { requiere_loto: true } : {}) }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'ORDEN_DOCUMENTOS', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id, maquinaId: o.maquina_id, datos: d, ip: req.ip });
      await publicarAviso(trx, { t: 'orden', id });
      return { ok: true };
    });
  });

  /** Asignar o cambiar el técnico responsable de una orden abierta (distribuir tareas, sección 8). */
  app.post('/ordenes/:id/asignar', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaAsignarOrden.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      if (o.estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', 'Solo se asigna una orden que aún no comienza');
      await exigirTecnico(trx, d.responsable_id, o.maquina_id);
      const act = await trx.updateTable('orden_trabajo').set({ responsable_id: d.responsable_id }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'ORDEN_ASIGNADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id, maquinaId: o.maquina_id,
        datos: { anterior: o.responsable_id, nuevo: d.responsable_id }, ip: req.ip });
      await avisarAsignacion(trx, act, u);
      return act;
    });
  });

  /**
   * Reprogramar con motivo. Si la orden ya estaba atrasada, queda registrada como incumplida y se crea una nueva orden
   * para la nueva fecha (así el incumplimiento no se pierde); si aún no vencía, solo cambia la fecha.
   */
  app.post('/ordenes/:id/reprogramar', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaReprogramar.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      if (o.estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', 'Solo se reprograma una orden que aún no comienza');
      if (d.fecha_programada < o.hoy) throw new ErrorSigi(400, 'VALIDACION', 'La nueva fecha no puede ser anterior a hoy', { campos: { fecha_programada: 'Elija hoy o una fecha futura' } });
      if (o.fecha_programada < o.hoy) {
        await trx.updateTable('orden_trabajo').set({ estado: 'INCUMPLIDA', motivo_cierre: `Reprogramada al ${d.fecha_programada}: ${d.motivo}`, cerrada_por: u.id }).where('id', '=', id).execute();
        const nueva = await trx.insertInto('orden_trabajo').values({ codigo: await codigoOrden(trx), plan_id: o.plan_id, maquina_id: o.maquina_id, tipo: o.tipo, titulo: o.titulo,
          descripcion: o.descripcion, especialidad_id: o.especialidad_id, responsable_id: o.responsable_id, fecha_programada: d.fecha_programada,
          duracion_estimada_min: o.duracion_estimada_min, requiere_loto: o.requiere_loto, reprogramada_desde: o.id, creada_por: u.id }).returningAll().executeTakeFirstOrThrow();
        await registrarEvento(trx, { tipo: 'ORDEN_INCUMPLIDA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id, maquinaId: o.maquina_id, observaciones: d.motivo,
          datos: { reprogramada_en: nueva.id, fecha: d.fecha_programada }, ip: req.ip });
        await registrarEvento(trx, { tipo: 'ORDEN_REPROGRAMADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: nueva.id, maquinaId: o.maquina_id, observaciones: d.motivo,
          datos: { desde: o.id, fecha_anterior: o.fecha_programada, fecha: d.fecha_programada }, ip: req.ip });
        return { ...nueva, incumplida: o.id };
      }
      const act = await trx.updateTable('orden_trabajo').set({ fecha_programada: d.fecha_programada, aviso_proximo_en: null, aviso_atraso_en: null })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'ORDEN_REPROGRAMADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id, maquinaId: o.maquina_id, observaciones: d.motivo,
        datos: { fecha_anterior: o.fecha_programada, fecha: d.fecha_programada }, ip: req.ip });
      return act;
    });
  });

  /** Registrar un incumplimiento (con motivo) o anular una orden. El plan continúa con el periodo siguiente. */
  for (const accion of ['incumplir', 'anular'] as const) {
    app.post(`/ordenes/:id/${accion}`, { preHandler: gestionar }, async (req) => {
      const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCerrarOrden.parse(req.body);
      return enTransaccion(db, u.id, async (trx) => {
        const o = await ordenParaAccion(trx, u, id);
        if (o.estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', 'Solo se cierra así una orden que aún no comienza');
        const estado = accion === 'incumplir' ? 'INCUMPLIDA' : 'ANULADA';
        await trx.updateTable('orden_trabajo').set({ estado, motivo_cierre: d.motivo, cerrada_por: u.id }).where('id', '=', id).execute();
        await registrarEvento(trx, { tipo: accion === 'incumplir' ? 'ORDEN_INCUMPLIDA' : 'ORDEN_ANULADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id,
          maquinaId: o.maquina_id, observaciones: d.motivo, ip: req.ip });
        await actualizarBaseContador(trx, o.plan_id, null);
        const siguiente = o.plan_id ? await generarOrdenes(trx, o.plan_id) : [];
        return { ok: true, estado, siguiente: siguiente[0] ?? null };
      });
    });
  }

  // ------------------------------------------------------------- Ejecución
  /** Iniciar la ejecución. Si la orden requiere LOTO (o tiene bloqueos en curso), exige el permiso firmado por prevención. */
  app.post('/ordenes/:id/iniciar', { preHandler: ejecutar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      if (o.tipo === 'CONTRATISTA') throw new ErrorSigi(409, 'ORDEN_CONTRATISTA', 'Este trabajo lo inicia y finaliza la empresa contratista desde el portal');
      if (o.estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', 'La orden no está pendiente de inicio');
      const p = await permisoActivoOrden(trx, id);
      if (o.requiere_loto || p) throw new ErrorSigi(409, 'LOTO_REQUERIDO', 'Esta orden interviene el equipo: comience los bloqueos LOTO; prevención debe firmar antes de iniciar');
      await trx.updateTable('orden_trabajo').set({ estado: 'EN_EJECUCION', iniciada_por: u.id, iniciada_en: sql`clock_timestamp()` as never, ...versionesAplicadas(o) }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'ORDEN_INICIADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id, maquinaId: o.maquina_id, ip: req.ip });
      await publicarAviso(trx, { t: 'orden', id });
      return { ok: true };
    });
  });

  /** Terminar: trabajo realizado, repuestos, lectura del contador (planes por horas o ciclos), retiro de candados y clave o PIN. */
  app.post('/ordenes/:id/terminar', { preHandler: ejecutar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaTerminarOrden.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      if (o.tipo === 'CONTRATISTA') throw new ErrorSigi(409, 'ORDEN_CONTRATISTA', 'Este trabajo lo finaliza la empresa contratista desde el portal');
      if (o.estado !== 'EN_EJECUCION') throw new ErrorSigi(409, 'ESTADO', 'La orden no está en ejecución');
      const plan = o.plan_id ? await trx.selectFrom('plan_preventivo').select(['frecuencia']).where('id', '=', o.plan_id).executeTakeFirst() : null;
      const porContador = !!plan && esContador(plan.frecuencia);
      if (porContador) {
        if (d.contador_valor == null) throw new ErrorSigi(400, 'VALIDACION', 'Registre la lectura del contador al terminar', { campos: { contador_valor: 'Lectura obligatoria' } });
        const anterior = await ultimaLectura(trx, o.maquina_id, plan!.frecuencia as 'HORAS' | 'CICLOS');
        if (anterior !== null && d.contador_valor < anterior) throw new ErrorSigi(400, 'VALIDACION', `La lectura no puede ser menor que la anterior (${anterior})`, { campos: { contador_valor: `Mínimo ${anterior}` } });
        if (anterior === null || d.contador_valor > anterior) {
          await trx.insertInto('maquina_lectura').values({ maquina_id: o.maquina_id, tipo: plan!.frecuencia as 'HORAS' | 'CICLOS', valor: d.contador_valor, registrada_por: u.id,
            observaciones: `Al terminar ${o.codigo}` }).execute();
        }
      }
      const p = await permisoActivoOrden(trx, id);
      if (p) {
        const mio = await trx.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', p.id).where('usuario_id', '=', u.id)
          .where('retirado_en', 'is', null).executeTakeFirst();
        if (mio) {
          if (!d.retiro_candados) throw new ErrorSigi(400, 'VALIDACION', 'Confirme que retiró su candado personal', { campos: { retiro_candados: 'Confirme el retiro de su candado' } });
          await retirarCandadoPropio(trx, p, u.id, req.ip);
        }
        // Quienes trabajan en ESTA orden deben haber retirado su candado; los de otras órdenes del bloqueo grupal siguen protegidos.
        const deEsta = new Set<string>(o.responsable_id ? [o.responsable_id] : []);
        for (const e of await trx.selectFrom('orden_ejecutor').select('usuario_id').where('orden_id', '=', id).execute()) deEsta.add(e.usuario_id);
        await exigirSinCandados(trx, p.id, p.grupal ? [...deEsta] : undefined);
      }
      for (const r of d.repuestos) {
        let descripcion = r.descripcion ?? ''; let unidad = r.unidad ?? 'unidad';
        if (r.repuesto_id) {
          const cat = await trx.selectFrom('repuesto').select(['nombre', 'unidad']).where('id', '=', r.repuesto_id).where('activo', '=', true).executeTakeFirst();
          if (!cat) throw new ErrorSigi(400, 'VALIDACION', 'Repuesto inválido');
          descripcion = cat.nombre; unidad = r.unidad || cat.unidad;
        }
        if (!descripcion.trim()) throw new ErrorSigi(400, 'VALIDACION', 'Describa el repuesto');
        await trx.insertInto('orden_repuesto').values({ orden_id: id, repuesto_id: r.repuesto_id ?? null, descripcion, cantidad: r.cantidad, unidad }).execute();
      }
      await trx.updateTable('orden_trabajo').set({ estado: 'EJECUTADA', ejecutada_por: u.id, ejecutada_en: sql`clock_timestamp()` as never, trabajo_realizado: d.trabajo_realizado,
        observaciones: d.observaciones ?? null, contador_valor: d.contador_valor ?? null }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'ORDEN_EJECUTADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: id, maquinaId: o.maquina_id, observaciones: d.trabajo_realizado,
        datos: { metodo: d.credencial.pin ? 'pin' : 'password', repuestos: d.repuestos.length, contador: d.contador_valor ?? null }, ip: req.ip });
      // El permiso se cierra cuando no queda candado en la caja (el del supervisor sale último) ni orden cubierta abierta.
      const permisoCerrado = p ? await cerrarPermisoSiCorresponde(trx, p, u.id, req.ip) : true;
      await actualizarBaseContador(trx, o.plan_id, d.contador_valor ?? null);
      const siguiente = o.plan_id ? await generarOrdenes(trx, o.plan_id) : [];
      const m = await trx.selectFrom('maquina').select('nombre').where('id', '=', o.maquina_id).executeTakeFirstOrThrow();
      const sup = await supervisoresDestino(trx, o.maquina_id, o.especialidad_id ? [o.especialidad_id] : []);
      await crearNotificacion(trx, { tipo: 'ORDEN_EJECUTADA', ordenId: id, maquinaId: o.maquina_id, prioridad: 'BAJA', titulo: `Orden ejecutada · ${m.nombre} · ${o.codigo}`,
        cuerpo: `${nombre(u)} ejecutó "${o.titulo}": ${d.trabajo_realizado}`,
        destinatarios: [...sup.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })), ...(o.creada_por ? [{ usuarioId: o.creada_por, motivo: 'SOLICITANTE' as const }] : [])]
          .filter((x) => x.usuarioId !== u.id) });
      await publicarAviso(trx, { t: 'orden', id });
      return { ok: true, siguiente: siguiente[0] ?? null,
        advertencia: permisoCerrado ? null : `El permiso ${p!.codigo} sigue vigente: quedan candados en la caja u otras órdenes del bloqueo en curso.` };
    });
  });

  // ------------------------------------------------------------- LOTO de la orden (procedimiento completo, firma de prevención)
  app.post('/ordenes/:id/loto/iniciar', { preHandler: [ejecutar, exigirPermiso('loto.ejecutar')] }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaIniciarBloqueos.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => iniciarBloqueoOrden(trx, u, await ordenParaAccion(trx, u, id), { observaciones: d.observaciones ?? null, ip: req.ip }));
    return reply.status(201).send(r);
  });

  app.post('/ordenes/:id/loto/en-camino', { preHandler: prevencion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      const p = await permisoActivoOrden(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos pendientes de firma');
      if (!p.en_camino_en) await trx.updateTable('permiso_loto').set({ en_camino_por: u.id, en_camino_en: sql`clock_timestamp()` as never }).where('id', '=', p.id).execute();
      await sql`UPDATE notificacion_destinatario nd SET reconocida_en = clock_timestamp() FROM notificacion n
                 WHERE n.id = nd.notificacion_id AND n.orden_id = ${id} AND n.tipo = 'SOLICITUD_BLOQUEO' AND nd.reconocida_en IS NULL AND nd.usuario_id = ${u.id}`.execute(trx);
      await registrarEvento(trx, { tipo: 'LOTO_PREVENCION_EN_CAMINO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, maquinaId: o.maquina_id, datos: { orden: id }, ip: req.ip });
      await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId: id, maquinaId: o.maquina_id, prioridad: 'MEDIA', titulo: `Prevención en camino · ${p.codigo}`,
        cuerpo: `${nombre(u)} va en camino a revisar los bloqueos de ${o.codigo}.`, destinatarios: await ejecutoresOrden(trx, o) });
      return { ok: true };
    });
  });

  /** Los bloqueos los declara terminados el técnico de turno (eléctrico o mecánico), no el ejecutor de día. */
  app.post('/ordenes/:id/loto/terminar', { preHandler: exigirPermiso('loto.ejecutar') }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaTerminarBloqueos.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      const p = await permisoActivoOrden(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos en curso');
      if (p.terminado_en) throw new ErrorSigi(409, 'YA_TERMINADO', 'Los bloqueos ya se declararon terminados');
      if (!esTecnicoTurno(u)) throw new ErrorSigi(403, 'NO_TURNO', 'Los bloqueos los realiza y declara el técnico eléctrico o mecánico de turno');
      const caja = cajaDepartamental(p, d.caja_departamental);
      const advertencia = await revisarPuntos(trx, p);
      if (d.candado_personal) await ponerCandado(trx, p, u.id, d.candado_personal, req.ip);
      const act = await trx.updateTable('permiso_loto').set({ terminado_en: sql`clock_timestamp()` as never, candados: d.candados, llaves_en_caja: true, caja_departamental: caja,
        observaciones_tecnico: d.observaciones ?? p.observaciones_tecnico, ...datosVerificador(d, p) }).where('id', '=', p.id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_BLOQUEOS_TERMINADOS', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, maquinaId: o.maquina_id,
        observaciones: `Candados: ${d.candados}.${d.candado_personal ? ` Candado personal: ${d.candado_personal}.` : ''} Llaves en caja de bloqueo departamental${caja ? ` ${caja}` : ''}.${advertencia ? ` ${advertencia}` : ''}`, datos: { orden: id, ordenes: await ordenesPermiso(trx, p) }, ip: req.ip });
      await avisarBloqueosTerminados(trx, u, o, { ...p, caja_departamental: caja }, d.candados, advertencia);
      await avisarCajaLista(trx, p.id, u.id);
      return { ...act, advertencia };
    });
  });

  /**
   * Bloqueo pedido por otro (v0.16.0, pedido de Luis Sibada): el técnico de turno que SOLO bloquea (no es responsable ni
   * ejecutor de la orden) registra únicamente los números de candado de los puntos de su especialidad. SIGI ya sabe quién
   * pidió, para qué trabajo y qué bloquear. Cuando cada especialidad que debe bloquear registró sus candados, los bloqueos
   * quedan terminados y se avisa a prevención. Si el técnico también hace el trabajo, usa el formulario completo.
   */
  app.post('/ordenes/:id/loto/candados-bloqueo', { preHandler: exigirPermiso('loto.ejecutar') }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCandadosBloqueo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      if (!esTecnicoTurno(u)) throw new ErrorSigi(403, 'NO_TURNO', 'Los bloqueos los realizan el eléctrico y el mecánico de turno');
      if (o.responsable_id === u.id || await trx.selectFrom('orden_ejecutor').select('usuario_id').where('orden_id', '=', id).where('usuario_id', '=', u.id).executeTakeFirst()) {
        throw new ErrorSigi(409, 'TAMBIEN_EJECUTA', 'Usted también ejecuta este trabajo: declare los bloqueos con el formulario completo (permiso y verificador)');
      }
      const p = await permisoActivoOrden(trx, id);
      if (!p) throw new ErrorSigi(409, 'SIN_LOTO', 'Primero presione "Comenzar bloqueos" para avisar a prevención');
      if (p.firmado_en || p.terminado_en) throw new ErrorSigi(409, 'YA_TERMINADO', 'Los bloqueos ya se declararon terminados');
      if (p.grupal) throw new ErrorSigi(409, 'GRUPAL', 'El bloqueo grupal de la carta Gantt se declara con el formulario completo');
      const mia = (await trx.selectFrom('usuario as x').leftJoin('especialidad as e', 'e.id', 'x.especialidad_id').select('e.codigo').where('x.id', '=', u.id).executeTakeFirst())?.codigo;
      if (mia !== 'ELEC' && mia !== 'MEC') throw new ErrorSigi(403, 'SIN_ESPECIALIDAD', 'Su usuario no tiene especialidad eléctrica o mecánica');
      const esp = mia as Especialidad;
      const caja = cajaDepartamental(p, d.caja_departamental);
      if (caja !== p.caja_departamental) await trx.updateTable('permiso_loto').set({ caja_departamental: caja }).where('id', '=', p.id).execute();
      const { puntos, origen } = await puntosABloquear(trx, id, p.id);
      const mios = puntos.filter((x) => x.especialidad === esp);
      // Con procedimiento: solo sus equipos. Sin procedimiento con equipos: el técnico indica qué bloquea (Luis, 2026-12-19).
      if (origen === 'PROCEDIMIENTO' && !mios.length) throw new ErrorSigi(409, 'SIN_PUNTOS', `El procedimiento no tiene equipos que bloquee el técnico ${NOMBRE_ESPECIALIDAD[esp]} de turno`);
      if (origen === 'PROCEDIMIENTO' && d.equipos.length) throw new ErrorSigi(400, 'VALIDACION', 'Este trabajo tiene procedimiento: bloquee los equipos que indica prevención', { campos: { equipos: 'No corresponde' } });
      if (origen === 'TECNICO' && !d.puntos.length && !d.equipos.length) throw new ErrorSigi(400, 'VALIDACION', 'Indique qué equipos bloqueó, con un candado por cada uno', { campos: { equipos: 'Indique los equipos' } });
      for (const x of d.puntos) {
        const pt = puntos.find((q) => q.id === x.punto_id);
        if (!pt) throw new ErrorSigi(400, 'VALIDACION', 'Uno de los puntos no pertenece a lo que hay que bloquear en este trabajo', { campos: { puntos: 'Punto inválido' } });
        if (pt.especialidad !== esp) throw new ErrorSigi(403, 'OTRA_ESPECIALIDAD', `El punto ${pt.codigo} lo bloquea el técnico ${NOMBRE_ESPECIALIDAD[pt.especialidad]} de turno`);
      }
      const faltan = mios.filter((x) => x.obligatorio && !d.puntos.some((q) => q.punto_id === x.id));
      if (faltan.length) throw new ErrorSigi(400, 'VALIDACION', `Anote el candado de ${faltan.map((x) => x.codigo).join(', ')} (un candado por cada equipo)`, { campos: { puntos: 'Faltan candados' } });
      const repetidos = [...d.puntos, ...d.equipos].map((x) => x.candado.toUpperCase()).filter((c, i, a) => a.indexOf(c) !== i);
      if (repetidos.length) throw new ErrorSigi(400, 'VALIDACION', `Cada equipo lleva su propio candado: el ${repetidos[0]} está repetido`, { campos: { puntos: 'Candado repetido' } });
      const verificacion = 'Energía cero verificada (confirmado al registrar los candados del bloqueo pedido)';
      for (const x of d.puntos) {
        const valores = { candado: x.candado, energia_cero: true, verificacion, foto_id: null, registrado_por: u.id, registrado_en: sql`clock_timestamp()` as never };
        await trx.insertInto('loto_punto_bloqueo').values({ permiso_loto_id: p.id, punto_id: x.punto_id, ...valores })
          .onConflict((oc) => oc.columns(['permiso_loto_id', 'punto_id']).doUpdateSet(valores)).execute();
      }
      const resumen = [...d.puntos.map((x) => `${puntos.find((q) => q.id === x.punto_id)!.codigo}: ${x.candado}`), ...d.equipos.map((x) => `${x.equipo}: ${x.candado}`)].join(', ');
      const pideOtra = origen === 'TECNICO' && d.otra_especialidad;
      const fila = { usuario_id: u.id, candados: resumen.slice(0, 300), equipos: JSON.stringify(d.equipos), pide_otra: pideOtra };
      await trx.insertInto('loto_bloqueo_especialidad').values({ permiso_loto_id: p.id, especialidad: esp, ...fila })
        .onConflict((oc) => oc.columns(['permiso_loto_id', 'especialidad']).doUpdateSet({ ...fila, registrado_en: sql`clock_timestamp()` as never })).execute();
      await registrarEvento(trx, { tipo: 'LOTO_CANDADOS_ESPECIALIDAD', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, maquinaId: o.maquina_id,
        observaciones: `Técnico ${NOMBRE_ESPECIALIDAD[esp]} de turno: ${resumen}. Energía cero verificada y llaves en la caja departamental ${caja}.`, datos: { orden: id, especialidad: esp }, ip: req.ip });
      // ¿Faltan especialidades? Con procedimiento, las que tienen equipos; sin él, las que registraron y las que un técnico pidió.
      const registros = await trx.selectFrom('loto_bloqueo_especialidad').select(['especialidad', 'pide_otra']).where('permiso_loto_id', '=', p.id)
        .$if(!!p.rechazado_en, (q) => q.where('registrado_en', '>', p.rechazado_en as never)).execute();
      const hechas = registros.map((x) => x.especialidad);
      const otra = (e: Especialidad): Especialidad => (e === 'ELEC' ? 'MEC' : 'ELEC');
      const requeridas = origen === 'PROCEDIMIENTO' ? [...new Set(puntos.map((x) => x.especialidad))]
        : [...new Set([...hechas, ...registros.filter((x) => x.pide_otra).map((x) => otra(x.especialidad))])];
      const pendientes = requeridas.filter((x) => !hechas.includes(x));
      await publicarAviso(trx, { t: 'orden', id });
      if (pendientes.length) {
        const otros = (await tecnicosTurnoBloqueo(trx, o.maquina_id)).filter((x) => x !== u.id);
        await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId: id, maquinaId: o.maquina_id, prioridad: 'ALTA', titulo: `Faltan sus bloqueos · ${o.codigo} · ${p.codigo}`,
          cuerpo: `${nombre(u)} (${NOMBRE_ESPECIALIDAD[esp]}) ya registró sus candados en "${o.titulo}". Falta el técnico ${pendientes.map((x) => NOMBRE_ESPECIALIDAD[x]).join(' y ')} de turno.`,
          destinatarios: otros.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })) });
        return { terminado: false, pendientes };
      }
      const advertencia = await revisarPuntos(trx, p);
      const todos = (await trx.selectFrom('loto_bloqueo_especialidad').select(['especialidad', 'candados']).where('permiso_loto_id', '=', p.id).orderBy('especialidad').execute())
        .map((x) => `${NOMBRE_ESPECIALIDAD[x.especialidad]}: ${x.candados}`).join(' · ').slice(0, 300);
      const obs = `Metodología de bloqueo confirmada por el técnico de turno (${nombre(u)}) al registrar sus candados`;
      await trx.updateTable('permiso_loto').set({ terminado_en: sql`clock_timestamp()` as never, candados: todos, llaves_en_caja: true,
        ...datosVerificador({ metodologia: [1, 2, 3, 4, 5, 6].map((n) => ({ n, respuesta: 'SI' as const, observacion: obs })), area_solicitante: null,
          empresa: o.tipo === 'CONTRATISTA' ? 'EECC' : null }, p) }).where('id', '=', p.id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_BLOQUEOS_TERMINADOS', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, maquinaId: o.maquina_id,
        observaciones: `Candados: ${todos}. Llaves en caja de bloqueo departamental ${caja}.${advertencia ? ` ${advertencia}` : ''}`, datos: { orden: id, ordenes: await ordenesPermiso(trx, p) }, ip: req.ip });
      await avisarBloqueosTerminados(trx, u, o, { ...p, caja_departamental: caja }, todos, advertencia);
      await avisarCajaLista(trx, p.id, u.id);
      return { terminado: true, pendientes: [], advertencia };
    });
  });

  /** Firma del prevencionista (con clave o PIN): la orden pasa a ejecución. En el preventivo no existe autoverificación. */
  app.post('/ordenes/:id/loto/firmar', { preHandler: prevencion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaFirmarLoto.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      const p = await permisoActivoOrden(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos pendientes de firma');
      if (!p.terminado_en) throw new ErrorSigi(409, 'BLOQUEOS_EN_CURSO', 'El técnico aún no declara terminados los bloqueos');
      if ((await trabajadoresPermiso(trx, p)).has(u.id)) throw new ErrorSigi(409, 'FIRMA_PROPIA', 'Quien ejecuta el trabajo no puede firmar su propio permiso LOTO');
      const act = await trx.updateTable('permiso_loto').set({ firmado_por: u.id, firmado_en: sql`clock_timestamp()` as never, observaciones_prevencion: d.observaciones ?? null,
        en_camino_por: p.en_camino_por ?? u.id, en_camino_en: p.en_camino_en ?? (sql`clock_timestamp()` as never) }).where('id', '=', p.id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_FIRMADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, maquinaId: o.maquina_id, observaciones: d.observaciones ?? null,
        datos: { codigo: p.codigo, orden: id, metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      await sql`UPDATE notificacion_destinatario nd SET reconocida_en = clock_timestamp() FROM notificacion n
                 WHERE n.id = nd.notificacion_id AND n.orden_id = ${id} AND n.tipo = 'SOLICITUD_BLOQUEO' AND nd.reconocida_en IS NULL`.execute(trx);
      // Todas las órdenes cubiertas (una, o varias en el bloqueo grupal de la carta Gantt) pasan a ejecución.
      for (const oid of await ordenesPermiso(trx, p)) {
        const oc = oid === id ? o : await trx.selectFrom('orden_trabajo').selectAll().select(sql<string>`''`.as('hoy')).where('id', '=', oid).forUpdate().executeTakeFirstOrThrow();
        if (oc.estado !== 'ESPERA_BLOQUEO') continue;
        const inicia = p.grupal ? (oc.responsable_id ?? p.iniciado_por) : p.iniciado_por;
        await trx.updateTable('orden_trabajo').set({ estado: 'EN_EJECUCION', iniciada_por: inicia, iniciada_en: sql`clock_timestamp()` as never, ...versionesAplicadas(oc) }).where('id', '=', oid).execute();
        await registrarEvento(trx, { tipo: 'ORDEN_INICIADA', usuarioId: inicia, entidad: 'orden_trabajo', entidadId: oid, maquinaId: oc.maquina_id,
          observaciones: `Permiso LOTO ${p.codigo} firmado por ${nombre(u)}`, ip: req.ip });
        await crearNotificacion(trx, { tipo: 'TRABAJO_AUTORIZADO', ordenId: oid, maquinaId: oc.maquina_id, prioridad: 'MEDIA', titulo: `Inicio de trabajo autorizado · ${oc.codigo} · ${p.codigo}`,
          cuerpo: `${nombre(u)} revisó los bloqueos y firmó el permiso LOTO. Puede iniciar "${oc.titulo}".`, destinatarios: await ejecutoresOrden(trx, oc) });
        if (oid !== id) await publicarAviso(trx, { t: 'orden', id: oid });
      }
      return act;
    });
  });

  app.post('/ordenes/:id/loto/rechazar', { preHandler: prevencion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const o = await ordenParaAccion(trx, u, id);
      const p = await permisoActivoOrden(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos pendientes de firma');
      await trx.updateTable('permiso_loto').set({ rechazado_en: sql`clock_timestamp()` as never, motivo_rechazo: motivo, terminado_en: null, llaves_en_caja: false }).where('id', '=', p.id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_CORRECCION_SOLICITADA', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, maquinaId: o.maquina_id, observaciones: motivo, datos: { orden: id }, ip: req.ip });
      await crearNotificacion(trx, { tipo: 'BLOQUEO_RECHAZADO', ordenId: id, maquinaId: o.maquina_id, prioridad: 'ALTA', titulo: `Corregir bloqueos · ${o.codigo} · ${p.codigo}`,
        cuerpo: `${nombre(u)} pidió corregir los bloqueos: ${motivo}`, destinatarios: await ejecutoresOrden(trx, o) });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------- Programas de mantención (carta Gantt)
  app.get('/programas', { preHandler: ver }, async (req) => {
    const visibles = consultaMaquinas(db, req.usuario!, true).clearSelect().select('m.id');
    return db.selectFrom('programa_mantencion as p').innerJoin('usuario as u', 'u.id', 'p.creado_por').leftJoin('archivo as a', 'a.id', 'p.archivo_id')
      .select(['p.id', 'p.codigo', 'p.titulo', 'p.fecha', 'p.descripcion', 'p.requisitos_produccion', 'p.archivo_id', 'a.nombre_original as archivo_nombre', 'p.creado_en',
        sql<string>`u.nombres || ' ' || u.apellidos`.as('creado_por'),
        sql<number>`(SELECT count(*)::int FROM orden_trabajo o WHERE o.programa_id = p.id AND o.maquina_id IN (${visibles}))`.as('ordenes'),
        sql<number>`(SELECT count(*)::int FROM orden_trabajo o WHERE o.programa_id = p.id AND o.estado = 'EJECUTADA' AND o.maquina_id IN (${visibles}))`.as('ejecutadas')])
      .orderBy('p.fecha', 'desc').limit(200).execute();
  });

  async function crearPrograma(trx: Trx, u: UsuarioSesion, d: z.infer<typeof esquemaPrograma>, ip: string, tipoEvento = 'PROGRAMA_CREADO', datos?: Record<string, unknown>) {
    if (d.archivo_id && !(await trx.selectFrom('archivo').select('id').where('id', '=', d.archivo_id).executeTakeFirst())) {
      throw new ErrorSigi(400, 'VALIDACION', 'Archivo inválido', { campos: { archivo_id: 'Archivo inválido' } });
    }
    const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('PRG') AS c`.execute(trx)).rows[0]!.c;
    const p = await trx.insertInto('programa_mantencion').values({ codigo, titulo: d.titulo, fecha: d.fecha, descripcion: d.descripcion ?? null,
      requisitos_produccion: d.requisitos_produccion, archivo_id: d.archivo_id ?? null, creado_por: u.id }).returningAll().executeTakeFirstOrThrow();
    await registrarEvento(trx, { tipo: tipoEvento, usuarioId: u.id, entidad: 'programa_mantencion', entidadId: p.id, observaciones: `${codigo} · ${d.titulo}`, datos, ip });
    return p;
  }

  app.post('/programas', { preHandler: gestionar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaPrograma.parse(req.body);
    const r = await enTransaccion(db, u.id, (trx) => crearPrograma(trx, u, d, req.ip));
    return reply.status(201).send(r);
  });

  /**
   * Carta Gantt: lee el PDF subido y PROPONE el programa y sus trabajos, con máquina, responsable y especialidad sugeridos.
   * No crea nada: el supervisor revisa y confirma en /programas/importar/confirmar.
   */
  app.post('/programas/importar/analizar', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { archivo_id } = esquemaAnalizarCarta.parse(req.body);
    const a = await db.selectFrom('archivo').select(['id', 'ruta', 'tipo_mime', 'sha256', 'nombre_original', 'subido_por']).where('id', '=', archivo_id).executeTakeFirst();
    if (!a || a.subido_por !== u.id) throw noEncontrado('Archivo');
    if (a.tipo_mime !== 'application/pdf') throw new ErrorSigi(400, 'VALIDACION', 'Solo se puede leer una carta Gantt en PDF', { campos: { archivo_id: 'El archivo no es PDF' } });
    const datos = await readFile(join(resolve(config.dirArchivos), a.ruta));
    if (createHash('sha256').update(datos).digest('hex') !== a.sha256) throw new ErrorSigi(500, 'INTEGRIDAD', 'El archivo no coincide con su huella registrada');
    let carta;
    try {
      carta = interpretarCartaGantt(await textosPdf(new Uint8Array(datos)));
    } catch (e) {
      req.log.warn({ err: e, archivo_id }, 'No se pudo leer la carta Gantt');
      throw new ErrorSigi(400, 'PDF_ILEGIBLE', 'No se pudo leer el PDF. Verifique que no esté dañado ni protegido con contraseña.');
    }
    // Orden fijo (por nombre): una fila para varias máquinas se divide siempre en el mismo orden.
    const maquinas = await consultaMaquinas(db, u).clearSelect().select(['m.id', 'm.nombre', 'm.codigo', 'nv.planta_id']).orderBy('m.nombre').orderBy('m.codigo').execute();
    const plantas = [...new Set(maquinas.map((m) => m.planta_id))];
    const tecnicos = plantas.length ? (await sql<{ id: string; nombres: string; apellidos: string; especialidad_id: string | null }>`
      SELECT DISTINCT u.id, u.nombres, u.apellidos, u.especialidad_id FROM usuario u JOIN usuario_alcance ua ON ua.usuario_id = u.id
       WHERE u.activo AND sigi_tiene_permiso(u.id, 'orden.ejecutar') AND ua.planta_id = ANY(${plantas}::uuid[])
       ORDER BY u.apellidos, u.nombres`.execute(db)).rows : [];
    const conocimiento: Conocimiento[] = plantas.length ? await db.selectFrom('carta_conocimiento')
      .select(['tipo', 'contexto', 'clave', 'maquina_id', 'usuario_id']).where('activo', '=', true).where('planta_id', 'in', plantas).execute() : [];
    const esp = await db.selectFrom('especialidad').select(['id', 'codigo']).execute();
    const espCodigo = (c: string | null) => (c ? esp.find((e) => e.codigo === c)?.id ?? null : null);
    const { contexto, lineas: resueltas } = resolverCarta(carta, maquinas, tecnicos, conocimiento);
    const lineas = resueltas.map((l, i) => {
      const conUsuario = l.personas.filter((p) => p.usuario);
      const responsable = conUsuario[0]?.usuario ?? null;
      const especialidad_id = responsable?.especialidad_id ?? espCodigo(l.especialidad);
      const bloqueoPrevio = carta.lineas.find((b) => b.es_bloqueo && b.equipo === l.equipo && b.grupo === l.grupo && b.descripcion !== l.descripcion);
      const detalle = [l.seccion ? `Sección: ${l.seccion}` : null, l.n_ejecutores ? `Ejecutores: ${l.n_ejecutores}` : null,
        l.orden_servicio ? `Nº OS: ${l.orden_servicio}` : null, `Fila ${l.fila} de la carta Gantt`,
        l.division ? `La carta la indica para ${l.division.de} máquinas; esta es la parte ${l.division.parte} de ${l.division.de}` : null,
        bloqueoPrevio && !l.es_bloqueo ? `Bloqueo previo en la carta: ${bloqueoPrevio.descripcion} (${bloqueoPrevio.ejecutores ?? 'sin ejecutor'})` : null].filter(Boolean).join(' · ');
      return {
        n: i + 1, ...l, incluir: !l.es_bloqueo, responsable_id: responsable?.id ?? null, especialidad_id,
        especialidad_supuesta: !responsable?.especialidad_id && l.especialidad_supuesta,
        ejecutores_ids: [...new Set(conUsuario.filter((p) => p.usuario!.id !== responsable?.id).map((p) => p.usuario!.id))],
        sin_usuario: l.personas.filter((p) => !p.usuario).map((p) => p.texto),
        duracion_estimada_min: l.horas ? Math.round(l.horas * 60) : 60, duracion_supuesta: !l.horas, requiere_loto: true,
        descripcion_orden: detalle || null,
        personas: l.personas.map((p) => ({ texto: p.texto, usuario_id: p.usuario?.id ?? null, usuario: p.usuario ? `${p.usuario.nombres} ${p.usuario.apellidos}` : null, origen: p.origen })),
      };
    });
    return { archivo: { id: a.id, nombre: a.nombre_original }, titulo: carta.titulo, fecha: carta.fecha, encabezados: carta.encabezados,
      requisitos_produccion: carta.requisitos_produccion, advertencias: carta.advertencias, jornada: carta.jornada,
      contexto: contexto.map((id) => ({ id, nombre: maquinas.find((m) => m.id === id)!.nombre })),
      tecnicos: tecnicos.map((t) => ({ id: t.id, nombre: `${t.nombres} ${t.apellidos}` })),
      filas_carta: carta.lineas.length, lineas };
  });

  /**
   * Guarda lo que el supervisor decidió donde la carta no alcanzaba, para que la próxima carta salga sola.
   * Solo máquinas visibles para el supervisor y técnicos que pueden ejecutar órdenes en esa planta.
   */
  async function aprenderDeCarta(trx: Trx, u: UsuarioSesion, programaId: string, d: z.infer<typeof esquemaConfirmarCarta>, ip: string) {
    const a = d.aprendizaje!;
    const contexto = [...new Set(a.contexto)].sort().join(',');
    const maqs = await consultaMaquinas(trx as unknown as Db, u).clearSelect().select(['m.id', 'nv.planta_id']).execute();
    const plantaDe = (id: string) => maqs.find((m) => m.id === id)?.planta_id;
    const guardar = async (tipo: Conocimiento['tipo'], planta_id: string, ctx: string, clave: string, valor: { maquina_id?: string; usuario_id?: string }) => {
      const prev = await trx.selectFrom('carta_conocimiento').select(['id', 'maquina_id', 'usuario_id']).where('activo', '=', true)
        .where('planta_id', '=', planta_id).where('tipo', '=', tipo).where('contexto', '=', ctx).where('clave', '=', clave).executeTakeFirst();
      if (prev && (prev.maquina_id ?? null) === (valor.maquina_id ?? null) && (prev.usuario_id ?? null) === (valor.usuario_id ?? null)) {
        await trx.updateTable('carta_conocimiento').set({ veces: sql`veces + 1`, actualizado_en: sql`now()`, ultimo_programa_id: programaId }).where('id', '=', prev.id).execute();
        return;
      }
      if (prev) {
        // El supervisor corrigió lo aprendido: la entrada anterior se desactiva (queda su historia) y rige la nueva.
        await trx.updateTable('carta_conocimiento').set({ activo: false, olvidado_por: u.id, olvidado_en: sql`now()` }).where('id', '=', prev.id).execute();
      }
      await trx.insertInto('carta_conocimiento').values({ planta_id, tipo, contexto: ctx, clave, maquina_id: valor.maquina_id ?? null, usuario_id: valor.usuario_id ?? null,
        aprendido_por: u.id, ultimo_programa_id: programaId }).execute();
    };
    let n = 0;
    const porEquipo = new Map<string, Set<string>>();
    for (const t of a.tareas) {
      const planta = plantaDe(t.maquina_id);
      if (!planta) throw new ErrorSigi(400, 'VALIDACION', 'Máquina inválida en lo aprendido de la carta');
      await guardar('TAREA', planta, contexto, `${claveTexto(t.equipo)}|${claveTexto(t.descripcion)}`, { maquina_id: t.maquina_id }); n++;
      if (t.equipo && claveTexto(t.equipo)) {
        const k = claveTexto(t.equipo);
        porEquipo.set(k, (porEquipo.get(k) ?? new Set()).add(t.maquina_id));
      }
    }
    // Un equipo se recuerda solo si todas sus tareas de esta carta (también las que la carta sí decía) fueron a la misma máquina.
    for (const o of d.ordenes) {
      const k = claveTexto(o.equipo);
      if (k && porEquipo.has(k)) porEquipo.get(k)!.add(o.maquina_id);
    }
    for (const [equipo, ids] of porEquipo) {
      if (ids.size !== 1) continue;
      const id = [...ids][0]!;
      await guardar('EQUIPO', plantaDe(id)!, contexto, equipo, { maquina_id: id }); n++;
    }
    const plantas = [...new Set(maqs.map((m) => m.planta_id))];
    for (const p of a.personas) {
      const t = await sql<{ planta_id: string }>`SELECT ua.planta_id FROM usuario u JOIN usuario_alcance ua ON ua.usuario_id = u.id
        WHERE u.id = ${p.usuario_id} AND u.activo AND sigi_tiene_permiso(u.id, 'orden.ejecutar') AND ua.planta_id = ANY(${plantas}::uuid[])`.execute(trx);
      if (!t.rows.length) throw new ErrorSigi(400, 'VALIDACION', `"${p.texto}": el usuario elegido no es un técnico de la planta`);
      for (const planta of new Set(t.rows.map((r) => r.planta_id))) { await guardar('PERSONA', planta, '', claveTexto(p.texto), { usuario_id: p.usuario_id }); n++; }
    }
    if (n) await registrarEvento(trx, { tipo: 'CARTA_CONOCIMIENTO', usuarioId: u.id, entidad: 'programa_mantencion', entidadId: programaId,
      observaciones: `SIGI recordará ${a.tareas.length} tarea(s) y ${a.personas.length} nombre(s) para las próximas cartas`, datos: { tareas: a.tareas.length, personas: a.personas.length, contexto }, ip });
  }

  /** Crea el programa y las órdenes que el supervisor revisó y confirmó, todo o nada. */
  app.post('/programas/importar/confirmar', { preHandler: gestionar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaConfirmarCarta.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const p = await crearPrograma(trx, u, d.programa, req.ip, 'PROGRAMA_IMPORTADO', { ordenes: d.ordenes.length, archivo_id: d.programa.archivo_id ?? null });
      const ordenes = [];
      for (const [i, o] of d.ordenes.entries()) {
        try {
          const { carta_fila, ...datosOrden } = o;
          const creada = await crearOrden(trx, u, { ...datosOrden, programa_id: p.id, fecha_programada: p.fecha }, req.ip, p.fecha);
          if (carta_fila) await trx.updateTable('orden_trabajo').set({ carta_fila }).where('id', '=', creada.id).execute();
          ordenes.push(creada);
        } catch (e) {
          if (e instanceof ErrorSigi && e.detalles && typeof e.detalles === 'object' && 'campos' in e.detalles) {
            const campos = Object.fromEntries(Object.entries((e.detalles as { campos: Record<string, string> }).campos).map(([k, v]) => [`ordenes.${i}.${k}`, v]));
            throw new ErrorSigi(e.status, e.codigo, `Trabajo ${i + 1} (${o.titulo}): ${e.message}`, { campos });
          }
          throw e;
        }
      }
      if (d.aprendizaje) await aprenderDeCarta(trx, u, p.id, d, req.ip);
      return { ...p, ordenes: ordenes.length };
    });
    return reply.status(201).send(r);
  });

  /** Lo que SIGI aprendió de las cartas Gantt (para revisarlo y olvidar lo que esté mal). */
  app.get('/programas/conocimiento', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!;
    const plantas = (await consultaMaquinas(db, u).clearSelect().select('nv.planta_id').execute()).map((m) => m.planta_id);
    if (!plantas.length) return [];
    const filas = await db.selectFrom('carta_conocimiento as c').innerJoin('usuario as a', 'a.id', 'c.aprendido_por')
      .leftJoin('maquina as m', 'm.id', 'c.maquina_id').leftJoin('usuario as t', 't.id', 'c.usuario_id')
      .select(['c.id', 'c.tipo', 'c.contexto', 'c.clave', 'c.veces', 'c.aprendido_en', 'c.actualizado_en', 'm.nombre as maquina',
        sql<string | null>`t.nombres || ' ' || t.apellidos`.as('usuario'), sql<string>`a.nombres || ' ' || a.apellidos`.as('aprendido_por')])
      .where('c.activo', '=', true).where('c.planta_id', 'in', [...new Set(plantas)]).orderBy('c.tipo').orderBy('c.clave').limit(1000).execute();
    const ids = [...new Set(filas.flatMap((f) => (f.contexto ? f.contexto.split(',') : [])))];
    const nombres = ids.length ? await db.selectFrom('maquina').select(['id', 'nombre']).where('id', 'in', ids).execute() : [];
    return filas.map((f) => ({ ...f, contexto: f.contexto ? f.contexto.split(',').map((id) => nombres.find((n) => n.id === id)?.nombre ?? '?').join(' / ') : '' }));
  });

  app.post('/programas/conocimiento/:id/olvidar', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const plantas = (await consultaMaquinas(trx as unknown as Db, u).clearSelect().select('nv.planta_id').execute()).map((m) => m.planta_id);
      const c = await trx.selectFrom('carta_conocimiento').select(['id', 'tipo', 'clave', 'planta_id']).where('id', '=', id).where('activo', '=', true).executeTakeFirst();
      if (!c || !plantas.includes(c.planta_id)) throw noEncontrado('Dato aprendido');
      await trx.updateTable('carta_conocimiento').set({ activo: false, olvidado_por: u.id, olvidado_en: sql`now()` }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'CARTA_CONOCIMIENTO_OLVIDADO', usuarioId: u.id, entidad: 'carta_conocimiento', entidadId: id, observaciones: `${c.tipo} · ${c.clave}`, ip: req.ip });
      return { ok: true };
    });
  });

  app.get('/programas/:id', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const p = await db.selectFrom('programa_mantencion as p').leftJoin('archivo as a', 'a.id', 'p.archivo_id').selectAll('p').select('a.nombre_original as archivo_nombre')
      .where('p.id', '=', id).executeTakeFirst();
    if (!p) throw noEncontrado('Programa');
    const ordenes = await columnasOrden(db).select(['o.equipo', 'o.ejecutores', sql<string | null>`to_char(o.hora_inicio, 'HH24:MI')`.as('hora_inicio'), sql<string | null>`to_char(o.hora_fin, 'HH24:MI')`.as('hora_fin')])
      .where('o.programa_id', '=', id).where('o.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id'))
      .orderBy('o.hora_inicio').orderBy('o.equipo').orderBy('o.creada_en').execute();
    const bloqueos = await db.selectFrom('permiso_loto as l').innerJoin('usuario as t', 't.id', 'l.iniciado_por').innerJoin('maquina as m', 'm.id', 'l.maquina_id')
      .leftJoin('orden_trabajo as ot', 'ot.id', 'l.orden_id')
      .select(['l.id', 'l.codigo', 'l.maquina_id', 'm.nombre as maquina', 'l.iniciado_en', 'l.terminado_en', 'l.firmado_en', 'l.retiro_declarado_en',
        'l.grupal', 'l.caja_departamental', 'l.orden_id', 'ot.titulo as orden_titulo',
        sql<string>`t.nombres || ' ' || t.apellidos`.as('pedido_por'),
        sql<string[]>`CASE WHEN l.orden_id IS NOT NULL THEN ARRAY[ot.codigo] ELSE ARRAY(SELECT oc.codigo FROM permiso_loto_orden po JOIN orden_trabajo oc ON oc.id = po.orden_id WHERE po.permiso_loto_id = l.id ORDER BY oc.codigo) END`.as('ordenes')])
      .where((eb) => eb.or([eb('l.programa_id', '=', id), eb('l.orden_id', 'in', eb.selectFrom('orden_trabajo').select('id').where('programa_id', '=', id))])).where('l.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id')).orderBy('l.iniciado_en').execute();
    return { ...p, ordenes, bloqueos };
  });

  /**
   * Bloqueos de la carta Gantt por trabajo (v0.17.0, pedido de Luis Sibada 2026-12-19): cada trabajo elegido lleva su propio
   * permiso LOTO y su propia caja departamental, porque los trabajos de una detención no siempre son en la misma zona de la
   * máquina. Qué bloquear lo dice el procedimiento de cada trabajo o, si no lo hay, lo decide el técnico de turno.
   * Reemplaza al bloqueo grupal (un permiso para varios trabajos), que ya no se crea.
   */
  app.post('/programas/:id/bloqueos', { preHandler: exigirPermiso('preventivo.gestionar', 'loto.ejecutar') }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaBloqueosPrograma.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const prog = await trx.selectFrom('programa_mantencion').select(['id', 'codigo', 'titulo']).where('id', '=', id).executeTakeFirst();
      if (!prog) throw noEncontrado('Programa');
      const ids = [...new Set(d.ordenes_ids)];
      const creados: Awaited<ReturnType<typeof iniciarBloqueoOrden>>[] = [];
      const ordenes: Orden[] = [];
      for (const oid of ids) {
        const o = await ordenParaAccion(trx, u, oid).catch(() => { throw new ErrorSigi(400, 'VALIDACION', 'Alguna orden no existe', { campos: { ordenes_ids: 'Orden inválida' } }); });
        if (o.programa_id !== id) throw new ErrorSigi(400, 'VALIDACION', `La orden ${o.codigo} no es de este programa`, { campos: { ordenes_ids: 'Orden de otro programa' } });
        ordenes.push(o);
      }
      for (const o of ordenes) creados.push(await iniciarBloqueoOrden(trx, u, o, { observaciones: d.observaciones ?? null, ip: req.ip, programa: prog }));
      // Prevención recibe un solo aviso con la lista: un permiso y una caja por trabajo.
      const prev = [...new Set(creados.flatMap((c) => c.prevencionistas))];
      const maquinas = await trx.selectFrom('maquina').select(['id', 'nombre']).where('id', 'in', [...new Set(ordenes.map((o) => o.maquina_id))]).execute();
      const lista = ordenes.map((o, k) => `${creados[k]!.codigo} → ${o.codigo} ${o.titulo} (${maquinas.find((m) => m.id === o.maquina_id)?.nombre ?? ''})`);
      await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId: ordenes[0]!.id, maquinaId: ordenes[0]!.maquina_id, prioridad: 'ALTA', requiereReconocimiento: true,
        titulo: `${creados.length} permiso(s) LOTO · programa ${prog.codigo}`,
        cuerpo: `${nombre(u)} pidió los bloqueos de ${creados.length} trabajo(s) del programa ${prog.codigo}, cada uno con su permiso y su caja departamental: ${lista.join('; ')}. Revise y firme cada uno en terreno.`,
        destinatarios: prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
      return { permisos: creados.map((c) => ({ id: c.id, codigo: c.codigo, orden_id: c.orden_id, orden_codigo: c.orden_codigo })),
        prevencionistas_notificados: prev.length, tecnicos_turno_notificados: Math.max(0, ...creados.map((c) => c.tecnicos_turno_notificados)) };
    });
    return reply.status(201).send(r);
  });

  void destinatariosOrden;
};
