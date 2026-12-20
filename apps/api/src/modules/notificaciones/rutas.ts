import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaPoliticaAlerta, esquemaSuscripcionPush } from '@sigi/shared';
import { exigirPermiso, exigirSesionActiva } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { LISTA, publicarAviso, VIGENTE } from './servicio';

const idParam = z.object({ id: z.string().uuid() });

/** Centro de notificaciones (sección 14): historial propio, reconocimiento, suscripción push y política de alertas. */
export const rutasNotificaciones: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const sesion = exigirSesionActiva();

  app.get('/notificaciones', { preHandler: sesion }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ solo_pendientes: z.coerce.boolean().default(false) }).parse(req.query);
    let q = db.selectFrom('notificacion_destinatario as nd').innerJoin('notificacion as n', 'n.id', 'nd.notificacion_id')
      .leftJoin('politica_alerta as p', 'p.prioridad', 'n.prioridad')
      .select(['n.id', 'n.tipo', 'n.titulo', 'n.cuerpo', 'n.prioridad', 'n.solicitud_id', 'n.orden_id', 'n.permiso_trabajo_id', 'n.maquina_id', 'n.creada_en', 'n.requiere_reconocimiento',
        'nd.motivo', 'nd.vista_en', 'nd.reconocida_en', 'nd.repeticiones', 'nd.push_enviado_en', 'p.repetir_seg', sql<boolean>`${VIGENTE}`.as('alerta_activa'), sql<boolean>`${LISTA}`.as('lista')])
      .where('nd.usuario_id', '=', u.id);
    if (f.solo_pendientes) q = q.where(VIGENTE);
    // Estilo WhatsApp: arriba lo que falta reconocer; luego lo reconocido en curso (✓) y al final lo listo (✓✓).
    const lista = await q.orderBy(sql`CASE WHEN ${VIGENTE} OR (n.requiere_reconocimiento AND nd.reconocida_en IS NULL AND NOT ${LISTA}) THEN 0 WHEN NOT ${LISTA} THEN 1 ELSE 2 END`)
      .orderBy('n.creada_en', 'desc').limit(100).execute();
    const noVistas = await db.selectFrom('notificacion_destinatario').select(sql<number>`count(*)::int`.as('n'))
      .where('usuario_id', '=', u.id).where('vista_en', 'is', null).executeTakeFirstOrThrow();
    return { hora_servidor: new Date().toISOString(), no_vistas: noVistas.n, notificaciones: lista };
  });

  app.post('/notificaciones/vistas', { preHandler: sesion }, async (req) => {
    const u = req.usuario!;
    await db.updateTable('notificacion_destinatario').set({ vista_en: sql`clock_timestamp()` as never }).where('usuario_id', '=', u.id).where('vista_en', 'is', null).execute();
    return { ok: true };
  });

  /** Reconocimiento genérico (por ejemplo, un supervisor ante un escalamiento). Las alertas de técnicos se reconocen en la solicitud. */
  app.post('/notificaciones/:id/reconocer', { preHandler: sesion }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await trx.updateTable('notificacion_destinatario').set({ reconocida_en: sql`coalesce(reconocida_en, clock_timestamp())` as never, vista_en: sql`coalesce(vista_en, clock_timestamp())` as never })
        .where('notificacion_id', '=', id).where('usuario_id', '=', u.id).returning('notificacion_id').executeTakeFirst();
      if (!r) throw noEncontrado('Notificación');
      const n = await trx.selectFrom('notificacion').select(['tipo', 'solicitud_id', 'maquina_id']).where('id', '=', id).executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'NOTIFICACION_RECONOCIDA', usuarioId: u.id, entidad: 'notificacion', entidadId: id, solicitudId: n.solicitud_id,
        maquinaId: n.maquina_id, datos: { tipo: n.tipo }, ip: req.ip });
      await publicarAviso(trx, { t: 'notificacion', usuarios: [u.id] });
      return { ok: true };
    });
  });

  /** Clave pública VAPID (null si el servidor no tiene push configurado: la pantalla lo informa). */
  app.get('/notificaciones/push/clave', { preHandler: sesion }, async () => ({ clave: config.vapidPrivada ? config.vapidPublica : null }));

  app.post('/notificaciones/push/suscripcion', { preHandler: sesion }, async (req) => {
    const u = req.usuario!; const d = esquemaSuscripcionPush.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      await trx.updateTable('suscripcion_push').set({ revocada_en: new Date() }).where('endpoint', '=', d.endpoint).where('revocada_en', 'is', null).execute();
      const s = await trx.insertInto('suscripcion_push').values({ usuario_id: u.id, endpoint: d.endpoint, p256dh: d.keys.p256dh, auth: d.keys.auth,
        agente: String(req.headers['user-agent'] ?? '').slice(0, 300) }).returning('id').executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'PUSH_SUSCRITO', usuarioId: u.id, entidad: 'suscripcion_push', entidadId: s.id, ip: req.ip });
      return { ok: true, id: s.id };
    });
  });

  app.post('/notificaciones/push/baja', { preHandler: sesion }, async (req) => {
    const u = req.usuario!; const d = z.object({ endpoint: z.string().url() }).parse(req.body);
    await db.updateTable('suscripcion_push').set({ revocada_en: new Date() }).where('usuario_id', '=', u.id).where('endpoint', '=', d.endpoint).where('revocada_en', 'is', null).execute();
    return { ok: true };
  });

  app.get('/notificaciones/push/dispositivos', { preHandler: sesion }, async (req) =>
    db.selectFrom('suscripcion_push').select(['id', 'agente', 'creada_en', 'ultimo_error']).where('usuario_id', '=', req.usuario!.id).where('revocada_en', 'is', null).orderBy('creada_en', 'desc').execute());

  // Política de alertas (6.2): repetición y escalamiento por prioridad.
  app.get('/admin/politica-alertas', { preHandler: exigirPermiso('admin.notificaciones.configurar') }, async () =>
    db.selectFrom('politica_alerta').selectAll().orderBy(sql`CASE prioridad WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 WHEN 'MEDIA' THEN 3 ELSE 4 END`).execute());

  app.put('/admin/politica-alertas', { preHandler: exigirPermiso('admin.notificaciones.configurar') }, async (req) => {
    const u = req.usuario!; const { politicas } = esquemaPoliticaAlerta.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      for (const p of politicas) {
        await trx.updateTable('politica_alerta').set({ repetir_seg: p.repetir_seg, escalar_seg: p.escalar_seg, max_repeticiones: p.max_repeticiones, actualizado_en: new Date() })
          .where('prioridad', '=', p.prioridad).execute();
      }
      await registrarEvento(trx, { tipo: 'POLITICA_ALERTAS_MODIFICADA', usuarioId: u.id, entidad: 'politica_alerta', datos: { politicas }, ip: req.ip });
      return { ok: true };
    });
  });
};
