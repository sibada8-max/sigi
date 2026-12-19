import type { FastifyInstance, InjectOptions } from 'fastify';
import { sql } from 'kysely';
import { construirApp } from '../src/app';
import { enTransaccion } from '../src/core/db';
import { hashPassword } from '../src/core/password';

export const PASS = 'Clave-Segura-123';

export async function nuevaApp(extra: { sapActivo?: boolean } = {}) {
  return construirApp({ logger: false, config: { sapActivo: extra.sapActivo ?? false, dirArchivos: '/tmp/sigi-test-archivos', cookieSecure: false, loginMaxIntentos: 5, loginBloqueoMin: 15, loginLimitePorMinuto: 10_000, trabajadorAlertas: false, vapidPublica: null, vapidPrivada: null } });
}

let n = 0;
/** Crea un usuario directamente en la base (para preparar escenarios de prueba). */
export async function crearUsuario(app: FastifyInstance, roles: string[], op: { cambiarPassword?: boolean; alcances?: { planta_id: string; nave_id?: string; area_id?: string }[]; especialidad?: string } = {}) {
  n += 1;
  const username = `u${Date.now().toString(36)}${n}`;
  const hash = await hashPassword(PASS);
  return enTransaccion(app.db, null, async (trx) => {
    const esp = op.especialidad ? (await trx.selectFrom('especialidad').select('id').where('codigo', '=', op.especialidad).executeTakeFirstOrThrow()).id : null;
    const u = await trx.insertInto('usuario').values({
      username, nombres: 'Prueba', apellidos: `Usuario ${n}`, password_hash: hash, debe_cambiar_password: op.cambiarPassword ?? false, especialidad_id: esp,
    }).returning('id').executeTakeFirstOrThrow();
    for (const codigo of roles) {
      const r = await trx.selectFrom('rol').select('id').where('codigo', '=', codigo).executeTakeFirstOrThrow();
      await trx.insertInto('usuario_rol').values({ usuario_id: u.id, rol_id: r.id }).execute();
    }
    for (const a of op.alcances ?? []) {
      await trx.insertInto('usuario_alcance').values({ usuario_id: u.id, planta_id: a.planta_id, nave_id: a.nave_id ?? null, area_id: a.area_id ?? null }).execute();
    }
    return { id: u.id, username };
  });
}

/** Cliente HTTP con cookie de sesión y cabecera anti-CSRF. */
export class Cliente {
  cookie = '';
  constructor(private app: FastifyInstance) {}

  async login(username: string, password = PASS) {
    const r = await this.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-sigi': '1' }, payload: { username, password } });
    const c = r.cookies.find((x) => x.name === 'sigi_sesion');
    if (c) this.cookie = `sigi_sesion=${c.value}`;
    return r;
  }

  pedir(method: InjectOptions['method'], url: string, payload?: unknown) {
    return this.app.inject({ method, url, payload: payload as never, headers: { cookie: this.cookie, 'x-sigi': '1' } });
  }
  get(url: string) { return this.pedir('GET', url); }
  post(url: string, p?: unknown) { return this.pedir('POST', url, p ?? {}); }
  put(url: string, p?: unknown) { return this.pedir('PUT', url, p); }
  patch(url: string, p?: unknown) { return this.pedir('PATCH', url, p); }
  delete(url: string) { return this.pedir('DELETE', url); }
}

export async function clienteCon(app: FastifyInstance, roles: string[], op?: Parameters<typeof crearUsuario>[2]) {
  const u = await crearUsuario(app, roles, op);
  const c = new Cliente(app);
  const r = await c.login(u.username);
  if (r.statusCode !== 200) throw new Error(`login falló: ${r.body}`);
  return { ...u, c };
}

/** Crea una planta → nave → área con códigos únicos para la prueba. */
export async function crearEstructura(admin: Cliente, sufijo: string) {
  const planta = (await admin.post('/api/admin/plantas', { codigo: `PL${sufijo}`, nombre: `Planta ${sufijo}` })).json();
  const nave = (await admin.post('/api/admin/naves', { planta_id: planta.id, codigo: 'N1', nombre: 'Nave 1' })).json();
  const area = (await admin.post('/api/admin/areas', { nave_id: nave.id, codigo: 'A1', nombre: 'Área 1' })).json();
  return { planta, nave, area };
}

export const ahoraDb = async (app: FastifyInstance) => (await sql<{ t: Date }>`SELECT now() AS t`.execute(app.db)).rows[0]!.t;

/** III. Metodología del verificador LOTO respondida completa (0.11.0): obligatoria al declarar los bloqueos terminados. */
export const METODOLOGIA_OK = [1, 2, 3, 4, 5, 6].map((n) => ({ n, respuesta: 'SI' as const }));
