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
  sesionHoras: number;
  sesionInactividadMin: number;
  loginMaxIntentos: number;
  loginBloqueoMin: number;
  origenWeb: string | null;
  loginLimitePorMinuto: number;
  dirArchivos: string;
  maxArchivoMb: number;
}

export function cargarConfig(sobre: Partial<Config> = {}): Config {
  const databaseUrl = sobre.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Falta DATABASE_URL');
  return {
    databaseUrl,
    port: sobre.port ?? entero('PORT', 3000),
    host: sobre.host ?? process.env.HOST ?? '0.0.0.0',
    cookieSecure: sobre.cookieSecure ?? process.env.COOKIE_SECURE !== 'false',
    sesionHoras: sobre.sesionHoras ?? entero('SESION_HORAS', 12),
    sesionInactividadMin: sobre.sesionInactividadMin ?? entero('SESION_INACTIVIDAD_MIN', 120),
    loginMaxIntentos: sobre.loginMaxIntentos ?? entero('LOGIN_MAX_INTENTOS', 5),
    loginBloqueoMin: sobre.loginBloqueoMin ?? entero('LOGIN_BLOQUEO_MIN', 15),
    origenWeb: sobre.origenWeb ?? process.env.ORIGEN_WEB ?? null,
    loginLimitePorMinuto: sobre.loginLimitePorMinuto ?? entero('LOGIN_LIMITE_POR_MINUTO', 20),
    dirArchivos: sobre.dirArchivos ?? process.env.DIR_ARCHIVOS ?? './storage',
    maxArchivoMb: sobre.maxArchivoMb ?? entero('MAX_ARCHIVO_MB', 8),
  };
}
