import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaAnularTrabajoContratista, esquemaRecibirArea, esquemaTrabajoContratista } from '@sigi/shared';
import { verificarCredencial } from '../../core/credencial';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { hashPassword } from '../../core/password';
import { consultaMaquinas } from '../activos/consultas';
import { crearNotificacion, prevencionistasDestino, publicarAviso } from '../notificaciones/servicio';
import { codigoOrden } from '../preventivo/servicio';
import { reconocerTareaTipo, tareaDeFamilia } from '../prevencion/tarea-tipo';
import { codigoLegible, nuevoCodigoAcceso, seguridadDelTrabajo, venceCodigo } from './servicio';

const idParam = z.object({ id: z.string().uuid() });
const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;
const fechaChile = (d: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(d));

/** Datos del trabajo con su empresa, responsable, orden, máquina y permiso de trabajo (lista y detalle). */
export const consultaTrabajos = (db: Db | Trx) => db.selectFrom('trabajo_contratista as t')
  .innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id')
  .innerJoin('trabajador_contratista as r', 'r.id', 't.responsable_id')
  .innerJoin('orden_trabajo as o', 'o.id', 't.orden_id')
  .innerJoin('maquina as m', 'm.id', 'o.maquina_id')
  .innerJoin('tipo_permiso_trabajo as tp', 'tp.id', 't.tipo_permiso_id')
  .leftJoin('permiso_trabajo as pt', 'pt.id', 't.permiso_trabajo_id')
  .select(['t.id', 't.codigo', 't.estado', 't.empresa_id', 't.responsable_id', 't.tipo_permiso_id', 't.ubicacion', 't.inicio_previsto', 't.fin_previsto',
    't.acceso_vence_en', 't.acceso_generado_en', 't.enviado_en', 't.instruccion_declarada', 't.observaciones_contratista', 't.permiso_trabajo_id', 't.motivo_anulacion',
    't.creado_en', 't.orden_id', 'e.razon_social as empresa', 'e.rut as empresa_rut', 'e.estado as empresa_estado', 'r.rut as responsable_rut',
    sql<string>`r.nombres || ' ' || r.apellidos`.as('responsable'), 'o.codigo as orden_codigo', 'o.titulo', 'o.descripcion', 'o.estado as orden_estado',
    'o.requiere_loto', 'o.maquina_id', 'o.matriz_familia_id', 'o.procedimiento_familia_id', 'm.nombre as maquina',
    sql<string>`coalesce((SELECT string_agg(x2.nombre, ' + ' ORDER BY x2.exige_loto DESC, x2.nombre) FROM trabajo_contratista_tipo_permiso y2 JOIN tipo_permiso_trabajo x2 ON x2.id = y2.tipo_permiso_id WHERE y2.trabajo_id = t.id), tp.nombre)`.as('tipo_permiso'),
    'tp.exige_loto',
    'tp.requisitos as requisitos_tipo', 'pt.codigo as permiso_codigo', 'pt.estado as permiso_estado', 'pt.correccion_motivo', 'pt.motivo_rechazo',
    'pt.observaciones_prevencion', 'pt.autorizado_hasta',
    't.bloqueo_solicitado_en', 't.iniciado_en', 't.finalizado_en', 't.trabajo_realizado', 't.observaciones_cierre_contratista', 't.area_recibida_en', 't.observaciones_recepcion',
    't.creado_por', sql<string | null>`(SELECT u.nombres || ' ' || u.apellidos FROM usuario u WHERE u.id = t.area_recibida_por)`.as('area_recibida_por'),
    sql<string>`(SELECT u.nombres || ' ' || u.apellidos FROM usuario u WHERE u.id = t.creado_por)`.as('programado_por')]);

/**
 * Todos los permisos de trabajo que exige el trabajo (v0.9.0): un tipo por fila, con su origen (tarea tipo de prevención o
 * supervisor), sus requisitos y el permiso solicitado para ese tipo, si ya existe.
 */
export async function permisosDelTrabajo(db: Db | Trx, trabajoId: string) {
  return db.selectFrom('trabajo_contratista_tipo_permiso as x').innerJoin('tipo_permiso_trabajo as tp', 'tp.id', 'x.tipo_permiso_id')
    .leftJoin('permiso_trabajo as pt', 'pt.id', 'x.permiso_trabajo_id')
    .select(['x.tipo_permiso_id', 'x.origen', 'tp.codigo as tipo_codigo', 'tp.nombre as tipo', 'tp.exige_loto', 'tp.requisitos', 'x.permiso_trabajo_id',
      'pt.codigo as permiso_codigo', 'pt.estado as permiso_estado', 'pt.correccion_motivo', 'pt.motivo_rechazo', 'pt.autorizado_hasta',
      sql<boolean>`(pt.estado = 'AUTORIZADO' AND pt.autorizado_hasta > clock_timestamp())`.as('vigente')])
    .where('x.trabajo_id', '=', trabajoId).orderBy('tp.exige_loto', 'desc').orderBy('tp.nombre').execute();
}

/** Bloqueo LOTO vigente de la orden del trabajo (o el último, si ya se cerró) con sus candados. */
export async function lotoDelTrabajo(db: Db | Trx, ordenId: string) {
  const p = await db.selectFrom('permiso_loto').select(['id', 'codigo', 'creado_en', 'terminado_en', 'firmado_en', 'retiro_declarado_en', 'rechazado_en', 'motivo_rechazo',
    sql<string>`(SELECT u.nombres || ' ' || u.apellidos FROM usuario u WHERE u.id = permiso_loto.iniciado_por)`.as('iniciado_por'),
    sql<string | null>`(SELECT u.nombres || ' ' || u.apellidos FROM usuario u WHERE u.id = permiso_loto.firmado_por)`.as('firmado_por')])
    .where((eb) => eb.or([eb('orden_id', '=', ordenId), eb('id', 'in', eb.selectFrom('permiso_loto_orden').select('permiso_loto_id').where('orden_id', '=', ordenId))]))
    .orderBy('creado_en', 'desc').executeTakeFirst();
  if (!p) return null;
  const candados = await db.selectFrom('loto_candado_personal as c').leftJoin('usuario as u', 'u.id', 'c.usuario_id').leftJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id')
    .select(['c.id', 'c.tipo', 'c.candado', 'c.colocado_en', 'c.retirado_en', 'c.retiro_modo', 'c.trabajador_contratista_id',
      sql<string>`coalesce(u.nombres || ' ' || u.apellidos, w.nombres || ' ' || w.apellidos)`.as('dueno')])
    .where('c.permiso_loto_id', '=', p.id).orderBy('c.colocado_en').execute();
  return { ...p, candados };
}

/**
 * Etapa 6 parte 2 · Trabajos de contratistas programados por la planta (11.1). Cada trabajo es una orden de trabajo de
 * tipo CONTRATISTA (comparte máquina, matriz, procedimiento, LOTO y permisos) y tiene un código temporal de acceso
 * al portal que el supervisor entrega al responsable de la empresa, junto con el QR.
 */
export const rutasTrabajosContratistas: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const ver = exigirPermiso('contratistas.trabajos.programar', 'admin.contratistas.gestionar', 'contratistas.revisar', 'supervision.panel');
  const programar = exigirPermiso('contratistas.trabajos.programar');

  async function trabajoVisible(dbx: Db | Trx, u: UsuarioSesion, id: string) {
    const t = await consultaTrabajos(dbx).where('t.id', '=', id).executeTakeFirst();
    if (!t || !(await consultaMaquinas(dbx as Db, u, true).where('m.id', '=', t.maquina_id).executeTakeFirst())) throw noEncontrado('Trabajo de contratista');
    return t;
  }

  app.get('/contratistas/trabajos', { preHandler: ver }, async (req) => {
    const u = req.usuario!;
    const { abiertos } = z.object({ abiertos: z.enum(['true', 'false']).optional() }).parse(req.query);
    const visibles = (await consultaMaquinas(db, u, true).execute()).map((m) => m.id);
    if (!visibles.length) return [];
    let q = consultaTrabajos(db).where('o.maquina_id', 'in', visibles);
    if (abiertos === 'true') q = q.where('t.estado', 'not in', ['CERRADO', 'ANULADO']);
    return q.orderBy('t.inicio_previsto', 'desc').limit(300).execute();
  });

  app.get('/contratistas/trabajos/:id', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const t = await trabajoVisible(db, u, id);
    const personal = await db.selectFrom('trabajo_contratista_trabajador as x').innerJoin('trabajador_contratista as w', 'w.id', 'x.trabajador_id')
      .select(['w.id', 'w.rut', 'w.nombres', 'w.apellidos', 'w.cargo', 'w.induccion_vigente_hasta']).where('x.trabajo_id', '=', id).orderBy('w.apellidos').execute();
    const eventos = await db.selectFrom('evento as ev').leftJoin('usuario as us', 'us.id', 'ev.usuario_id')
      .select(['ev.id', 'ev.tipo', 'ev.ocurrido_en', 'ev.observaciones', sql<string | null>`us.nombres || ' ' || us.apellidos`.as('usuario')])
      .where('ev.entidad', '=', 'trabajo_contratista').where('ev.entidad_id', '=', id).orderBy('ev.ocurrido_en').execute();
    const evidencias = await db.selectFrom('trabajo_contratista_archivo as x').innerJoin('archivo as a', 'a.id', 'x.archivo_id')
      .select(['x.archivo_id', 'x.descripcion', 'x.agregado_en', 'a.nombre_original', 'a.tipo_mime']).where('x.trabajo_id', '=', id).orderBy('x.agregado_en').execute();
    return { ...t, personal, eventos, evidencias, loto: await lotoDelTrabajo(db, t.orden_id), seguridad: await seguridadDelTrabajo(db, t), permisos: await permisosDelTrabajo(db, id),
      yo: { puede_programar: u.permisos.has('contratistas.trabajos.programar') && !['CERRADO', 'ANULADO'].includes(t.estado),
        puede_recibir: u.permisos.has('contratistas.trabajos.programar') && t.estado === 'FINALIZADO' } };
  });

  /** Programar el trabajo: crea la orden de tipo CONTRATISTA y entrega el código de acceso (se muestra una sola vez). */
  app.post('/contratistas/trabajos', { preHandler: programar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaTrabajoContratista.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      if (!(await consultaMaquinas(trx as unknown as Db, u).where('m.id', '=', d.maquina_id).executeTakeFirst())) throw noEncontrado('Máquina');
      const e = await trx.selectFrom('empresa_contratista').selectAll().where('id', '=', d.empresa_id).executeTakeFirst();
      if (!e) throw noEncontrado('Empresa contratista');
      if (e.estado !== 'ACTIVA') throw new ErrorSigi(409, 'EMPRESA_NO_ACTIVA', e.estado === 'PENDIENTE' ? 'La empresa aún no está aprobada' : `La empresa está suspendida: ${e.motivo_estado ?? ''}`.trim());
      const resp = await trx.selectFrom('trabajador_contratista').selectAll().where('id', '=', d.responsable_id).where('empresa_id', '=', e.id).executeTakeFirst();
      if (!resp || !resp.activo) throw new ErrorSigi(400, 'VALIDACION', 'El responsable debe ser personal activo de la empresa', { campos: { responsable_id: 'Responsable inválido' } });
      // Permisos exigidos: los de la tarea tipo (procedimiento de prevención) más los que agregue el supervisor; nunca menos.
      // Si no se eligió la tarea, SIGI la reconoce por el nombre del trabajo.
      const reconocida = d.procedimiento_familia_id ? null : await reconocerTareaTipo(trx, d.maquina_id, d.titulo);
      if (reconocida) Object.assign(d, { procedimiento_familia_id: reconocida.familia_id, matriz_familia_id: d.matriz_familia_id ?? reconocida.matriz_familia_id ?? undefined });
      const tt = reconocida ?? (d.procedimiento_familia_id ? await tareaDeFamilia(trx, d.procedimiento_familia_id, d.maquina_id) : null);
      const delProcedimiento = tt?.tipos_permiso.map((t) => t.id) ?? [];
      const lotoTarea = tt?.exige_loto ?? false;
      const idsTipos = [...new Set([...delProcedimiento, ...d.tipos_permiso, ...(d.tipo_permiso_id ? [d.tipo_permiso_id] : [])])];
      if (!idsTipos.length) throw new ErrorSigi(400, 'VALIDACION', 'Indique al menos un permiso de trabajo', { campos: { tipos_permiso: 'Elija los permisos que exige el trabajo' } });
      const tipos = await trx.selectFrom('tipo_permiso_trabajo').selectAll().where('id', 'in', idsTipos).where('activo', '=', true).execute();
      if (tipos.length !== idsTipos.length) throw new ErrorSigi(400, 'VALIDACION', 'Hay tipos de permiso inválidos o inactivos', { campos: { tipos_permiso: 'Tipo inválido' } });
      const tipo = tipos.find((t) => t.exige_loto) ?? tipos.find((t) => t.id === idsTipos[0])!;
      for (const [campo, tabla] of [['matriz_familia_id', 'matriz_riesgo'], ['procedimiento_familia_id', 'procedimiento_trabajo']] as const) {
        const fam = d[campo];
        if (fam && !(await trx.selectFrom(tabla).select('id').where('familia_id', '=', fam).where('estado', '=', 'VIGENTE').executeTakeFirst())) {
          throw new ErrorSigi(400, 'VALIDACION', 'Elija una matriz o un procedimiento con versión vigente', { campos: { [campo]: 'Sin versión vigente' } });
        }
      }
      const minutos = Math.min(10080, Math.max(1, Math.round((new Date(d.fin_previsto).getTime() - new Date(d.inicio_previsto).getTime()) / 60_000)));
      const o = await trx.insertInto('orden_trabajo').values({ codigo: await codigoOrden(trx), maquina_id: d.maquina_id, tipo: 'CONTRATISTA', titulo: d.titulo,
        descripcion: d.descripcion ?? null, especialidad_id: d.especialidad_id ?? null, responsable_id: null, fecha_programada: fechaChile(d.inicio_previsto),
        duracion_estimada_min: minutos, requiere_loto: tipos.some((t) => t.exige_loto) || lotoTarea || d.requiere_loto, creada_por: u.id,
        matriz_familia_id: d.matriz_familia_id ?? null, procedimiento_familia_id: d.procedimiento_familia_id ?? null }).returningAll().executeTakeFirstOrThrow();
      const codigoAcceso = nuevoCodigoAcceso();
      const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('CTR') AS c`.execute(trx)).rows[0]!.c;
      const t = await trx.insertInto('trabajo_contratista').values({ codigo, orden_id: o.id, empresa_id: e.id, responsable_id: resp.id, tipo_permiso_id: tipo.id,
        ubicacion: d.ubicacion ?? null, inicio_previsto: d.inicio_previsto, fin_previsto: d.fin_previsto, token_hash: await hashPassword(codigoAcceso),
        acceso_vence_en: venceCodigo(d.fin_previsto), acceso_generado_por: u.id, creado_por: u.id }).returning(['id', 'codigo', 'acceso_vence_en']).executeTakeFirstOrThrow();
      await trx.insertInto('trabajo_contratista_tipo_permiso').values(idsTipos.map((x) => ({ trabajo_id: t.id, tipo_permiso_id: x,
        origen: delProcedimiento.includes(x) ? 'PROCEDIMIENTO' as const : 'SUPERVISOR' as const }))).execute();
      await registrarEvento(trx, { tipo: 'ORDEN_CREADA', usuarioId: u.id, entidad: 'orden_trabajo', entidadId: o.id, maquinaId: o.maquina_id, observaciones: `${o.codigo} · contratista ${e.razon_social}`, ip: req.ip });
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_PROGRAMADO', usuarioId: u.id, entidad: 'trabajo_contratista', entidadId: t.id, maquinaId: o.maquina_id,
        observaciones: `${e.razon_social} · ${d.titulo}`, datos: { orden: o.codigo, responsable: resp.rut, permisos: tipos.map((x) => x.codigo) }, ip: req.ip });
      await publicarAviso(trx, { t: 'orden', id: o.id });
      return { id: t.id, codigo: t.codigo, orden_codigo: o.codigo, codigo_acceso: codigoLegible(codigoAcceso), acceso_vence_en: t.acceso_vence_en };
    });
    return reply.status(201).send(r);
  });

  /** Nuevo código de acceso (el anterior deja de servir y se cierran las sesiones abiertas del portal). */
  app.post('/contratistas/trabajos/:id/codigo', { preHandler: programar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const t = await trabajoVisible(trx, u, id);
      if (['CERRADO', 'ANULADO'].includes(t.estado)) throw new ErrorSigi(409, 'ESTADO', 'El trabajo está cerrado');
      const c = nuevoCodigoAcceso();
      const vence = venceCodigo(t.fin_previsto);
      await trx.updateTable('trabajo_contratista').set({ token_hash: await hashPassword(c), acceso_vence_en: vence, acceso_generado_por: u.id,
        acceso_generado_en: sql`clock_timestamp()` as never, acceso_intentos: 0, acceso_bloqueado_hasta: null }).where('id', '=', id).execute();
      await trx.updateTable('sesion_contratista').set({ revocada_en: sql`clock_timestamp()` as never }).where('trabajo_id', '=', id).where('revocada_en', 'is', null).execute();
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_CODIGO', usuarioId: u.id, entidad: 'trabajo_contratista', entidadId: id, maquinaId: t.maquina_id, ip: req.ip });
      return { codigo_acceso: codigoLegible(c), acceso_vence_en: vence };
    });
  });


  /**
   * Inspección final y recepción del área (11.4): el supervisor confirma con su clave o PIN que inspeccionó el área y el
   * equipo. Exige que el bloqueo LOTO esté cerrado (todos los candados fuera, el del supervisor último); cierra el
   * permiso de trabajo y el trabajo de contratista, y avisa a prevención.
   */
  app.post('/contratistas/trabajos/:id/recibir', { preHandler: programar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaRecibirArea.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      await trx.selectFrom('trabajo_contratista').select('id').where('id', '=', id).forUpdate().execute();
      const t = await trabajoVisible(trx, u, id);
      if (t.estado !== 'FINALIZADO') throw new ErrorSigi(409, 'ESTADO', 'La contratista aún no finaliza el trabajo');
      const abierto = await trx.selectFrom('permiso_loto').select(['codigo']).where('id', '=', sql<string>`sigi_permiso_activo_orden(${t.orden_id}::uuid)`).executeTakeFirst();
      if (abierto) throw new ErrorSigi(409, 'LOTO_ABIERTO', `El bloqueo ${abierto.codigo} sigue abierto: tras la inspección, el supervisor retira su candado (último) para cerrarlo`);
      for (const pt of (await permisosDelTrabajo(trx, id)).filter((x) => x.permiso_trabajo_id && x.permiso_estado === 'AUTORIZADO')) {
        await trx.updateTable('permiso_trabajo').set({ estado: 'CERRADO', cerrado_por: u.id, cerrado_en: sql`clock_timestamp()` as never,
          observaciones_cierre: `Área recibida tras inspección.${d.observaciones ? ` ${d.observaciones}` : ''}` }).where('id', '=', pt.permiso_trabajo_id!).execute();
        await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_CERRADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: pt.permiso_trabajo_id!, maquinaId: t.maquina_id,
          observaciones: d.observaciones ?? 'Área recibida', ip: req.ip });
      }
      await trx.updateTable('trabajo_contratista').set({ estado: 'CERRADO', area_recibida_por: u.id, area_recibida_en: sql`clock_timestamp()` as never,
        observaciones_recepcion: d.observaciones ?? null }).where('id', '=', id).execute();
      await trx.updateTable('sesion_contratista').set({ revocada_en: sql`clock_timestamp()` as never }).where('trabajo_id', '=', id).where('revocada_en', 'is', null).execute();
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_AREA_RECIBIDA', usuarioId: u.id, entidad: 'trabajo_contratista', entidadId: id, maquinaId: t.maquina_id,
        observaciones: d.observaciones ?? null, datos: { metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      const prev = await prevencionistasDestino(trx, t.maquina_id);
      await crearNotificacion(trx, { tipo: 'CONTRATISTA', trabajoContratistaId: id, ordenId: t.orden_id, maquinaId: t.maquina_id, prioridad: 'BAJA',
        titulo: `Área recibida · ${t.empresa} · ${t.codigo}`, cuerpo: `${nombre(u)} inspeccionó y recibió el área de "${t.titulo}" en ${t.maquina}.${d.observaciones ? ` ${d.observaciones}` : ''}`,
        destinatarios: prev.filter((x) => x !== u.id).map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true };
    });
  });

  /** Anular antes de comenzar: anula la orden y el permiso de trabajo pendiente; cierra el acceso al portal. */
  app.post('/contratistas/trabajos/:id/anular', { preHandler: programar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaAnularTrabajoContratista.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const t = await trabajoVisible(trx, u, id);
      if (!['PROGRAMADO', 'ENVIADO'].includes(t.estado) || !['PROGRAMADA', 'ESPERA_BLOQUEO'].includes(t.orden_estado)) {
        throw new ErrorSigi(409, 'ESTADO', 'Solo se anula un trabajo que no ha comenzado');
      }
      if (t.orden_estado === 'ESPERA_BLOQUEO') throw new ErrorSigi(409, 'LOTO_EN_CURSO', 'Hay bloqueos LOTO en curso: retírelos antes de anular');
      await trx.updateTable('trabajo_contratista').set({ estado: 'ANULADO', motivo_anulacion: motivo }).where('id', '=', id).execute();
      await trx.updateTable('orden_trabajo').set({ estado: 'ANULADA', cerrada_por: u.id, motivo_cierre: motivo }).where('id', '=', t.orden_id).execute();
      const pendientes = (await permisosDelTrabajo(trx, id)).filter((x) => x.permiso_trabajo_id && ['SOLICITADO', 'CORRECCION'].includes(x.permiso_estado ?? '')).map((x) => x.permiso_trabajo_id!);
      if (pendientes.length) {
        await trx.updateTable('permiso_trabajo').set({ estado: 'ANULADO', cerrado_por: u.id, cerrado_en: sql`clock_timestamp()` as never, observaciones_cierre: motivo })
          .where('id', 'in', pendientes).execute();
      }
      await trx.updateTable('sesion_contratista').set({ revocada_en: sql`clock_timestamp()` as never }).where('trabajo_id', '=', id).where('revocada_en', 'is', null).execute();
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_ANULADO', usuarioId: u.id, entidad: 'trabajo_contratista', entidadId: id, maquinaId: t.maquina_id, observaciones: motivo, ip: req.ip });
      if (t.permiso_trabajo_id) {
        await crearNotificacion(trx, { tipo: 'CONTRATISTA', trabajoContratistaId: id, ordenId: t.orden_id, maquinaId: t.maquina_id, prioridad: 'BAJA',
          titulo: `Trabajo de contratista anulado · ${t.codigo}`, cuerpo: `${nombre(u)} anuló el trabajo de ${t.empresa}: ${motivo}`,
          destinatarios: (await sql<{ id: string }>`SELECT DISTINCT coalesce(correccion_por, autorizado_por) AS id FROM permiso_trabajo WHERE orden_id = ${t.orden_id} AND coalesce(correccion_por, autorizado_por) IS NOT NULL`.execute(trx))
            .rows.map((x) => ({ usuarioId: x.id, motivo: 'PREVENCION' as const })) });
      }
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true };
    });
  });
};
