/** Configuración leída de variables de entorno. Ver .env.example en la raíz. */
function entero(nombre: string, porDefecto: number): number {
  const v = process.env[nombre];
  if (v === undefined || v === '') return porDefecto;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Variable ${nombre} debe ser un entero positivo`);
  return n;
}

export interface Config {
  databaseUrl: string;
  port: number;
  host: string;
  cookieSecure: boolean;
  /** Proxies de confianza para X-Forwarded-For/Proto (IP real y HTTPS). 'loopback': solo un túnel o proxy en el mismo equipo. */
  confiarProxy: string;
  sesionHoras: number;
  sesionInactividadMin: number;
  loginMaxIntentos: number;
  loginBloqueoMin: number;
  origenWeb: string | null;
  loginLimitePorMinuto: number;
  dirArchivos: string;
  maxArchivoMb: number;
  /** Claves VAPID para Web Push (npm run vapid). Sin ellas, las notificaciones push quedan desactivadas y la UI lo indica. */
  vapidPublica: string | null;
  vapidPrivada: string | null;
  vapidContacto: string;
  /** Ejecuta en este proceso la revisión periódica de alertas (repeticiones, push y escalamiento). */
  trabajadorAlertas: boolean;
  alertasIntervaloSeg: number;
  /** Integración con SAP PM (códigos SAP, exportación, vínculo IH06). Se activa por instalación con SAP_ACTIVO=true. */
  sapActivo: boolean;
}

export function cargarConfig(sobre: Partial<Config> = {}): Config {
  const databaseUrl = sobre.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Falta DATABASE_URL');
  return {
    databaseUrl,
    port: sobre.port ?? entero('PORT', 3000),
    host: sobre.host ?? process.env.HOST ?? '0.0.0.0',
    cookieSecure: sobre.cookieSecure ?? process.env.COOKIE_SECURE !== 'false',
    confiarProxy: sobre.confiarProxy ?? process.env.CONFIAR_PROXY ?? 'loopback',
    sesionHoras: sobre.sesionHoras ?? entero('SESION_HORAS', 12),
    sesionInactividadMin: sobre.sesionInactividadMin ?? entero('SESION_INACTIVIDAD_MIN', 120),
    loginMaxIntentos: sobre.loginMaxIntentos ?? entero('LOGIN_MAX_INTENTOS', 5),
    loginBloqueoMin: sobre.loginBloqueoMin ?? entero('LOGIN_BLOQUEO_MIN', 15),
    origenWeb: sobre.origenWeb ?? process.env.ORIGEN_WEB ?? null,
    loginLimitePorMinuto: sobre.loginLimitePorMinuto ?? entero('LOGIN_LIMITE_POR_MINUTO', 20),
    dirArchivos: sobre.dirArchivos ?? process.env.DIR_ARCHIVOS ?? './storage',
    maxArchivoMb: sobre.maxArchivoMb ?? entero('MAX_ARCHIVO_MB', 8),
    vapidPublica: sobre.vapidPublica !== undefined ? sobre.vapidPublica : process.env.VAPID_PUBLICA || null,
    vapidPrivada: sobre.vapidPrivada !== undefined ? sobre.vapidPrivada : process.env.VAPID_PRIVADA || null,
    vapidContacto: sobre.vapidContacto ?? process.env.VAPID_CONTACTO ?? 'mailto:mantenimiento@localhost',
    trabajadorAlertas: sobre.trabajadorAlertas ?? process.env.TRABAJADOR_ALERTAS !== 'false',
    alertasIntervaloSeg: sobre.alertasIntervaloSeg ?? entero('ALERTAS_INTERVALO_SEG', 5),
    sapActivo: sobre.sapActivo ?? process.env.SAP_ACTIVO === 'true',
  };
}
