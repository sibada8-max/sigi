import type { FastifyPluginAsync } from 'fastify';
import { networkInterfaces } from 'node:os';
import { exigirSesionActiva } from '../../core/acceso';

/**
 * Acceso desde el celular (iPhone y Android): direcciones de este servidor en la red local, para abrir SIGI desde un
 * teléfono conectado al mismo Wi-Fi. Solo informa; no abre puertos ni expone nada a internet.
 */
export const rutasSistema: FastifyPluginAsync = async (app) => {
  const { config } = app;
  app.get('/sistema/acceso-movil', { preHandler: exigirSesionActiva() }, async (req) => {
    const ips = Object.entries(networkInterfaces()).flatMap(([nombre, lista]) => (lista ?? [])
      .filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))
      .map((i) => ({ interfaz: nombre, direccion: `http://${i.address}:${config.port}` })));
    const https = req.protocol === 'https';
    return {
      direcciones: ips,
      https,
      // Con COOKIE_SECURE activo, el inicio de sesión solo funciona por HTTPS: en la red local (http) debe estar en false.
      cookie_segura: config.cookieSecure,
      inicio_sesion_por_red_local: !config.cookieSecure,
    };
  });
};
