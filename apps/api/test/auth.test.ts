import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Cliente, PASS, clienteCon, crearUsuario, nuevaApp } from './ayudas';

let app: FastifyInstance;
beforeAll(async () => { app = await nuevaApp(); });
afterAll(async () => { await app.close(); });

describe('Autenticación y sesiones', () => {
  it('inicia sesión con credenciales válidas, emite cookie httpOnly y registra el evento', async () => {
    const u = await crearUsuario(app, ['OPERADOR']);
    const c = new Cliente(app);
    const r = await c.login(u.username);
    expect(r.statusCode).toBe(200);
    const cookie = r.cookies.find((x) => x.name === 'sigi_sesion')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Strict');
    const me = await c.get('/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().username).toBe(u.username);
    expect(me.json().permisos).toContain('falla.registrar');
    const ev = await app.db.selectFrom('evento').select('tipo').where('usuario_id', '=', u.id).where('tipo', '=', 'LOGIN').execute();
    expect(ev).toHaveLength(1);
  });

  it('la sesión guarda solo el hash del token, nunca el token', async () => {
    const u = await crearUsuario(app, ['OPERADOR']);
    const c = new Cliente(app);
    await c.login(u.username);
    const token = c.cookie.split('=')[1]!;
    const s = await app.db.selectFrom('sesion').select('token_hash').where('usuario_id', '=', u.id).executeTakeFirstOrThrow();
    expect(s.token_hash).not.toBe(token);
    expect(s.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rechaza contraseña incorrecta y usuario inexistente con el mismo mensaje', async () => {
    const u = await crearUsuario(app, ['OPERADOR']);
    const a = await new Cliente(app).login(u.username, 'incorrecta-999');
    const b = await new Cliente(app).login('no-existe-xyz', 'incorrecta-999');
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().error.mensaje).toBe(b.json().error.mensaje);
  });

  it('bloquea el usuario tras 5 intentos fallidos, incluso con la contraseña correcta', async () => {
    const u = await crearUsuario(app, ['OPERADOR']);
    for (let i = 0; i < 5; i++) await new Cliente(app).login(u.username, 'mala-clave-1');
    const r = await new Cliente(app).login(u.username, PASS);
    expect(r.statusCode).toBe(423);
    const ev = await app.db.selectFrom('evento').select('tipo').where('entidad_id', '=', u.id).where('tipo', '=', 'USUARIO_BLOQUEADO').execute();
    expect(ev).toHaveLength(1);
  });

  it('el administrador puede desbloquear un usuario bloqueado', async () => {
    const { c: admin } = await clienteCon(app, ['ADMIN']);
    const u = await crearUsuario(app, ['OPERADOR']);
    for (let i = 0; i < 5; i++) await new Cliente(app).login(u.username, 'mala-clave-1');
    expect((await admin.post(`/api/admin/usuarios/${u.id}/desbloquear`)).statusCode).toBe(200);
    expect((await new Cliente(app).login(u.username)).statusCode).toBe(200);
  });

  it('un usuario desactivado no puede iniciar sesión y pierde sus sesiones abiertas', async () => {
    const { c: admin } = await clienteCon(app, ['ADMIN']);
    const { id, username, c } = await clienteCon(app, ['OPERADOR']);
    expect((await admin.patch(`/api/admin/usuarios/${id}/activo`, { activo: false })).statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
    expect((await new Cliente(app).login(username)).statusCode).toBe(401);
  });

  it('cerrar sesión revoca la sesión en el servidor', async () => {
    const { c } = await clienteCon(app, ['OPERADOR']);
    const cookieVieja = c.cookie;
    expect((await c.post('/api/auth/logout')).statusCode).toBe(200);
    const r = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookieVieja } });
    expect(r.statusCode).toBe(401);
  });

  it('obliga a cambiar la contraseña temporal antes de usar el sistema', async () => {
    const { c } = await clienteCon(app, ['ADMIN'], { cambiarPassword: true });
    const bloqueado = await c.get('/api/admin/usuarios');
    expect(bloqueado.statusCode).toBe(403);
    expect(bloqueado.json().error.codigo).toBe('CAMBIO_PASSWORD_REQUERIDO');
    const debil = await c.post('/api/auth/cambiar-password', { actual: PASS, nueva: 'corta' });
    expect(debil.statusCode).toBe(400);
    const ok = await c.post('/api/auth/cambiar-password', { actual: PASS, nueva: 'NuevaClave-2026' });
    expect(ok.statusCode).toBe(200);
    expect((await c.get('/api/admin/usuarios')).statusCode).toBe(200);
  });

  it('cambiar la contraseña cierra las demás sesiones del usuario', async () => {
    const u = await crearUsuario(app, ['OPERADOR']);
    const a = new Cliente(app); await a.login(u.username);
    const b = new Cliente(app); await b.login(u.username);
    expect((await a.post('/api/auth/cambiar-password', { actual: PASS, nueva: 'OtraClave-2026' })).statusCode).toBe(200);
    expect((await a.get('/api/auth/me')).statusCode).toBe(200);
    expect((await b.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('lista y revoca sesiones propias por dispositivo', async () => {
    const u = await crearUsuario(app, ['OPERADOR']);
    const a = new Cliente(app); await a.login(u.username);
    const b = new Cliente(app); await b.login(u.username);
    const lista = (await a.get('/api/auth/sesiones')).json() as { id: string; actual: boolean }[];
    expect(lista).toHaveLength(2);
    const otra = lista.find((s) => !s.actual)!;
    expect((await a.delete(`/api/auth/sesiones/${otra.id}`)).statusCode).toBe(200);
    expect((await b.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('rechaza peticiones que modifican datos sin la cabecera anti-CSRF', async () => {
    const { c } = await clienteCon(app, ['ADMIN']);
    const r = await app.inject({ method: 'POST', url: '/api/admin/plantas', headers: { cookie: c.cookie }, payload: { codigo: 'X', nombre: 'X' } });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.codigo).toBe('CSRF');
  });

  it('sin sesión, las rutas protegidas responden 401', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/maquinas' });
    expect(r.statusCode).toBe(401);
  });
});
