import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import estaticos from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { cargarConfig, type Config } from './core/config';
import { crearDb, type Db } from './core/db';
import { cargarSesion, COOKIE_SESION } from './core/acceso';
import { ErrorSigi, manejarError } from './core/errores';
import { rutasAuth } from './modules/auth/rutas';
import { rutasAdmin } from './modules/admin/rutas';
import { rutasActivos } from './modules/activos/rutas';
import { rutasAuditoria } from './modules/auditoria/rutas';
import { rutasArchivos } from './modules/archivos/rutas';
import { rutasProduccion } from './modules/produccion/rutas';
import { rutasMantenimiento } from './modules/mantenimiento/rutas';
import { rutasSupervision } from './modules/supervision/rutas';
import { rutasOee } from './modules/supervision/oee';
import { rutasCalidad } from './modules/calidad/rutas';
import { rutasPreventivo } from './modules/preventivo/rutas';
import { rutasPrevencion } from './modules/prevencion/rutas';
import { rutasContratistas } from './modules/contratistas/rutas';
import { rutasTrabajosContratistas } from './modules/contratistas/trabajos';
import { rutasPortal } from './modules/contratistas/portal';
import { rutasSistema } from './modules/sistema/rutas';
import { rutasSap } from './modules/sap/rutas';
import { procesarPreventivo } from './modules/preventivo/servicio';
import { rutasNotificaciones } from './modules/notificaciones/rutas';
import { procesarAlertas } from './modules/notificaciones/servicio';
import websocket from '@fastify/websocket';
import { CentroTiempoReal } from './core/tiempo-real';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
    tiempoReal: CentroTiempoReal;
  }
}

export async function construirApp(opciones: { config?: Partial<Config>; logger?: boolean } = {}): Promise<FastifyInstance> {
  const config = cargarConfig(opciones.config);
  const app = Fastify({ logger: opciones.logger ?? true, trustProxy: config.confiarProxy, bodyLimit: 1_000_000 });
  const db = crearDb(config.databaseUrl);

  app.decorate('db', db);
  app.decorate('config', config);
  app.decorateRequest('usuario', null);

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.setErrorHandler(manejarError);
  // En producción la API sirve también la aplicación web compilada (apps/web/dist), en el mismo origen.
  const dirWeb = process.env.WEB_DIST ? resolve(process.env.WEB_DIST) : null;
  const sirveWeb = !!dirWeb && existsSync(dirWeb);
  if (sirveWeb) await app.register(estaticos, { root: dirWeb! });

  app.setNotFoundHandler((req, reply) => {
    if (sirveWeb && req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/assets/')) return reply.sendFile('index.html');
    return reply.status(404).send({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'Ruta no encontrada' } });
  });

  // Protección CSRF: toda petición que modifica datos debe incluir la cabecera X-SIGI.
  // Un formulario de otro sitio no puede enviar cabeceras personalizadas sin pasar por CORS.
  app.addHook('onRequest', async (req) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-sigi'] !== '1') {
      throw new ErrorSigi(403, 'CSRF', 'Petición rechazada: falta la cabecera de seguridad');
    }
  });

  app.addHook('preHandler', async (req) => {
    req.usuario = await cargarSesion(db, req.cookies[COOKIE_SESION], config);
  });

  app.get('/api/salud', async () => {
    await db.selectNoFrom((eb) => eb.val(1).as('ok')).execute();
    return { estado: 'ok', hora_servidor: new Date().toISOString() };
  });

  await app.register(rutasAuth, { prefix: '/api/auth' });
  await app.register(rutasAdmin, { prefix: '/api/admin' });
  await app.register(rutasActivos, { prefix: '/api' });
  await app.register(rutasAuditoria, { prefix: '/api' });
  await app.register(rutasArchivos, { prefix: '/api' });
  await app.register(rutasProduccion, { prefix: '/api' });
  await app.register(rutasMantenimiento, { prefix: '/api' });
  await app.register(rutasSupervision, { prefix: '/api' });
  await app.register(rutasOee, { prefix: '/api' });
  await app.register(rutasCalidad, { prefix: '/api' });
  await app.register(rutasPreventivo, { prefix: '/api' });
  await app.register(rutasPrevencion, { prefix: '/api' });
  await app.register(rutasContratistas, { prefix: '/api' });
  await app.register(rutasTrabajosContratistas, { prefix: '/api' });
  await app.register(rutasPortal, { prefix: '/api' });
  await app.register(rutasSistema, { prefix: '/api' });
  await app.register(rutasNotificaciones, { prefix: '/api' });
  // SIGI con SAP o sin SAP: el mismo código; la instalación decide con SAP_ACTIVO (decisión de Luis Sibada, 2026-12-18).
  if (config.sapActivo) await app.register(rutasSap, { prefix: '/api' });

  // Tiempo real (6.2): WebSocket autenticado por la cookie de sesión; los avisos llegan por LISTEN/NOTIFY.
  const tiempoReal = new CentroTiempoReal(config.databaseUrl, (m, e) => app.log.warn({ err: e }, m));
  app.decorate('tiempoReal', tiempoReal);
  await app.register(websocket);
  app.get('/api/ws', { websocket: true }, (socket, req) => {
    const u = req.usuario;
    if (!u || u.debeCambiarPassword) { socket.close(4401, 'Sin sesión'); return; }
    tiempoReal.agregar(u.id, socket);
    socket.send(JSON.stringify({ t: 'hola', hora_servidor: new Date().toISOString() }));
  });
  app.addHook('onReady', async () => { await tiempoReal.iniciar(); });
  app.addHook('onClose', async () => { await tiempoReal.cerrar(); });

  // Trabajador de alertas: repeticiones, push y escalamiento. Un bloqueo en la base evita que dos instancias lo hagan a la vez.
  if (config.trabajadorAlertas) {
    let ocupado = false;
    const revisar = () => {
      if (ocupado) return;
      ocupado = true;
      procesarAlertas(db, config).catch((e) => app.log.error({ err: e }, 'Error al procesar alertas')).finally(() => { ocupado = false; });
    };
    // Preventivo (sección 13): generación de órdenes y avisos de próximas y atrasadas, cada minuto.
    let ultimoPreventivo = 0;
    const revisarPreventivo = () => {
      if (Date.now() - ultimoPreventivo < 60_000) return;
      ultimoPreventivo = Date.now();
      procesarPreventivo(db).catch((e) => app.log.error({ err: e }, 'Error al procesar el preventivo'));
    };
    let reloj: NodeJS.Timeout | null = null;
    app.addHook('onReady', async () => { reloj = setInterval(() => { revisar(); revisarPreventivo(); }, config.alertasIntervaloSeg * 1000); });
    tiempoReal.alAviso((a) => { if (a.t === 'notificacion' && a.id) setTimeout(revisar, 200); });
    app.addHook('onClose', async () => { if (reloj) clearInterval(reloj); });
  }

  app.addHook('onClose', async () => { await db.destroy(); });
  return app;
}
