import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaAutoverificarLoto, esquemaConfiguracionLoto, esquemaFirmarLoto, esquemaIniciarBloqueos, esquemaMotivo, esquemaRevisionLoto, esquemaTerminarBloqueos } from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { verificarCredencial } from '../../core/credencial';
import { enTransaccion, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { cambiarEstado, crearNotificacion, datosSolicitud, participantes, prevencionistasDestino, publicarAviso, textoUbicacion } from '../notificaciones/servicio';
import { miIntervencion, solicitudParaAccion } from './atencion';
import { ponerCandado, revisarPuntos } from './candados';
import { datosVerificador, encabezadoLotoAuto } from './verificador-loto';

const idParam = z.object({ id: z.string().uuid() });
const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;

async function permisoActivo(trx: Trx, solicitudId: string) {
  return trx.selectFrom('permiso_loto').selectAll().where('solicitud_id', '=', solicitudId).where('retiro_declarado_en', 'is', null).forUpdate().executeTakeFirst();
}

/**
 * Permiso LOTO por trabajo (flujo de Luis Sibada, 2026-12-11):
 * inicio de bloqueos → aviso a prevención (en camino) → bloqueos terminados (candados, llaves en caja departamental)
 * → el prevencionista revisa en terreno y firma en SIGI → inicio del trabajo, notificado a los ejecutores.
 */
export const rutasLoto: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const atender = exigirPermiso('solicitud.atender');
  const prevencion = exigirPermiso('loto.autorizar');

  app.post('/solicitudes/:id/loto/iniciar', { preHandler: atender }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaIniciarBloqueos.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const i = await miIntervencion(trx, id, u.id);
      if (!i?.llegada_en) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Debe participar en la intervención y estar en el lugar para iniciar bloqueos');
      if (!['TECNICO_EN_LUGAR', 'DIAGNOSTICO', 'TRABAJO_EN_EJECUCION', 'ESPERA_REPUESTOS', 'ESPERA_AUTORIZACION'].includes(s.estado)) throw new ErrorSigi(409, 'ESTADO', 'No se pueden iniciar bloqueos en el estado actual');
      if (await permisoActivo(trx, id)) throw new ErrorSigi(409, 'LOTO_EXISTENTE', 'Ya hay un permiso LOTO activo para esta intervención');
      const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('LOTO') AS c`.execute(trx)).rows[0]!.c;
      const p = await trx.insertInto('permiso_loto').values({ codigo, solicitud_id: id, maquina_id: s.maquina_id, iniciado_por: u.id, observaciones_tecnico: d.observaciones ?? null })
        .returningAll().executeTakeFirstOrThrow();
      await cambiarEstado(trx, id, 'ESPERA_BLOQUEO', u.id, { motivo: `Bloqueo LOTO ${codigo} en curso`, ip: req.ip });
      await registrarEvento(trx, { tipo: 'LOTO_BLOQUEOS_INICIADOS', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: d.observaciones ?? null, datos: { codigo }, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      const prev = await prevencionistasDestino(trx, s.maquina_id);
      await trx.updateTable('permiso_loto').set({ prevencionistas_avisados: prev.length }).where('id', '=', p.id).execute();
      const cfg = (await sql<{ en_horario: boolean; activa: boolean }>`SELECT coalesce(sigi_prevencion_en_horario(${s.maquina_id}::uuid), false) AS en_horario,
        (SELECT autoverificacion_activa FROM configuracion_loto) AS activa`.execute(trx)).rows[0]!;
      const prevencionActiva = cfg.en_horario && prev.length > 0;
      // Con prevención activa la alerta suena y se repite; fuera de su horario el aviso es informativo (no despierta a nadie).
      await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad, requiereReconocimiento: prevencionActiva || !cfg.activa,
        titulo: `Permiso LOTO · ${datos.maquina} · ${codigo}`,
        cuerpo: prevencionActiva || !cfg.activa
          ? `${nombre(u)} comenzó los bloqueos en ${datos.maquina} (${textoUbicacion(datos)}) por ${datos.codigo}. Diríjase al lugar para revisar y firmar.`
          : `${nombre(u)} comenzó los bloqueos en ${datos.maquina} (${textoUbicacion(datos)}) por ${datos.codigo} fuera del horario de prevención: el técnico podrá autoverificar.`,
        destinatarios: prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
      return { ...p, prevencionistas_notificados: prev.length, autoverificacion_disponible: !prevencionActiva && cfg.activa };
    });
    return reply.status(201).send(r);
  });

  /** El prevencionista toma el aviso y va en camino (detiene la repetición de su alerta). */
  app.post('/solicitudes/:id/loto/en-camino', { preHandler: prevencion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const p = await permisoActivo(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos pendientes de firma');
      if (!p.en_camino_en) await trx.updateTable('permiso_loto').set({ en_camino_por: u.id, en_camino_en: sql`clock_timestamp()` as never }).where('id', '=', p.id).execute();
      await sql`UPDATE notificacion_destinatario nd SET reconocida_en = clock_timestamp() FROM notificacion n
                 WHERE n.id = nd.notificacion_id AND n.solicitud_id = ${id} AND n.tipo = 'SOLICITUD_BLOQUEO' AND nd.reconocida_en IS NULL AND nd.usuario_id = ${u.id}`.execute(trx);
      await registrarEvento(trx, { tipo: 'LOTO_PREVENCION_EN_CAMINO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, solicitudId: id, maquinaId: s.maquina_id, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Prevención en camino · ${datos.maquina} · ${p.codigo}`, cuerpo: `${nombre(u)} va en camino a revisar los bloqueos.`,
        destinatarios: (await participantes(trx, id)).filter((x) => x.motivo === 'PARTICIPANTE') });
      await publicarAviso(trx, { t: 'solicitud', id });
      return { ok: true };
    });
  });

  app.post('/solicitudes/:id/loto/terminar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaTerminarBloqueos.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (!(await miIntervencion(trx, id, u.id))) throw new ErrorSigi(403, 'NO_PARTICIPA', 'No participa en esta intervención');
      const p = await permisoActivo(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos en curso');
      if (p.terminado_en) throw new ErrorSigi(409, 'YA_TERMINADO', 'Los bloqueos ya se declararon terminados');
      if (!d.candado_personal) throw new ErrorSigi(400, 'VALIDACION', 'Identifique su candado personal', { campos: { candado_personal: 'Identifique su candado personal' } });
      const advertencia = await revisarPuntos(trx, p);
      await ponerCandado(trx, p, u.id, d.candado_personal, req.ip);
      const act = await trx.updateTable('permiso_loto').set({ terminado_en: sql`clock_timestamp()` as never, candados: d.candados, llaves_en_caja: true,
        observaciones_tecnico: d.observaciones ?? p.observaciones_tecnico, ...datosVerificador(d, p, await encabezadoLotoAuto(trx, p)) }).where('id', '=', p.id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_BLOQUEOS_TERMINADOS', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: `Candados: ${d.candados}. Candado personal: ${d.candado_personal}. Llaves en caja de bloqueo departamental.${advertencia ? ` ${advertencia}` : ''}`, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      const dest = p.en_camino_por ? [p.en_camino_por] : await prevencionistasDestino(trx, s.maquina_id);
      await crearNotificacion(trx, { tipo: 'BLOQUEOS_TERMINADOS', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Bloqueos terminados · ${datos.maquina} · ${p.codigo}`, cuerpo: `Candados: ${d.candados}. Llaves en la caja departamental. Listo para su revisión y firma.${advertencia ? ` Atención: ${advertencia}` : ''}`,
        destinatarios: dest.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
      return { ...act, advertencia };
    });
  });

  /** Firma del prevencionista en terreno: se identifica con contraseña o PIN y da inicio al trabajo. */
  app.post('/solicitudes/:id/loto/firmar', { preHandler: prevencion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaFirmarLoto.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const p = await permisoActivo(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos pendientes de firma');
      if (!p.terminado_en) throw new ErrorSigi(409, 'BLOQUEOS_EN_CURSO', 'El técnico aún no declara terminados los bloqueos');
      if (await miIntervencion(trx, id, u.id)) throw new ErrorSigi(409, 'FIRMA_PROPIA', 'Quien ejecuta el trabajo no puede firmar su propio permiso LOTO');
      const act = await trx.updateTable('permiso_loto').set({ firmado_por: u.id, firmado_en: sql`clock_timestamp()` as never, observaciones_prevencion: d.observaciones ?? null,
        en_camino_por: p.en_camino_por ?? u.id, en_camino_en: p.en_camino_en ?? (sql`clock_timestamp()` as never) }).where('id', '=', p.id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_FIRMADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: d.observaciones ?? null, datos: { codigo: p.codigo, metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      await sql`UPDATE notificacion_destinatario nd SET reconocida_en = clock_timestamp() FROM notificacion n
                 WHERE n.id = nd.notificacion_id AND n.solicitud_id = ${id} AND n.tipo = 'SOLICITUD_BLOQUEO' AND nd.reconocida_en IS NULL`.execute(trx);
      if (s.estado === 'ESPERA_BLOQUEO') await cambiarEstado(trx, id, 'TRABAJO_EN_EJECUCION', u.id, { observaciones: `Permiso LOTO ${p.codigo} firmado por ${nombre(u)}`, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      await crearNotificacion(trx, { tipo: 'TRABAJO_AUTORIZADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Inicio de trabajo autorizado · ${datos.maquina} · ${p.codigo}`, cuerpo: `${nombre(u)} revisó los bloqueos y firmó el permiso LOTO. Puede iniciar el trabajo.`,
        destinatarios: (await participantes(trx, id)).filter((x) => x.motivo === 'PARTICIPANTE') });
      return act;
    });
  });

  /**
   * LOTO autoverificado (decisión de Luis Sibada, 2026-12-11): sin prevencionista activo en la planta (fuera del horario
   * de prevención, o sin prevencionistas a quien avisar), el técnico que participa en el trabajo autoriza su inicio con
   * bloqueos ya declarados, motivo y re-identificación. Queda pendiente de revisión por prevención.
   */
  app.post('/solicitudes/:id/loto/autoverificar', { preHandler: [atender, exigirPermiso('loto.ejecutar')] }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaAutoverificarLoto.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (!(await miIntervencion(trx, id, u.id))) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Solo un técnico que participa en el trabajo puede autoverificar el bloqueo');
      const p = await permisoActivo(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos pendientes de autorización');
      if (!p.terminado_en) throw new ErrorSigi(409, 'BLOQUEOS_EN_CURSO', 'Declare primero los candados y las llaves en la caja');
      const cfg = await trx.selectFrom('configuracion_loto').selectAll().executeTakeFirstOrThrow();
      if (!cfg.autoverificacion_activa) throw new ErrorSigi(409, 'AUTOVERIFICACION_DESACTIVADA', 'La autoverificación LOTO está desactivada: debe firmar un prevencionista');
      if (p.en_camino_en) throw new ErrorSigi(409, 'PREVENCION_EN_CAMINO', 'Un prevencionista tomó el aviso y va en camino: espere su firma');
      const r = await sql<{ en_horario: boolean }>`SELECT coalesce(sigi_prevencion_en_horario(${s.maquina_id}::uuid), false) AS en_horario`.execute(trx);
      const enHorario = r.rows[0]!.en_horario;
      // Con prevención activa en la planta (en su horario y con prevencionistas a quien avisar) la firma de prevención es obligatoria.
      if (enHorario && p.prevencionistas_avisados !== 0) {
        throw new ErrorSigi(409, 'PREVENCION_ACTIVA', 'Hay prevención activa en la planta: el permiso debe firmarlo un prevencionista');
      }
      const act = await trx.updateTable('permiso_loto').set({ firmado_por: u.id, firmado_en: sql`clock_timestamp()` as never, modo: 'AUTOVERIFICADO',
        motivo_autoverificacion: d.motivo, observaciones_prevencion: d.observaciones ?? null }).where('id', '=', p.id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_AUTOVERIFICADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: d.motivo, datos: { codigo: p.codigo, metodo: d.credencial.pin ? 'pin' : 'password', prevencionistas_avisados: p.prevencionistas_avisados, en_horario_prevencion: enHorario }, ip: req.ip });
      // Las alertas de bloqueo a prevención dejan de repetirse; prevención recibe el aviso para revisar después.
      await sql`UPDATE notificacion_destinatario nd SET reconocida_en = clock_timestamp() FROM notificacion n
                 WHERE n.id = nd.notificacion_id AND n.solicitud_id = ${id} AND n.tipo = 'SOLICITUD_BLOQUEO' AND nd.reconocida_en IS NULL`.execute(trx);
      if (s.estado === 'ESPERA_BLOQUEO') await cambiarEstado(trx, id, 'TRABAJO_EN_EJECUCION', u.id, { observaciones: `Permiso LOTO ${p.codigo} autoverificado por ${nombre(u)} (sin prevencionista): ${d.motivo}`, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      await crearNotificacion(trx, { tipo: 'TRABAJO_AUTORIZADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Inicio de trabajo (LOTO autoverificado) · ${datos.maquina} · ${p.codigo}`, cuerpo: `${nombre(u)} verificó los bloqueos sin prevencionista: ${d.motivo}`,
        destinatarios: (await participantes(trx, id)).filter((x) => x.motivo === 'PARTICIPANTE' && x.usuarioId !== u.id) });
      const prev = await prevencionistasDestino(trx, s.maquina_id);
      await crearNotificacion(trx, { tipo: 'LOTO_AUTOVERIFICADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Revisar LOTO autoverificado · ${datos.maquina} · ${p.codigo}`,
        cuerpo: `${nombre(u)} autorizó el trabajo sin prevencionista. Candados: ${p.candados}. Motivo: ${d.motivo}`,
        destinatarios: prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
      return act;
    });
  });

  /** Revisión posterior de prevención sobre un LOTO autoverificado: conforme u observado (queda registrado). */
  app.post('/loto/:id/revisar', { preHandler: prevencion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaRevisionLoto.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await trx.selectFrom('permiso_loto').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p || !(await consultaMaquinas(trx, u, true).where('m.id', '=', p.maquina_id).executeTakeFirst())) throw noEncontrado('Permiso LOTO');
      if (p.modo !== 'AUTOVERIFICADO') throw new ErrorSigi(409, 'NO_AUTOVERIFICADO', 'Solo se revisan permisos autoverificados');
      if (p.revisado_en) throw new ErrorSigi(409, 'YA_REVISADO', 'Este permiso ya fue revisado');
      const act = await trx.updateTable('permiso_loto').set({ revisado_por: u.id, revisado_en: sql`clock_timestamp()` as never, revision_resultado: d.resultado,
        revision_observaciones: d.observaciones ?? null }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_REVISADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: id, solicitudId: p.solicitud_id, maquinaId: p.maquina_id,
        observaciones: d.observaciones ?? null, datos: { resultado: d.resultado, codigo: p.codigo }, ip: req.ip });
      await sql`UPDATE notificacion_destinatario nd SET reconocida_en = clock_timestamp() FROM notificacion n
                 WHERE n.id = nd.notificacion_id AND n.solicitud_id = ${p.solicitud_id} AND n.tipo = 'LOTO_AUTOVERIFICADO' AND nd.reconocida_en IS NULL`.execute(trx);
      return act;
    });
  });

  /** Permisos autoverificados pendientes de revisión y revisados recientemente. */
  app.get('/loto/autoverificados', { preHandler: prevencion }, async (req) => {
    const visibles = consultaMaquinas(db, req.usuario!, true).clearSelect().select('m.id');
    return db.selectFrom('permiso_loto as p').innerJoin('solicitud_mantenimiento as s', 's.id', 'p.solicitud_id').innerJoin('maquina as m', 'm.id', 'p.maquina_id')
      .innerJoin('usuario as t', 't.id', 'p.firmado_por').leftJoin('usuario as r', 'r.id', 'p.revisado_por')
      .select(['p.id', 'p.codigo', 'p.solicitud_id', 's.codigo as solicitud_codigo', 'm.nombre as maquina', 'p.candados', 'p.iniciado_en', 'p.firmado_en',
        'p.motivo_autoverificacion', 'p.observaciones_tecnico', 'p.retiro_declarado_en', 'p.revisado_en', 'p.revision_resultado', 'p.revision_observaciones',
        sql<string>`t.nombres || ' ' || t.apellidos`.as('tecnico'), sql<string | null>`r.nombres || ' ' || r.apellidos`.as('revisado_por')])
      .where('p.modo', '=', 'AUTOVERIFICADO').where('p.maquina_id', 'in', visibles)
      .where((eb) => eb.or([eb('p.revisado_en', 'is', null), eb('p.revisado_en', '>', sql<Date>`now() - interval '30 days'`)]))
      .orderBy(sql`p.revisado_en IS NOT NULL`).orderBy('p.firmado_en', 'desc').limit(200).execute();
  });

  // Configuración: horario de prevención y activación de la autoverificación (la ajusta prevención o el administrador).
  const configurar = exigirPermiso('loto.autorizar', 'admin.notificaciones.configurar');
  app.get('/loto/configuracion', { preHandler: exigirPermiso('solicitud.atender', 'loto.autorizar', 'admin.notificaciones.configurar') }, async () =>
    db.selectFrom('configuracion_loto').select(['autoverificacion_activa', 'prevencion_dias', sql<string>`to_char(prevencion_desde, 'HH24:MI')`.as('prevencion_desde'), sql<string>`to_char(prevencion_hasta, 'HH24:MI')`.as('prevencion_hasta'), 'actualizado_en']).executeTakeFirstOrThrow());
  app.put('/loto/configuracion', { preHandler: configurar }, async (req) => {
    const u = req.usuario!; const d = esquemaConfiguracionLoto.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await trx.updateTable('configuracion_loto').set({ ...d, actualizado_en: new Date() }).returning(['autoverificacion_activa', 'prevencion_dias', 'actualizado_en']).executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'CONFIGURACION_LOTO_MODIFICADA', usuarioId: u.id, entidad: 'configuracion_loto', datos: d, ip: req.ip });
      return r;
    });
  });

  /** El prevencionista pide corregir: los bloqueos vuelven a quedar en curso. */
  app.post('/solicitudes/:id/loto/rechazar', { preHandler: prevencion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const p = await permisoActivo(trx, id);
      if (!p || p.firmado_en) throw new ErrorSigi(409, 'SIN_LOTO', 'No hay bloqueos pendientes de firma');
      await trx.updateTable('permiso_loto').set({ rechazado_en: sql`clock_timestamp()` as never, motivo_rechazo: motivo, terminado_en: null, llaves_en_caja: false })
        .where('id', '=', p.id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_CORRECCION_SOLICITADA', usuarioId: u.id, entidad: 'permiso_loto', entidadId: p.id, solicitudId: id, maquinaId: s.maquina_id, observaciones: motivo, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      await crearNotificacion(trx, { tipo: 'BLOQUEO_RECHAZADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Corregir bloqueos · ${datos.maquina} · ${p.codigo}`, cuerpo: `${nombre(u)} pidió corregir los bloqueos: ${motivo}`,
        destinatarios: (await participantes(trx, id)).filter((x) => x.motivo === 'PARTICIPANTE') });
      return { ok: true };
    });
  });

  /** Permisos LOTO pendientes de firma o activos, dentro del alcance del prevencionista. */
  app.get('/loto/pendientes', { preHandler: exigirPermiso('loto.autorizar', 'loto.ver') }, async (req) => {
    const u = req.usuario!;
    const visibles = consultaMaquinas(db, u, true).clearSelect().select('m.id');
    return db.selectFrom('permiso_loto as p').leftJoin('solicitud_mantenimiento as s', 's.id', 'p.solicitud_id').leftJoin('orden_trabajo as o', 'o.id', 'p.orden_id')
      .innerJoin('maquina as m', 'm.id', 'p.maquina_id')
      .innerJoin('usuario as t', 't.id', 'p.iniciado_por').leftJoin('usuario as c', 'c.id', 'p.en_camino_por')
      .select(['p.id', 'p.codigo', 'p.solicitud_id', 'p.orden_id', 's.codigo as solicitud_codigo', 'o.codigo as orden_codigo', 'o.titulo as orden_titulo',
        sql<string>`coalesce(s.prioridad, 'MEDIA')`.as('prioridad'), 'm.nombre as maquina', 'm.ubicacion', 'p.iniciado_en', 'p.terminado_en',
        'p.candados', 'p.en_camino_en', 'p.firmado_en', 'p.rechazado_en', 'p.motivo_rechazo',
        sql<string>`t.nombres || ' ' || t.apellidos`.as('tecnico'), sql<string | null>`t.telefono`.as('tecnico_telefono'),
        sql<string | null>`c.nombres || ' ' || c.apellidos`.as('en_camino'), 'p.grupal', 'p.modo',
        // Quién responde por cada bloqueo: candados por punto (técnico que bloqueó) y candados personales que siguen puestos.
        sql<{ punto: string; ubicacion: string; energia: string; candado: string; responsable: string; telefono: string | null; en: string }[]>`coalesce((
          SELECT json_agg(json_build_object('punto', pa.codigo, 'ubicacion', pa.ubicacion, 'energia', pa.tipo_energia, 'candado', lb.candado,
                   'responsable', ur.nombres || ' ' || ur.apellidos, 'telefono', ur.telefono, 'en', lb.registrado_en) ORDER BY pa.orden, pa.codigo)
            FROM loto_punto_bloqueo lb JOIN punto_aislamiento pa ON pa.id = lb.punto_id JOIN usuario ur ON ur.id = lb.registrado_por
           WHERE lb.permiso_loto_id = p.id), '[]')`.as('puntos'),
        sql<{ candado: string; tipo: string; responsable: string; telefono: string | null; empresa: string | null; en: string }[]>`coalesce((
          SELECT json_agg(json_build_object('candado', lc.candado, 'tipo', lc.tipo,
                   'responsable', coalesce(uc.nombres || ' ' || uc.apellidos, tc.nombres || ' ' || tc.apellidos),
                   'telefono', coalesce(uc.telefono, tc.telefono), 'empresa', ec.razon_social, 'en', lc.colocado_en) ORDER BY lc.colocado_en)
            FROM loto_candado_personal lc LEFT JOIN usuario uc ON uc.id = lc.usuario_id
            LEFT JOIN trabajador_contratista tc ON tc.id = lc.trabajador_contratista_id LEFT JOIN empresa_contratista ec ON ec.id = tc.empresa_id
           WHERE lc.permiso_loto_id = p.id AND lc.retirado_en IS NULL), '[]')`.as('candados_puestos')])
      .where('p.maquina_id', 'in', visibles).where('p.retiro_declarado_en', 'is', null)
      .orderBy(sql`p.firmado_en IS NOT NULL`).orderBy('p.iniciado_en').execute();
  });

  app.get('/loto/:id', { preHandler: exigirPermiso('loto.autorizar', 'solicitud.ver') }, async (req) => {
    const { id } = idParam.parse(req.params);
    const p = await db.selectFrom('permiso_loto').selectAll().where('id', '=', id).executeTakeFirst();
    if (!p) throw noEncontrado('Permiso LOTO');
    if (!(await consultaMaquinas(db, req.usuario!, true).where('m.id', '=', p.maquina_id).executeTakeFirst())) throw noEncontrado('Permiso LOTO');
    return p;
  });
};
