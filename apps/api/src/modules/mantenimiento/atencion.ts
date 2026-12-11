import type { FastifyPluginAsync } from 'fastify';
import { cerrarPermisoSiCorresponde, exigirSinCandados, retirarCandadoPropio } from './candados';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  esquemaAceptar, esquemaApoyo, esquemaCambioEstado, esquemaDerivar, esquemaEntrega, esquemaFinalizar, esquemaLlegada, esquemaMotivo, esquemaPuestaEnMarcha, esquemaTomar,
} from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { verificarCredencial } from '../../core/credencial';
import { enTransaccion, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { maquinaAccesible } from '../produccion/servicio';
import {
  alertarNuevaSolicitud, cambiarEstado, crearNotificacion, datosSolicitud, participantes, publicarAviso, supervisoresDestino, tecnicosDestino, textoUbicacion,
} from '../notificaciones/servicio';

const idParam = z.object({ id: z.string().uuid() });
const ANTES_DE_ASIGNAR = ['FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA'];

/** Carga y bloquea la solicitud, verificando que la máquina esté en el alcance del usuario. */
export async function solicitudParaAccion(trx: Trx, u: UsuarioSesion, id: string) {
  const s = await trx.selectFrom('solicitud_mantenimiento').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!s) throw noEncontrado('Solicitud');
  await maquinaAccesible(trx, u, s.maquina_id).catch(() => { throw noEncontrado('Solicitud'); });
  if (s.cerrada_en) throw new ErrorSigi(409, 'SOLICITUD_CERRADA', 'La solicitud ya está cerrada');
  return s;
}

export async function miIntervencion(trx: Trx, solicitudId: string, usuarioId: string) {
  return trx.selectFrom('intervencion').selectAll().where('solicitud_id', '=', solicitudId).where('tecnico_id', '=', usuarioId).where('reemplazada_en', 'is', null).executeTakeFirst();
}

export async function exigirPrincipal(trx: Trx, solicitudId: string, usuarioId: string) {
  const i = await miIntervencion(trx, solicitudId, usuarioId);
  if (!i || i.rol !== 'PRINCIPAL') throw new ErrorSigi(403, 'NO_RESPONSABLE', 'Solo el técnico responsable de la intervención puede realizar esta acción');
  return i;
}

/** Marca como reconocidas las alertas del usuario sobre la solicitud (detiene la repetición). */
async function reconocerAlertas(trx: Trx, solicitudId: string, usuarioId: string) {
  await sql`UPDATE notificacion_destinatario nd SET reconocida_en = clock_timestamp(), vista_en = coalesce(vista_en, clock_timestamp())
             FROM notificacion n WHERE n.id = nd.notificacion_id AND n.solicitud_id = ${solicitudId} AND nd.usuario_id = ${usuarioId}
              AND nd.reconocida_en IS NULL AND n.requiere_reconocimiento`.execute(trx);
  await publicarAviso(trx, { t: 'notificacion', usuarios: [usuarioId] });
}

/** Avisa a quien reportó, a los técnicos que intervienen y (opcional) a los supervisores. */
async function avisarParticipantes(trx: Trx, solicitudId: string, tipo: string, titulo: string, cuerpo: string, op: { excluir?: string; supervisores?: boolean } = {}) {
  const d = await datosSolicitud(trx, solicitudId);
  const dest = (await participantes(trx, solicitudId)).filter((x) => x.usuarioId !== op.excluir);
  if (op.supervisores) {
    for (const u of await supervisoresDestino(trx, d.maquina_id, d.especialidades)) dest.push({ usuarioId: u, motivo: 'RESPONSABLE' });
  }
  await crearNotificacion(trx, { tipo, solicitudId, maquinaId: d.maquina_id, prioridad: d.prioridad, titulo: `${titulo} · ${d.maquina} · ${d.codigo}`, cuerpo,
    destinatarios: dest.filter((x) => x.usuarioId !== op.excluir) });
}

const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;
type Solicitud = Awaited<ReturnType<typeof solicitudParaAccion>>;

/**
 * Inicio directo de la reparación (flujo simple pedido por planta): el técnico responsable queda en el lugar y comienza el
 * diagnóstico, que es el inicio del tiempo de reparación. La llegada queda registrada con método "sesión" (sin clave);
 * la clave se exige al finalizar. Intervenir el equipo sigue exigiendo el permiso LOTO antes del trabajo en ejecución.
 */
async function iniciarEnLugar(trx: Trx, s: Solicitud, intervencionId: string, u: UsuarioSesion, ip: string) {
  await trx.updateTable('intervencion').set({ llegada_en: sql`clock_timestamp()` as never }).where('id', '=', intervencionId).execute();
  await registrarEvento(trx, { tipo: 'TECNICO_LLEGADA', usuarioId: u.id, entidad: 'intervencion', entidadId: intervencionId, solicitudId: s.id, maquinaId: s.maquina_id,
    datos: { metodo: 'sesion', rol: 'PRINCIPAL', inicio_directo: true }, ip });
  await cambiarEstado(trx, s.id, 'TECNICO_EN_LUGAR', u.id, { ip });
  await cambiarEstado(trx, s.id, 'DIAGNOSTICO', u.id, { observaciones: 'Inicio de la reparación', ip });
}

/** Entrega a producción: queda pendiente la puesta en marcha y se avisa a quienes pueden confirmarla. */
async function entregarAProduccion(trx: Trx, s: Solicitud, u: UsuarioSesion, observaciones: string | null | undefined, ip: string) {
  await cambiarEstado(trx, s.id, 'PENDIENTE_PUESTA_EN_MARCHA', u.id, { observaciones: observaciones ?? 'Entregada a producción', ip });
  const datos = await datosSolicitud(trx, s.id);
  const confirmadores = await sql<{ id: string }>`
    SELECT u.id FROM usuario u WHERE u.activo AND sigi_tiene_permiso(u.id, 'puesta_marcha.confirmar')
       AND (sigi_alcance_vigente(u.id, ${s.maquina_id}::uuid) OR u.id IN (SELECT usuario_id FROM sigi_responsables(${s.maquina_id}::uuid, ARRAY['SUPERVISOR_TURNO','RESPONSABLE_AREA'], '{}'::uuid[])))`.execute(trx);
  await crearNotificacion(trx, { tipo: 'PENDIENTE_PUESTA_EN_MARCHA', solicitudId: s.id, maquinaId: s.maquina_id, prioridad: s.prioridad,
    titulo: `Confirmar puesta en marcha · ${datos.maquina} · ${datos.codigo}`, cuerpo: `${nombre(u)} entregó la máquina. Confirme la puesta en marcha cuando producción se reanude.`,
    destinatarios: [...confirmadores.rows.map((x) => ({ usuarioId: x.id, motivo: 'RESPONSABLE' as const })), ...(await participantes(trx, s.id))].filter((x) => x.usuarioId !== u.id) });
}

/**
 * Atención de solicitudes por el técnico (6.3 a 6.5) y puesta en marcha.
 * Cada acción registra la hora exacta del servidor, el estado anterior y el nuevo.
 */
export const rutasAtencion: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const atender = exigirPermiso('solicitud.atender');

  /** Reconocer la alerta: "la vi y la estoy tomando en cuenta" (detiene la repetición y el escalamiento). */
  app.post('/solicitudes/:id/reconocer', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      await reconocerAlertas(trx, id, u.id);
      if (s.estado === 'FALLA_REPORTADA') await cambiarEstado(trx, id, 'TECNICO_NOTIFICADO', u.id, { ip: req.ip });
      if (s.estado === 'FALLA_REPORTADA' || s.estado === 'TECNICO_NOTIFICADO') {
        await cambiarEstado(trx, id, 'SOLICITUD_RECONOCIDA', u.id, { observaciones: `Reconocida por ${nombre(u)}`, ip: req.ip });
      }
      return { ok: true };
    });
  });

  /** Aceptar: el técnico queda como responsable de la intervención. */
  app.post('/solicitudes/:id/aceptar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaAceptar.parse(req.body ?? {});
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (!ANTES_DE_ASIGNAR.includes(s.estado)) throw new ErrorSigi(409, 'YA_ASIGNADA', 'La solicitud ya tiene un técnico responsable. Puede sumarse como apoyo si se solicita.');
      const i = await trx.insertInto('intervencion').values({ solicitud_id: id, tecnico_id: u.id, rol: 'PRINCIPAL' }).returningAll().executeTakeFirstOrThrow();
      await reconocerAlertas(trx, id, u.id);
      await cambiarEstado(trx, id, 'TECNICO_ASIGNADO', u.id, { observaciones: `Aceptada por ${nombre(u)}`, datos: { intervencion: i.id }, ip: req.ip });
      if (d.iniciar) {
        await iniciarEnLugar(trx, s, i.id, u, req.ip);
        await avisarParticipantes(trx, id, 'TECNICO_EN_INTERVENCION', 'Reparación iniciada', `${nombre(u)} aceptó la solicitud e inició la reparación.`, { excluir: u.id, supervisores: true });
      } else {
        await avisarParticipantes(trx, id, 'TECNICO_ASIGNADO', 'Técnico asignado', `${nombre(u)} aceptó la solicitud.`, { excluir: u.id, supervisores: true });
      }
      return i;
    });
  });

  /**
   * Tomar la solicitud: el responsable aceptó pero no ha llegado a la máquina (por ejemplo, alguien que no está en planta).
   * Su intervención queda marcada como reemplazada (no se borra) y el nuevo técnico pasa a ser el responsable.
   */
  app.post('/solicitudes/:id/tomar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaTomar.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (!['TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'].includes(s.estado)) throw new ErrorSigi(409, 'ESTADO', 'Solo se puede tomar una solicitud aceptada cuyo responsable aún no llega a la máquina');
      const actual = await trx.selectFrom('intervencion as i').innerJoin('usuario as t', 't.id', 'i.tecnico_id')
        .select(['i.id', 'i.tecnico_id', 'i.llegada_en', 't.nombres', 't.apellidos'])
        .where('i.solicitud_id', '=', id).where('i.rol', '=', 'PRINCIPAL').where('i.reemplazada_en', 'is', null).forUpdate().executeTakeFirst();
      if (!actual) throw new ErrorSigi(409, 'ESTADO', 'La solicitud no tiene técnico responsable: acéptela');
      if (actual.tecnico_id === u.id) throw new ErrorSigi(409, 'YA_RESPONSABLE', 'Usted ya es el responsable de esta solicitud');
      if (actual.llegada_en) throw new ErrorSigi(409, 'YA_LLEGO', 'El responsable ya está en la máquina: puede sumarse como apoyo si se solicita');
      if (await miIntervencion(trx, id, u.id)) throw new ErrorSigi(409, 'YA_PARTICIPA', 'Ya participa en esta solicitud como apoyo');
      await trx.updateTable('intervencion').set({ reemplazada_en: sql`clock_timestamp()` as never, reemplazada_por: u.id, motivo_reemplazo: d.motivo })
        .where('id', '=', actual.id).execute();
      const i = await trx.insertInto('intervencion').values({ solicitud_id: id, tecnico_id: u.id, rol: 'PRINCIPAL' }).returningAll().executeTakeFirstOrThrow();
      await reconocerAlertas(trx, id, u.id);
      const anterior = `${actual.nombres} ${actual.apellidos}`;
      await registrarEvento(trx, { tipo: 'SOLICITUD_TOMADA', usuarioId: u.id, entidad: 'intervencion', entidadId: i.id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: d.motivo, datos: { intervencion_reemplazada: actual.id, tecnico_anterior: actual.tecnico_id }, ip: req.ip });
      const datos = await datosSolicitud(trx, id);
      await crearNotificacion(trx, { tipo: 'TECNICO_ASIGNADO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Solicitud tomada por otro técnico · ${datos.maquina} · ${datos.codigo}`, cuerpo: `${nombre(u)} tomó la solicitud que usted había aceptado. Motivo: ${d.motivo}`,
        destinatarios: [{ usuarioId: actual.tecnico_id, motivo: 'PARTICIPANTE' as const }] });
      if (d.iniciar) await iniciarEnLugar(trx, s, i.id, u, req.ip);
      await avisarParticipantes(trx, id, d.iniciar ? 'TECNICO_EN_INTERVENCION' : 'TECNICO_ASIGNADO', 'Cambio de técnico responsable',
        `${nombre(u)} tomó la solicitud (antes: ${anterior})${d.iniciar ? ' e inició la reparación' : ''}.`, { excluir: u.id, supervisores: true });
      return i;
    });
  });

  /** Iniciar reparación: el responsable (por ejemplo, asignado por supervisión) está en la máquina y comienza su tiempo de reparación. */
  app.post('/solicitudes/:id/iniciar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const i = await exigirPrincipal(trx, id, u.id);
      if (i.llegada_en) throw new ErrorSigi(409, 'YA_LLEGO', 'La reparación ya está iniciada');
      if (!['TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'].includes(s.estado)) throw new ErrorSigi(409, 'ESTADO', 'La solicitud no está esperando al técnico');
      await reconocerAlertas(trx, id, u.id);
      await iniciarEnLugar(trx, s, i.id, u, req.ip);
      await avisarParticipantes(trx, id, 'TECNICO_EN_INTERVENCION', 'Reparación iniciada', `${nombre(u)} inició la reparación.`, { excluir: u.id, supervisores: true });
      return { ok: true };
    });
  });

  /** Rechazar con motivo: no vuelve a recibir la alerta de esta solicitud. */
  app.post('/solicitudes/:id/rechazar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (await miIntervencion(trx, id, u.id)) throw new ErrorSigi(409, 'YA_PARTICIPA', 'Ya participa en esta intervención');
      await trx.insertInto('solicitud_accion').values({ solicitud_id: id, tipo: 'RECHAZO', usuario_id: u.id, motivo }).execute();
      await registrarEvento(trx, { tipo: 'SOLICITUD_RECHAZADA', usuarioId: u.id, entidad: 'solicitud_mantenimiento', entidadId: id, solicitudId: id,
        maquinaId: s.maquina_id, observaciones: motivo, ip: req.ip });
      await publicarAviso(trx, { t: 'notificacion', usuarios: [u.id] });
      return { ok: true };
    });
  });

  /** Derivar a otra especialidad (antes de que alguien la acepte): se vuelve a alertar a esa especialidad. */
  app.post('/solicitudes/:id/derivar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaDerivar.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (!ANTES_DE_ASIGNAR.includes(s.estado)) throw new ErrorSigi(409, 'YA_ASIGNADA', 'Solo se puede derivar antes de que un técnico acepte la solicitud');
      const esp = await trx.selectFrom('especialidad').select(['id', 'nombre']).where('id', '=', d.especialidad_id).where('activo', '=', true).executeTakeFirst();
      if (!esp) throw new ErrorSigi(400, 'VALIDACION', 'Especialidad inválida', { campos: { especialidad_id: 'Especialidad inválida' } });
      await trx.insertInto('solicitud_accion').values({ solicitud_id: id, tipo: 'DERIVACION', usuario_id: u.id, especialidad_id: esp.id, motivo: d.motivo }).execute();
      await trx.deleteFrom('solicitud_especialidad').where('solicitud_id', '=', id).execute();
      await trx.insertInto('solicitud_especialidad').values({ solicitud_id: id, especialidad_id: esp.id }).execute();
      if (s.estado !== 'FALLA_REPORTADA') await cambiarEstado(trx, id, 'FALLA_REPORTADA', u.id, { observaciones: `Derivada a ${esp.nombre}: ${d.motivo}`, ip: req.ip });
      await registrarEvento(trx, { tipo: 'SOLICITUD_DERIVADA', usuarioId: u.id, entidad: 'solicitud_mantenimiento', entidadId: id, solicitudId: id,
        maquinaId: s.maquina_id, observaciones: d.motivo, datos: { especialidad: esp.nombre }, ip: req.ip });
      const notificados = await alertarNuevaSolicitud(trx, id, u.id, true);
      return { ok: true, notificados: notificados.length };
    });
  });

  /** Solicitar apoyo: avisa a otros técnicos (de la especialidad indicada o la de la solicitud). */
  app.post('/solicitudes/:id/apoyo', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaApoyo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (!(await miIntervencion(trx, id, u.id))) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Debe participar en la intervención para solicitar apoyo');
      await trx.insertInto('solicitud_accion').values({ solicitud_id: id, tipo: 'APOYO', usuario_id: u.id, especialidad_id: d.especialidad_id ?? null, motivo: d.motivo }).execute();
      const datos = await datosSolicitud(trx, id);
      const tecnicos = await tecnicosDestino(trx, id, d.especialidad_id ? [d.especialidad_id] : datos.especialidades);
      await crearNotificacion(trx, { tipo: 'SOLICITUD_APOYO', solicitudId: id, maquinaId: s.maquina_id, prioridad: s.prioridad,
        titulo: `Apoyo solicitado · ${datos.maquina} · ${datos.codigo}`, cuerpo: `${nombre(u)} solicita apoyo en ${datos.maquina} (${textoUbicacion(datos)}): ${d.motivo}`,
        destinatarios: tecnicos.map((x) => ({ usuarioId: x, motivo: 'ESPECIALIDAD' as const })) });
      await registrarEvento(trx, { tipo: 'APOYO_SOLICITADO', usuarioId: u.id, entidad: 'solicitud_mantenimiento', entidadId: id, solicitudId: id,
        maquinaId: s.maquina_id, observaciones: d.motivo, datos: { notificados: tecnicos.length }, ip: req.ip });
      return { ok: true, notificados: tecnicos.length };
    });
  });

  /** Sumarse como apoyo a una intervención que lo solicitó. */
  app.post('/solicitudes/:id/unirse', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const pidio = await trx.selectFrom('solicitud_accion').select('id').where('solicitud_id', '=', id).where('tipo', '=', 'APOYO').executeTakeFirst();
      if (!pidio || ANTES_DE_ASIGNAR.includes(s.estado)) throw new ErrorSigi(409, 'SIN_APOYO', 'Esta solicitud no tiene un pedido de apoyo');
      if (await miIntervencion(trx, id, u.id)) throw new ErrorSigi(409, 'YA_PARTICIPA', 'Ya participa en esta intervención');
      const i = await trx.insertInto('intervencion').values({ solicitud_id: id, tecnico_id: u.id, rol: 'APOYO' }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'APOYO_ASIGNADO', usuarioId: u.id, entidad: 'intervencion', entidadId: i.id, solicitudId: id, maquinaId: s.maquina_id, ip: req.ip });
      await avisarParticipantes(trx, id, 'TECNICO_ASIGNADO', 'Apoyo en camino', `${nombre(u)} se sumó como apoyo.`, { excluir: u.id });
      return i;
    });
  });

  app.post('/solicitudes/:id/en-camino', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      await exigirPrincipal(trx, id, u.id);
      if (s.estado !== 'TECNICO_ASIGNADO') throw new ErrorSigi(409, 'ESTADO', 'La solicitud no está en estado "Técnico asignado"');
      await cambiarEstado(trx, id, 'TECNICO_EN_CAMINO', u.id, { ip: req.ip });
      await avisarParticipantes(trx, id, 'TECNICO_EN_CAMINO', 'Técnico en camino', `${nombre(u)} va en camino.`, { excluir: u.id });
      return { ok: true };
    });
  });

  /** Llegada (6.4): se identifica de nuevo con contraseña o PIN y confirma máquina, solicitud y ubicación. */
  app.post('/solicitudes/:id/llegada', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaLlegada.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const i = await miIntervencion(trx, id, u.id);
      if (!i) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Debe aceptar la solicitud antes de registrar su llegada');
      if (i.llegada_en) throw new ErrorSigi(409, 'YA_LLEGO', 'Su llegada ya está registrada');
      if (d.maquina_id !== s.maquina_id) throw new ErrorSigi(400, 'VALIDACION', 'La máquina no corresponde a la solicitud', { campos: { maquina_id: 'La máquina no corresponde a la solicitud' } });
      const act = await trx.updateTable('intervencion').set({ llegada_en: sql`clock_timestamp()` as never }).where('id', '=', i.id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'TECNICO_LLEGADA', usuarioId: u.id, entidad: 'intervencion', entidadId: i.id, solicitudId: id, maquinaId: s.maquina_id,
        datos: { metodo: d.credencial.pin ? 'pin' : 'password', rol: i.rol }, ip: req.ip });
      if (i.rol === 'PRINCIPAL' && ['TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'].includes(s.estado)) {
        await cambiarEstado(trx, id, 'TECNICO_EN_LUGAR', u.id, { ip: req.ip });
        await avisarParticipantes(trx, id, 'TECNICO_EN_INTERVENCION', 'Técnico en el lugar', `${nombre(u)} llegó a la máquina.`, { excluir: u.id });
      }
      return act;
    });
  });

  /** Diagnóstico, trabajo en ejecución o esperas (con motivo obligatorio). */
  app.post('/solicitudes/:id/estado', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCambioEstado.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const i = await exigirPrincipal(trx, id, u.id);
      if (!i.llegada_en) throw new ErrorSigi(409, 'SIN_LLEGADA', 'Registre su llegada al lugar antes de continuar');
      if (s.estado === 'ESPERA_BLOQUEO') throw new ErrorSigi(409, 'LOTO_PENDIENTE', 'El trabajo está esperando la firma del permiso LOTO por prevención');
      if (d.estado === 'TRABAJO_EN_EJECUCION') {
        // El permiso LOTO es obligatorio para todo trabajo: sin permiso firmado y vigente no se inicia (también lo impide la base).
        const firmado = await trx.selectFrom('permiso_loto').select('id').where('solicitud_id', '=', id).where('firmado_en', 'is not', null)
          .where('retiro_declarado_en', 'is', null).executeTakeFirst();
        if (!firmado) throw new ErrorSigi(409, 'LOTO_REQUERIDO', 'Para iniciar el trabajo debe iniciar los bloqueos LOTO y esperar la firma de prevención');
      }
      const permitida = await trx.selectFrom('transicion_estado').select('hasta').where('desde', '=', s.estado).where('hasta', '=', d.estado).executeTakeFirst();
      if (!permitida) throw new ErrorSigi(409, 'TRANSICION', `No se puede pasar de "${s.estado}" a "${d.estado}"`);
      await cambiarEstado(trx, id, d.estado, u.id, { motivo: d.estado.startsWith('ESPERA') ? d.motivo : null, observaciones: d.motivo ?? null, ip: req.ip });
      return { ok: true };
    });
  });

  /** Finalización (6.5): se identifica de nuevo; diagnóstico, causa, trabajo, repuestos, estado final y fotos. */
  app.post('/solicitudes/:id/finalizar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaFinalizar.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      const i = await miIntervencion(trx, id, u.id);
      let lotoPorCerrar: Parameters<typeof cerrarPermisoSiCorresponde>[1] | null = null;
      if (!i) throw new ErrorSigi(403, 'NO_PARTICIPA', 'No participa en esta intervención');
      if (!i.llegada_en) throw new ErrorSigi(409, 'SIN_LLEGADA', 'Registre su llegada al lugar antes de finalizar');
      if (i.finalizada_en) throw new ErrorSigi(409, 'YA_FINALIZADA', 'Su intervención ya está finalizada');
      if (i.rol !== 'PRINCIPAL') {
        // El técnico de apoyo retira su candado personal al terminar su parte.
        const lotoApoyo = await trx.selectFrom('permiso_loto').selectAll().where('solicitud_id', '=', id).where('retiro_declarado_en', 'is', null).executeTakeFirst();
        const suyo = lotoApoyo && await trx.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', lotoApoyo.id).where('usuario_id', '=', u.id)
          .where('retirado_en', 'is', null).executeTakeFirst();
        if (lotoApoyo && suyo) {
          if (!d.retiro_candados) throw new ErrorSigi(400, 'VALIDACION', 'Confirme que retiró su candado personal', { campos: { retiro_candados: 'Confirme el retiro de su candado' } });
          await retirarCandadoPropio(trx, lotoApoyo, u.id, req.ip);
        }
      }
      if (i.rol === 'PRINCIPAL') {
        if (!['TRABAJO_EN_EJECUCION', 'DIAGNOSTICO', 'TECNICO_EN_LUGAR'].includes(s.estado)) throw new ErrorSigi(409, 'ESTADO', 'Solo se finaliza en el lugar: desde la llegada, el diagnóstico o el trabajo en ejecución');
        const abiertos = await trx.selectFrom('intervencion').select('id').where('solicitud_id', '=', id).where('rol', '=', 'APOYO')
          .where('finalizada_en', 'is', null).execute();
        if (abiertos.length) throw new ErrorSigi(409, 'APOYOS_ABIERTOS', 'Los técnicos de apoyo deben finalizar su parte antes del cierre de la reparación');
        const loto = await trx.selectFrom('permiso_loto').selectAll().where('solicitud_id', '=', id).where('retiro_declarado_en', 'is', null).executeTakeFirst();
        if (loto && loto.firmado_en) {
          if (!d.retiro_candados) throw new ErrorSigi(400, 'VALIDACION', 'Confirme que retiró sus candados según el procedimiento', { campos: { retiro_candados: 'Confirme el retiro de sus candados' } });
          await retirarCandadoPropio(trx, loto, u.id, req.ip);
          await exigirSinCandados(trx, loto.id);
          lotoPorCerrar = loto;
        } else if (loto) {
          throw new ErrorSigi(409, 'LOTO_PENDIENTE', 'Hay un permiso LOTO en curso sin firmar');
        }
      }
      for (const f of d.fotos) {
        const a = await trx.selectFrom('archivo').select('id').where('id', '=', f).where('subido_por', '=', u.id).executeTakeFirst();
        if (!a) throw new ErrorSigi(400, 'VALIDACION', 'Fotografía inválida');
        await trx.insertInto('intervencion_archivo').values({ intervencion_id: i.id, archivo_id: f }).onConflict((oc) => oc.doNothing()).execute();
      }
      for (const r of d.repuestos) {
        let descripcion = r.descripcion ?? ''; let unidad = r.unidad ?? 'unidad';
        if (r.repuesto_id) {
          const cat = await trx.selectFrom('repuesto').select(['nombre', 'unidad']).where('id', '=', r.repuesto_id).where('activo', '=', true).executeTakeFirst();
          if (!cat) throw new ErrorSigi(400, 'VALIDACION', 'Repuesto inválido');
          descripcion = cat.nombre; unidad = r.unidad || cat.unidad;
        }
        await trx.insertInto('repuesto_usado').values({ intervencion_id: i.id, repuesto_id: r.repuesto_id ?? null, descripcion, cantidad: r.cantidad, unidad }).execute();
      }
      const act = await trx.updateTable('intervencion').set({
        finalizada_en: sql`clock_timestamp()` as never, diagnostico: d.diagnostico, causa: d.causa, trabajo_realizado: d.trabajo_realizado,
        observaciones: d.observaciones ?? null, estado_final: d.estado_final,
      }).where('id', '=', i.id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'INTERVENCION_FINALIZADA', usuarioId: u.id, entidad: 'intervencion', entidadId: i.id, solicitudId: id, maquinaId: s.maquina_id,
        observaciones: d.trabajo_realizado, datos: { estado_final: d.estado_final, repuestos: d.repuestos.length, rol: i.rol }, ip: req.ip });
      // El permiso se cierra solo cuando no queda ningún candado en la caja (el del supervisor sale último).
      const cerrado = lotoPorCerrar ? await cerrarPermisoSiCorresponde(trx, lotoPorCerrar, u.id, req.ip) : true;
      if (i.rol === 'PRINCIPAL') {
        // Resuelta al llegar (por ejemplo, un reinicio o ajuste sin intervenir el equipo): el diagnóstico queda como tramo propio.
        if (s.estado === 'TECNICO_EN_LUGAR') await cambiarEstado(trx, id, 'DIAGNOSTICO', u.id, { observaciones: d.diagnostico, ip: req.ip });
        await cambiarEstado(trx, id, 'REPARACION_TERMINADA', u.id, { observaciones: d.estado_final === 'PROVISORIA' ? 'Reparación provisoria' : 'Reparación terminada', ip: req.ip });
        const entrega = d.entregar && cerrado;
        await avisarParticipantes(trx, id, 'REPARACION_FINALIZADA', 'Reparación terminada', `${nombre(u)} terminó la reparación (${d.estado_final === 'PROVISORIA' ? 'provisoria' : 'reparada'}).${entrega ? ' Entregada a producción.' : cerrado ? ' Falta la entrega a producción.' : ' Falta que el supervisor retire su candado de la caja para entregar a producción.'}`, { excluir: u.id, supervisores: true });
        if (entrega) await entregarAProduccion(trx, s, u, null, req.ip);
        if (!cerrado) return { ...act, advertencia: 'El candado del supervisor sigue en la caja: la entrega a producción queda pendiente hasta que lo retire.' };
      }
      return act;
    });
  });

  /** Entrega a producción (6.5: confirmación distinta de la reparación terminada). */
  app.post('/solicitudes/:id/entregar', { preHandler: atender }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaEntrega.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      await exigirPrincipal(trx, id, u.id);
      if (s.estado !== 'REPARACION_TERMINADA') throw new ErrorSigi(409, 'ESTADO', 'La reparación debe estar terminada para entregarla a producción');
      const abierto = await trx.selectFrom('permiso_loto').select('codigo').where('solicitud_id', '=', id).where('retiro_declarado_en', 'is', null).executeTakeFirst();
      if (abierto) throw new ErrorSigi(409, 'CANDADOS_EN_CAJA', `El permiso ${abierto.codigo} sigue abierto: el supervisor debe retirar su candado de la caja antes de entregar la máquina`);
      await entregarAProduccion(trx, s, u, d.observaciones, req.ip);
      return { ok: true };
    });
  });

  /**
   * Puesta en marcha (6.5): la confirma el operador o supervisor autorizado. Cierra la solicitud y, si ninguna otra
   * solicitud mantiene detenida la máquina, termina la detención técnica: así se separa reparación terminada de producción reanudada.
   */
  app.post('/solicitudes/:id/puesta-en-marcha', { preHandler: exigirPermiso('puesta_marcha.confirmar') }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaPuestaEnMarcha.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const s = await solicitudParaAccion(trx, u, id);
      if (s.estado !== 'PENDIENTE_PUESTA_EN_MARCHA') throw new ErrorSigi(409, 'ESTADO', 'El técnico aún no entrega la máquina a producción');
      await cambiarEstado(trx, id, 'MAQUINA_OPERATIVA', u.id, { observaciones: d.observaciones ?? `Puesta en marcha confirmada por ${nombre(u)}`, ip: req.ip });
      await cambiarEstado(trx, id, 'SOLICITUD_CERRADA', u.id, { ip: req.ip });
      const falla = await trx.selectFrom('falla').select(['detencion_id']).where('id', '=', s.falla_id).executeTakeFirstOrThrow();
      let detencionCerrada: string | null = null;
      if (falla.detencion_id) {
        const otras = await trx.selectFrom('solicitud_mantenimiento as o').innerJoin('falla as f', 'f.id', 'o.falla_id').select('o.id')
          .where('f.detencion_id', '=', falla.detencion_id).where('o.cerrada_en', 'is', null).execute();
        const det = await trx.selectFrom('detencion').select(['id', 'codigo', 'fin']).where('id', '=', falla.detencion_id).forUpdate().executeTakeFirstOrThrow();
        if (!otras.length && !det.fin) {
          await trx.updateTable('detencion').set({ fin: sql`clock_timestamp()` as never, cerrada_por: u.id, motivo_cierre: `Puesta en marcha de ${s.codigo}` })
            .where('id', '=', det.id).execute();
          await registrarEvento(trx, { tipo: 'PRODUCCION_REANUDADA', usuarioId: u.id, entidad: 'detencion', entidadId: det.id, maquinaId: s.maquina_id, solicitudId: id,
            estadoAnterior: 'DETENIDA', estadoNuevo: 'OPERATIVA', observaciones: d.observaciones ?? null, ip: req.ip });
          detencionCerrada = det.codigo;
        }
      }
      await avisarParticipantes(trx, id, 'PRODUCCION_REANUDADA', 'Producción reanudada', `${nombre(u)} confirmó la puesta en marcha. Solicitud cerrada.`, { excluir: u.id, supervisores: true });
      return { ok: true, detencion_cerrada: detencionCerrada };
    });
  });
};
