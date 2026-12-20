import { sql } from 'kysely';
import * as webpush from 'web-push';
import type { Config } from '../../core/config';
import type { Db, Trx } from '../../core/db';
import { registrarEvento } from '../../core/eventos';
import type { Aviso } from '../../core/tiempo-real';

export type MotivoDestino = 'ESPECIALIDAD' | 'RESPONSABLE' | 'ESCALAMIENTO' | 'PARTICIPANTE' | 'SOLICITANTE' | 'PREVENCION';

export interface NuevaNotificacion {
  tipo: string;
  solicitudId?: string | null;
  ordenId?: string | null;
  permisoTrabajoId?: string | null;
  trabajoContratistaId?: string | null;
  maquinaId?: string | null;
  prioridad: string;
  titulo: string;
  cuerpo: string;
  requiereReconocimiento?: boolean;
  destinatarios: { usuarioId: string; motivo: MotivoDestino }[];
}

/** Publica un aviso de tiempo real; PostgreSQL lo entrega solo si la transacción confirma. */
export async function publicarAviso(trx: Trx | Db, aviso: Aviso) {
  await sql`SELECT pg_notify('sigi_aviso', ${JSON.stringify(aviso)})`.execute(trx);
}

/** Crea una notificación con su historial de destinatarios (sección 14). Devuelve los usuarios notificados. */
export async function crearNotificacion(trx: Trx, n: NuevaNotificacion): Promise<{ id: string; usuarios: string[] }> {
  const vistos = new Map<string, MotivoDestino>();
  for (const d of n.destinatarios) if (!vistos.has(d.usuarioId)) vistos.set(d.usuarioId, d.motivo);
  const noti = await trx.insertInto('notificacion').values({
    tipo: n.tipo, solicitud_id: n.solicitudId ?? null, orden_id: n.ordenId ?? null, permiso_trabajo_id: n.permisoTrabajoId ?? null, trabajo_contratista_id: n.trabajoContratistaId ?? null, maquina_id: n.maquinaId ?? null, prioridad: n.prioridad,
    titulo: n.titulo, cuerpo: n.cuerpo, requiere_reconocimiento: n.requiereReconocimiento ?? false,
  }).returning('id').executeTakeFirstOrThrow();
  const usuarios = [...vistos.keys()];
  if (usuarios.length) {
    await trx.insertInto('notificacion_destinatario')
      .values(usuarios.map((u) => ({ notificacion_id: noti.id, usuario_id: u, motivo: vistos.get(u)! }))).execute();
    await publicarAviso(trx, { t: 'notificacion', id: noti.id, usuarios });
  }
  return { id: noti.id, usuarios };
}

/** Datos de la solicitud para redactar avisos (máquina, ubicación, tipo, prioridad, hora, descripción: 6.2). */
export async function datosSolicitud(trx: Trx | Db, solicitudId: string) {
  return trx.selectFrom('solicitud_mantenimiento as s')
    .innerJoin('maquina as m', 'm.id', 's.maquina_id').innerJoin('area as ar', 'ar.id', 'm.area_id').innerJoin('nave as nv', 'nv.id', 'ar.nave_id')
    .innerJoin('falla as f', 'f.id', 's.falla_id').innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id')
    .select(['s.id', 's.codigo', 's.prioridad', 's.estado', 's.descripcion', 's.creada_en', 's.creada_por', 's.maquina_id',
      'm.nombre as maquina', 'm.ubicacion', 'ar.nombre as area', 'nv.nombre as nave', 't.nombre as tipo',
      sql<string[]>`coalesce((SELECT array_agg(se.especialidad_id) FROM solicitud_especialidad se WHERE se.solicitud_id = s.id), '{}')`.as('especialidades')])
    .where('s.id', '=', solicitudId).executeTakeFirstOrThrow();
}

export const textoUbicacion = (d: { nave: string; area: string; ubicacion: string | null }) => [d.nave, d.area, d.ubicacion].filter(Boolean).join(' · ');

/**
 * Técnicos que deben recibir la alerta: activos, con permiso de atender solicitudes, de la especialidad requerida
 * (o cualquiera si la solicitud no la define), con alcance vigente sobre la máquina (incluido su turno),
 * y que no rechazaron esta solicitud.
 */
export async function tecnicosDestino(trx: Trx | Db, solicitudId: string, especialidades: string[]): Promise<string[]> {
  const r = await sql<{ id: string }>`
    SELECT u.id FROM usuario u, solicitud_mantenimiento s
     WHERE s.id = ${solicitudId} AND u.activo
       AND sigi_tiene_permiso(u.id, 'solicitud.atender')
       AND sigi_alcance_vigente(u.id, s.maquina_id)
       AND (cardinality(${especialidades}::uuid[]) = 0 OR u.especialidad_id = ANY(${especialidades}::uuid[]))
       AND NOT EXISTS (SELECT 1 FROM solicitud_accion a WHERE a.solicitud_id = s.id AND a.usuario_id = u.id AND a.tipo = 'RECHAZO')
       AND NOT EXISTS (SELECT 1 FROM intervencion i WHERE i.solicitud_id = s.id AND i.tecnico_id = u.id)`.execute(trx);
  return r.rows.map((x) => x.id);
}

/** Supervisores configurados por responsabilidad sobre la máquina (turno y especialidad). */
export async function supervisoresDestino(trx: Trx | Db, maquinaId: string, especialidades: string[]): Promise<string[]> {
  const r = await sql<{ usuario_id: string }>`
    SELECT usuario_id FROM sigi_responsables(${maquinaId}::uuid, ARRAY['SUPERVISOR_TURNO','SUPERVISOR_ELECTRICO','SUPERVISOR_MECANICO','RESPONSABLE_AREA'], ${especialidades}::uuid[])`.execute(trx);
  return [...new Set(r.rows.map((x) => x.usuario_id))];
}

/** Prevencionistas: responsabilidad PREVENCIONISTA sobre la máquina, o permiso loto.autorizar con alcance o vista total. */
/** Prevencionistas que autorizan permisos de trabajo (con alcance sobre la máquina, si la hay). */
export async function aprobadoresPermisoTrabajo(trx: Trx | Db, maquinaId: string | null): Promise<string[]> {
  const r = await sql<{ id: string }>`
    SELECT u.id FROM usuario u WHERE u.activo AND sigi_tiene_permiso(u.id, 'permiso_trabajo.aprobar')
       AND (${maquinaId}::uuid IS NULL OR sigi_tiene_permiso(u.id, 'maquinas.ver_todas') OR sigi_alcance_vigente(u.id, ${maquinaId}::uuid))`.execute(trx);
  return r.rows.map((x) => x.id);
}

export async function prevencionistasDestino(trx: Trx | Db, maquinaId: string): Promise<string[]> {
  const r = await sql<{ id: string }>`
    SELECT usuario_id AS id FROM sigi_responsables(${maquinaId}::uuid, ARRAY['PREVENCIONISTA'], '{}'::uuid[])
    UNION
    SELECT u.id FROM usuario u WHERE u.activo AND sigi_tiene_permiso(u.id, 'loto.autorizar')
       AND (sigi_tiene_permiso(u.id, 'maquinas.ver_todas') OR sigi_alcance_vigente(u.id, ${maquinaId}::uuid))`.execute(trx);
  return r.rows.map((x) => x.id);
}

/** Participantes de la solicitud: quien la reportó y los técnicos que intervienen. */
export async function participantes(trx: Trx | Db, solicitudId: string): Promise<{ usuarioId: string; motivo: MotivoDestino }[]> {
  const s = await trx.selectFrom('solicitud_mantenimiento').select('creada_por').where('id', '=', solicitudId).executeTakeFirstOrThrow();
  const tecs = await trx.selectFrom('intervencion').select('tecnico_id').where('solicitud_id', '=', solicitudId).where('reemplazada_en', 'is', null).execute();
  return [{ usuarioId: s.creada_por, motivo: 'SOLICITANTE' as const }, ...tecs.map((t) => ({ usuarioId: t.tecnico_id, motivo: 'PARTICIPANTE' as const }))];
}

/**
 * Alerta de nueva falla (5.3 y 6.2): a los técnicos de la especialidad (requiere reconocimiento) y,
 * como información, a los supervisores configurados. Si hubo técnicos notificados, la solicitud pasa a
 * "Técnico notificado"; si no, queda en "Falla reportada" y el escalamiento avisará a supervisión.
 */
export async function alertarNuevaSolicitud(trx: Trx, solicitudId: string, usuarioId: string, derivada = false) {
  const d = await datosSolicitud(trx, solicitudId);
  const tecnicos = await tecnicosDestino(trx, solicitudId, d.especialidades);
  const critica = d.prioridad === 'CRITICA';
  const cuerpo = `${d.tipo} en ${d.maquina} (${textoUbicacion(d)}). ${d.descripcion}`;
  const tipo = derivada ? 'SOLICITUD_DERIVADA' : critica ? 'FALLA_CRITICA' : 'NUEVA_FALLA';
  const titulo = `${derivada ? 'Solicitud derivada' : critica ? 'FALLA CRÍTICA' : 'Nueva falla'} · ${d.maquina} · ${d.codigo}`;
  await crearNotificacion(trx, { tipo, solicitudId, maquinaId: d.maquina_id, prioridad: d.prioridad, titulo, cuerpo, requiereReconocimiento: true,
    destinatarios: tecnicos.map((u) => ({ usuarioId: u, motivo: 'ESPECIALIDAD' as const })) });
  if (!derivada) {
    const sup = (await supervisoresDestino(trx, d.maquina_id, d.especialidades)).filter((u) => !tecnicos.includes(u));
    if (sup.length) {
      await crearNotificacion(trx, { tipo, solicitudId, maquinaId: d.maquina_id, prioridad: d.prioridad, titulo, cuerpo,
        destinatarios: sup.map((u) => ({ usuarioId: u, motivo: 'RESPONSABLE' as const })) });
    }
  }
  if (tecnicos.length && d.estado === 'FALLA_REPORTADA') {
    await cambiarEstado(trx, solicitudId, 'TECNICO_NOTIFICADO', usuarioId, { datos: { tecnicos: tecnicos.length } });
  } else if (!tecnicos.length) {
    await registrarEvento(trx, { tipo: 'SIN_TECNICOS_DISPONIBLES', usuarioId, entidad: 'solicitud_mantenimiento', entidadId: solicitudId,
      solicitudId, maquinaId: d.maquina_id, observaciones: 'Ningún técnico con la especialidad y el alcance vigente; se escalará a supervisión' });
  }
  return tecnicos;
}

/**
 * Cambia el estado de una solicitud. La base valida la transición, exige motivo en las esperas
 * y abre/cierra los tramos de tiempo con la hora del servidor. Registra el evento con estado anterior y nuevo.
 */
export async function cambiarEstado(trx: Trx, solicitudId: string, nuevo: string, usuarioId: string,
  op: { motivo?: string | null; observaciones?: string | null; datos?: Record<string, unknown>; ip?: string } = {}) {
  const actual = await trx.selectFrom('solicitud_mantenimiento').select(['estado', 'maquina_id']).where('id', '=', solicitudId).forUpdate().executeTakeFirstOrThrow();
  await sql`SELECT set_config('sigi.motivo', ${op.motivo ?? ''}, true)`.execute(trx);
  await trx.updateTable('solicitud_mantenimiento').set({ estado: nuevo }).where('id', '=', solicitudId).execute();
  await sql`SELECT set_config('sigi.motivo', '', true)`.execute(trx);
  await registrarEvento(trx, { tipo: 'SOLICITUD_ESTADO', usuarioId, entidad: 'solicitud_mantenimiento', entidadId: solicitudId, solicitudId,
    maquinaId: actual.maquina_id, estadoAnterior: actual.estado, estadoNuevo: nuevo, observaciones: op.motivo ?? op.observaciones ?? null, datos: op.datos, ip: op.ip });
  await publicarAviso(trx, { t: 'solicitud', id: solicitudId });
}

// ---------------------------------------------------------------------
// Trabajador de alertas: repetición hasta el reconocimiento, envío push y escalamiento (6.2 y 14).
// ---------------------------------------------------------------------

/** Una notificación que requiere reconocimiento sigue vigente mientras su motivo siga pendiente. */
export const VIGENTE = sql<boolean>`(
  n.requiere_reconocimiento AND nd.reconocida_en IS NULL AND CASE
    WHEN n.tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SOLICITUD_DERIVADA')
      THEN EXISTS (SELECT 1 FROM solicitud_mantenimiento s WHERE s.id = n.solicitud_id AND s.estado IN ('FALLA_REPORTADA', 'TECNICO_NOTIFICADO'))
       -- quien rechazó ya respondió; una derivación reemplaza a la alerta anterior
       AND NOT EXISTS (SELECT 1 FROM solicitud_accion a WHERE a.solicitud_id = n.solicitud_id AND a.usuario_id = nd.usuario_id AND a.tipo = 'RECHAZO')
       AND NOT EXISTS (SELECT 1 FROM notificacion n2 WHERE n2.solicitud_id = n.solicitud_id AND n2.creada_en > n.creada_en
                        AND n2.tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SOLICITUD_DERIVADA') AND n2.requiere_reconocimiento)
    WHEN n.tipo = 'SIN_RESPUESTA'
      THEN EXISTS (SELECT 1 FROM solicitud_mantenimiento s WHERE s.id = n.solicitud_id AND s.estado IN ('FALLA_REPORTADA', 'TECNICO_NOTIFICADO'))
    WHEN n.tipo = 'SOLICITUD_BLOQUEO'
      THEN EXISTS (SELECT 1 FROM permiso_loto b WHERE (b.solicitud_id = n.solicitud_id OR b.orden_id = n.orden_id) AND b.firmado_en IS NULL AND b.en_camino_en IS NULL AND b.retiro_declarado_en IS NULL)
    WHEN n.tipo = 'PREVENTIVO_ATRASADO'
      THEN EXISTS (SELECT 1 FROM orden_trabajo o WHERE o.id = n.orden_id AND o.estado = 'PROGRAMADA')
    ELSE true END)`;

/**
 * La notificación está "lista" (doble visto ✓✓, estilo WhatsApp) cuando ya no queda nada por hacer:
 * el trabajo que la originó terminó. Un pedido de bloqueo queda listo cuando los bloqueos se terminaron;
 * una falla, cuando la solicitud se cerró; una orden, cuando se ejecutó o se anuló; un permiso de trabajo, al cerrarse.
 * Sin trabajo asociado, queda lista al reconocerla (o al verla, si es informativa).
 */
export const LISTA = sql<boolean>`(CASE
    WHEN n.tipo = 'SOLICITUD_BLOQUEO'
      THEN EXISTS (SELECT 1 FROM permiso_loto b WHERE (b.solicitud_id = n.solicitud_id OR b.orden_id = n.orden_id
                     OR EXISTS (SELECT 1 FROM permiso_loto_orden po WHERE po.permiso_loto_id = b.id AND po.orden_id = n.orden_id))
                   AND (b.terminado_en IS NOT NULL OR b.firmado_en IS NOT NULL OR b.retiro_declarado_en IS NOT NULL))
        OR EXISTS (SELECT 1 FROM orden_trabajo o WHERE o.id = n.orden_id AND o.estado IN ('EJECUTADA', 'INCUMPLIDA', 'ANULADA'))
        OR EXISTS (SELECT 1 FROM solicitud_mantenimiento s WHERE s.id = n.solicitud_id AND s.cerrada_en IS NOT NULL)
    WHEN n.solicitud_id IS NOT NULL
      THEN EXISTS (SELECT 1 FROM solicitud_mantenimiento s WHERE s.id = n.solicitud_id AND s.cerrada_en IS NOT NULL)
    WHEN n.orden_id IS NOT NULL
      THEN EXISTS (SELECT 1 FROM orden_trabajo o WHERE o.id = n.orden_id AND o.estado IN ('EJECUTADA', 'INCUMPLIDA', 'ANULADA'))
    WHEN n.permiso_trabajo_id IS NOT NULL
      THEN EXISTS (SELECT 1 FROM permiso_trabajo pt WHERE pt.id = n.permiso_trabajo_id AND pt.estado IN ('CERRADO', 'ANULADO', 'RECHAZADO'))
    ELSE (nd.reconocida_en IS NOT NULL OR (NOT n.requiere_reconocimiento AND nd.vista_en IS NOT NULL)) END)`;

export interface ResultadoAlertas { push: number; repeticiones: number; escaladas: number }

let pushConfigurado: string | null = null;
function configurarPush(config: Config): boolean {
  if (!config.vapidPublica || !config.vapidPrivada) return false;
  if (pushConfigurado !== config.vapidPublica) {
    webpush.setVapidDetails(config.vapidContacto, config.vapidPublica, config.vapidPrivada);
    pushConfigurado = config.vapidPublica;
  }
  return true;
}

async function enviarPush(db: Db, config: Config, usuarioId: string, carga: Record<string, unknown>): Promise<string | null> {
  if (!configurarPush(config)) return 'Push no configurado (faltan claves VAPID)';
  const subs = await db.selectFrom('suscripcion_push').select(['id', 'endpoint', 'p256dh', 'auth'])
    .where('usuario_id', '=', usuarioId).where('revocada_en', 'is', null).execute();
  if (!subs.length) return 'Sin dispositivos suscritos';
  let ok = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(carga), { TTL: 300, urgency: 'high' });
      ok += 1;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      const msg = `${status ?? ''} ${(e as Error).message}`.trim().slice(0, 300);
      // 404/410: el navegador anuló la suscripción.
      await db.updateTable('suscripcion_push').set(status === 404 || status === 410 ? { revocada_en: new Date(), ultimo_error: msg } : { ultimo_error: msg })
        .where('id', '=', s.id).execute();
    }
  }
  return ok ? null : 'No se pudo entregar a ningún dispositivo';
}

/**
 * Revisión periódica. Solo una instancia la ejecuta a la vez (bloqueo consultivo de PostgreSQL).
 * Todos los tiempos se comparan con la hora del servidor de base de datos.
 */
export async function procesarAlertas(db: Db, config: Config): Promise<ResultadoAlertas> {
  const res: ResultadoAlertas = { push: 0, repeticiones: 0, escaladas: 0 };
  // El bloqueo consultivo es de sesión: se toma y se libera en la misma conexión del pool.
  return db.connection().execute(async (c) => {
  const lock = await sql<{ ok: boolean }>`SELECT pg_try_advisory_lock(735001) AS ok`.execute(c);
  if (!lock.rows[0]!.ok) return res;
  try {
    // 1) Push de notificaciones nuevas.
    const nuevas = await db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as n', 'n.id', 'nd.notificacion_id')
      .select(['nd.id', 'nd.usuario_id', 'n.id as notificacion_id', 'n.titulo', 'n.cuerpo', 'n.solicitud_id', 'n.orden_id', 'n.prioridad', 'n.requiere_reconocimiento'])
      .where('nd.push_enviado_en', 'is', null).where('nd.push_error', 'is', null)
      .where('nd.enviada_en', '>', sql<Date>`now() - interval '1 hour'`).limit(200).execute();
    for (const x of nuevas) {
      const error = await enviarPush(db, config, x.usuario_id, cargaPush(x));
      await db.updateTable('notificacion_destinatario').set(error ? { push_error: error } : { push_enviado_en: sql`clock_timestamp()` as never }).where('id', '=', x.id).execute();
      if (!error) res.push += 1;
    }

    // 2) Repetición mientras no se reconozca (sonido en la app y push).
    const repetir = await sql<{ id: string; usuario_id: string; notificacion_id: string; titulo: string; cuerpo: string; solicitud_id: string | null; orden_id: string | null; prioridad: string; requiere_reconocimiento: boolean }>`
      SELECT nd.id, nd.usuario_id, n.id AS notificacion_id, n.titulo, n.cuerpo, n.solicitud_id, n.orden_id, n.prioridad, n.requiere_reconocimiento
        FROM notificacion_destinatario nd JOIN notificacion n ON n.id = nd.notificacion_id JOIN politica_alerta p ON p.prioridad = n.prioridad
       WHERE ${VIGENTE} AND nd.repeticiones < p.max_repeticiones
         AND clock_timestamp() - coalesce(nd.ultima_repeticion_en, nd.enviada_en) >= make_interval(secs => p.repetir_seg)
       LIMIT 500`.execute(db);
    for (const x of repetir.rows) {
      await db.updateTable('notificacion_destinatario').set({ repeticiones: sql`repeticiones + 1` as never, ultima_repeticion_en: sql`clock_timestamp()` as never })
        .where('id', '=', x.id).execute();
      await publicarAviso(db, { t: 'notificacion', id: x.notificacion_id, usuarios: [x.usuario_id] });
      await enviarPush(db, config, x.usuario_id, { ...cargaPush(x), repeticion: true });
      res.repeticiones += 1;
    }

    // 3) Escalamiento al supervisor si nadie reconoció dentro del plazo de la prioridad.
    const escalar = await sql<{ notificacion_id: string; solicitud_id: string; prioridad: string }>`
      SELECT DISTINCT n.id AS notificacion_id, n.solicitud_id, n.prioridad
        FROM notificacion n JOIN notificacion_destinatario nd ON nd.notificacion_id = n.id
        JOIN politica_alerta p ON p.prioridad = n.prioridad
       WHERE n.tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SOLICITUD_DERIVADA') AND n.requiere_reconocimiento
         AND ${VIGENTE} AND nd.escalada_en IS NULL
         AND clock_timestamp() - n.creada_en >= make_interval(secs => p.escalar_seg)
      UNION
      -- Solicitudes sin ningún técnico notificado: se escalan con el mismo plazo, desde su creación.
      SELECT NULL, s.id, s.prioridad FROM solicitud_mantenimiento s JOIN politica_alerta p ON p.prioridad = s.prioridad
       WHERE s.estado = 'FALLA_REPORTADA' AND s.cerrada_en IS NULL
         AND clock_timestamp() - s.creada_en >= make_interval(secs => p.escalar_seg)
         AND NOT EXISTS (SELECT 1 FROM notificacion x WHERE x.solicitud_id = s.id AND x.tipo = 'SIN_RESPUESTA'
                          AND x.creada_en >= coalesce((SELECT max(t.inicio) FROM solicitud_tramo t WHERE t.solicitud_id = s.id AND t.estado = 'FALLA_REPORTADA'), s.creada_en))`.execute(db);
    for (const e of escalar.rows) {
      await db.transaction().execute(async (trx) => {
        const d = await datosSolicitud(trx, e.solicitud_id);
        const minutos = Math.round((Date.now() - new Date(d.creada_en).getTime()) / 60000);
        const sup = await supervisoresDestino(trx, d.maquina_id, d.especialidades);
        if (sup.length) {
          await crearNotificacion(trx, {
            tipo: 'SIN_RESPUESTA', solicitudId: d.id, maquinaId: d.maquina_id, prioridad: d.prioridad, requiereReconocimiento: true,
            titulo: `Sin respuesta · ${d.maquina} · ${d.codigo}`,
            cuerpo: `Nadie ha reconocido la solicitud en ${minutos} min. ${d.tipo} en ${d.maquina} (${textoUbicacion(d)}). ${d.descripcion}`,
            destinatarios: sup.map((u) => ({ usuarioId: u, motivo: 'ESCALAMIENTO' as const })),
          });
        }
        if (e.notificacion_id) {
          await trx.updateTable('notificacion_destinatario').set({ escalada_en: sql`clock_timestamp()` as never })
            .where('notificacion_id', '=', e.notificacion_id).where('escalada_en', 'is', null).execute();
        } else if (!sup.length) {
          // Sin técnicos ni supervisores: se deja constancia una sola vez con una notificación sin destinatarios.
          await crearNotificacion(trx, { tipo: 'SIN_RESPUESTA', solicitudId: d.id, maquinaId: d.maquina_id, prioridad: d.prioridad,
            titulo: `Sin respuesta · ${d.maquina} · ${d.codigo}`, cuerpo: 'Sin técnicos ni supervisores configurados para esta máquina', destinatarios: [] });
        }
        await registrarEvento(trx, { tipo: 'SOLICITUD_ESCALADA', usuarioId: null, entidad: 'solicitud_mantenimiento', entidadId: d.id, solicitudId: d.id,
          maquinaId: d.maquina_id, observaciones: sup.length ? `Escalada a ${sup.length} supervisor(es)` : 'Sin supervisores configurados para escalar', datos: { minutos } });
      });
      res.escaladas += 1;
    }
  } finally {
    await sql`SELECT pg_advisory_unlock(735001)`.execute(c);
  }
  return res;
  });
}

function cargaPush(x: { notificacion_id: string; titulo: string; cuerpo: string; solicitud_id: string | null; orden_id?: string | null; prioridad: string; requiere_reconocimiento: boolean }) {
  return { id: x.notificacion_id, titulo: x.titulo, cuerpo: x.cuerpo, prioridad: x.prioridad, requiere: x.requiere_reconocimiento,
    url: x.solicitud_id ? `/app/solicitudes/${x.solicitud_id}` : x.orden_id ? `/app/ordenes/${x.orden_id}` : '/app/notificaciones' };
}
