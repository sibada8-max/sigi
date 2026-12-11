import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { crearUsuario, nuevaApp, PASS } from './ayudas';

let app: FastifyInstance;
beforeAll(async () => { app = await nuevaApp(); });
afterAll(async () => { await app.close(); });

const login = (username: string, headers: Record<string, string>, remoteAddress?: string) =>
  app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-sigi': '1', ...headers }, payload: { username, password: PASS }, remoteAddress });

describe('Acceso desde el celular: Wi-Fi local y túnel HTTPS', () => {
  it('por Wi-Fi (http) la cookie no es Secure; por un túnel HTTPS en el mismo equipo sí lo es', async () => {
    const u = await crearUsuario(app, ['TECNICO_ELECTRICO']);
    const lan = await login(u.username, {}, '192.168.1.50');
    expect(lan.statusCode).toBe(200);
    expect(lan.cookies.find((c) => c.name === 'sigi_sesion')?.secure).toBeFalsy();

    const tunel = await login(u.username, { 'x-forwarded-proto': 'https', 'x-forwarded-for': '200.1.2.3' }, '127.0.0.1');
    expect(tunel.statusCode).toBe(200);
    const c = tunel.cookies.find((x) => x.name === 'sigi_sesion')!;
    expect(c.secure).toBe(true);
    const info = await app.inject({ method: 'GET', url: '/api/sistema/acceso-movil', headers: { cookie: `sigi_sesion=${c.value}`, 'x-forwarded-proto': 'https' }, remoteAddress: '127.0.0.1' });
    expect(info.json().https).toBe(true);
    const ips = (await app.db.selectFrom('sesion').select('ip').where('usuario_id', '=', u.id).execute()).map((x) => x.ip);
    expect(ips).toContain('200.1.2.3'); // IP real del celular, entregada por el túnel local
  });

  it('un equipo de la red no puede falsear su IP ni el HTTPS con cabeceras (solo se confía en el propio equipo)', async () => {
    const u = await crearUsuario(app, ['TECNICO_ELECTRICO']);
    const r = await login(u.username, { 'x-forwarded-proto': 'https', 'x-forwarded-for': '10.9.9.9' }, '192.168.1.77');
    expect(r.statusCode).toBe(200);
    expect(r.cookies.find((c) => c.name === 'sigi_sesion')?.secure).toBeFalsy();
    const s = await app.db.selectFrom('sesion').select('ip').where('usuario_id', '=', u.id).executeTakeFirstOrThrow();
    expect(s.ip).toBe('192.168.1.77');
  });
});
