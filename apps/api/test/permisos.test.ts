import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { clienteCon, crearEstructura, crearUsuario, nuevaApp, PASS } from './ayudas';

let app: FastifyInstance;
beforeAll(async () => { app = await nuevaApp(); });
afterAll(async () => { await app.close(); });

const rolId = async (codigo: string) => (await app.db.selectFrom('rol').select('id').where('codigo', '=', codigo).executeTakeFirstOrThrow()).id;

describe('Prueba 8: permisos por perfil', () => {
  it('un operador no puede realizar acciones administrativas', async () => {
    const { c } = await clienteCon(app, ['OPERADOR']);
    const intentos = await Promise.all([
      c.get('/api/admin/usuarios'),
      c.post('/api/admin/usuarios', { username: 'intruso', nombres: 'X', apellidos: 'Y', password: PASS, roles: [await rolId('ADMIN')] }),
      c.post('/api/admin/plantas', { codigo: 'HACK', nombre: 'Hack' }),
      c.post('/api/admin/maquinas', { area_id: '00000000-0000-0000-0000-000000000000', codigo: 'X', nombre: 'X' }),
      c.put(`/api/admin/roles/${await rolId('OPERADOR')}`, { codigo: 'OPERADOR', nombre: 'Operador', permisos: ['admin.usuarios.gestionar'] }),
      c.get('/api/auditoria'),
    ]);
    for (const r of intentos) expect(r.statusCode).toBe(403);
    expect(await app.db.selectFrom('usuario').select('id').where('username', '=', 'intruso').executeTakeFirst()).toBeUndefined();
  });

  it('un técnico y un supervisor de turno tampoco administran', async () => {
    for (const rol of ['TECNICO_ELECTRICO', 'SUPERVISOR_TURNO', 'AUDITOR']) {
      const { c } = await clienteCon(app, [rol]);
      expect((await c.post('/api/admin/plantas', { codigo: 'NOPE', nombre: 'No' })).statusCode).toBe(403);
    }
  });

  it('el auditor puede leer la auditoría pero no escribir', async () => {
    const { c } = await clienteCon(app, ['AUDITOR']);
    expect((await c.get('/api/auditoria')).statusCode).toBe(200);
    expect((await c.get('/api/admin/usuarios')).statusCode).toBe(200);
    expect((await c.patch('/api/admin/usuarios/00000000-0000-0000-0000-000000000000/activo', { activo: false })).statusCode).toBe(403);
  });

  it('el administrador no recibe por defecto la aprobación de permisos de trabajo ni LOTO', async () => {
    const { c } = await clienteCon(app, ['ADMIN']);
    const permisos: string[] = (await c.get('/api/auth/me')).json().permisos;
    expect(permisos).not.toContain('permiso_trabajo.aprobar');
    expect(permisos).not.toContain('loto.autorizar');
    expect(permisos).toContain('admin.usuarios.gestionar');
  });

  it('una denegación individual prevalece sobre el permiso del perfil', async () => {
    const { c: admin } = await clienteCon(app, ['ADMIN']);
    const { id, c } = await clienteCon(app, ['SUPERVISOR_TURNO']);
    expect((await c.get('/api/maquinas')).statusCode).toBe(200);
    const r = await admin.put(`/api/admin/usuarios/${id}/permisos`, { permisos: [
      { codigo: 'maquinas.ver', concedido: false }, { codigo: 'maquinas.ver_todas', concedido: false }] });
    expect(r.statusCode).toBe(200);
    expect((await c.get('/api/maquinas')).statusCode).toBe(403);
  });

  it('un concedido individual habilita la función sin cambiar el perfil', async () => {
    const { c: admin } = await clienteCon(app, ['ADMIN']);
    const { id, c } = await clienteCon(app, ['OPERADOR']);
    expect((await c.get('/api/auditoria')).statusCode).toBe(403);
    await admin.put(`/api/admin/usuarios/${id}/permisos`, { permisos: [{ codigo: 'auditoria.ver', concedido: true }] });
    expect((await c.get('/api/auditoria')).statusCode).toBe(200);
  });

  it('impide la escalada: no se pueden otorgar permisos que uno no posee', async () => {
    const { c: admin } = await clienteCon(app, ['ADMIN']);
    // Un gestor de usuarios limitado: solo admin.usuarios.gestionar
    const rol = (await admin.post('/api/admin/roles', { codigo: 'GESTOR_USUARIOS', nombre: 'Gestor de usuarios', permisos: ['admin.usuarios.gestionar', 'admin.usuarios.ver'] })).json();
    const gestor = await crearUsuario(app, ['GESTOR_USUARIOS']);
    const { Cliente } = await import('./ayudas');
    const c = new Cliente(app); await c.login(gestor.username);
    const r = await c.post('/api/admin/usuarios', { username: 'escalada1', nombres: 'E', apellidos: 'S', password: PASS, roles: [await rolId('ADMIN')] });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.codigo).toBe('ESCALADA');
    // Sí puede asignar perfiles cuyos permisos ya posee
    const lector = (await admin.post('/api/admin/roles', { codigo: 'LECTOR_USUARIOS', nombre: 'Lector de usuarios', permisos: ['admin.usuarios.ver'] })).json();
    const ok = await c.post('/api/admin/usuarios', { username: 'lector.ok', nombres: 'O', apellidos: 'K', password: PASS, roles: [lector.id] });
    expect(ok.statusCode).toBe(201);
    expect(rol.id).toBeDefined();
  });

  it('el administrador crea técnicos y prevencionistas, pero no se asigna perfiles ni permisos a sí mismo', async () => {
    const { c: admin, id } = await clienteCon(app, ['ADMIN']);
    for (const rol of ['TECNICO_ELECTRICO', 'TECNICO_MECANICO', 'PREVENCIONISTA', 'SUPERVISOR_ELECTRICO']) {
      const r = await admin.post('/api/admin/usuarios', { username: `nuevo.${rol.toLowerCase()}`, nombres: 'N', apellidos: 'U', password: PASS, roles: [await rolId(rol)] });
      expect(r.statusCode).toBe(201);
    }
    const yo = (await admin.get(`/api/admin/usuarios/${id}`)).json();
    const propio = await admin.put(`/api/admin/usuarios/${id}`, { ...yo, roles: [...yo.roles, await rolId('TECNICO_ELECTRICO')] });
    expect(propio.json().error.codigo).toBe('PROPIO_USUARIO');
    expect((await admin.put(`/api/admin/usuarios/${id}/permisos`, { permisos: [{ codigo: 'auditoria.ver', concedido: true }] })).json().error.codigo).toBe('PROPIO_USUARIO');
    // Puede editar sus datos sin tocar sus perfiles.
    expect((await admin.put(`/api/admin/usuarios/${id}`, { ...yo, telefono: '+56 9 1234 5678' })).statusCode).toBe(200);
    // Un permiso de seguridad suelto (fuera de un perfil) sigue sujeto a la regla anti-escalada.
    const tec = await crearUsuario(app, ['OPERADOR']);
    expect((await admin.put(`/api/admin/usuarios/${tec.id}/permisos`, { permisos: [{ codigo: 'loto.ejecutar', concedido: true }] })).json().error.codigo).toBe('ESCALADA');
    // El administrador sigue sin permisos de seguridad propios.
    const mios: string[] = (await admin.get('/api/auth/me')).json().permisos;
    expect(mios).not.toContain('loto.ejecutar');
  });

  it('nunca deja el sistema sin administrador activo', async () => {
    const { c: admin, id } = await clienteCon(app, ['ADMIN']);
    expect((await admin.patch(`/api/admin/usuarios/${id}/activo`, { activo: false })).json().error.codigo).toBe('PROPIO_USUARIO');
    // Quitar el permiso de gestionar usuarios al rol ADMIN dejaría al sistema sin administradores
    const r = await admin.get('/api/admin/roles');
    const adminRol = (r.json() as { codigo: string; id: string; permisos: string[] }[]).find((x) => x.codigo === 'ADMIN')!;
    const sinGestion = adminRol.permisos.filter((p) => p !== 'admin.usuarios.gestionar');
    const res = await admin.put(`/api/admin/roles/${adminRol.id}`, { codigo: 'ADMIN', nombre: 'Administrador general', permisos: sinGestion });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.codigo).toBe('ULTIMO_ADMINISTRADOR');
  });

  it('los perfiles iniciales no se pueden desactivar y el administrador puede crear perfiles nuevos', async () => {
    const { c: admin } = await clienteCon(app, ['ADMIN']);
    expect((await admin.patch(`/api/admin/roles/${await rolId('OPERADOR')}/activo`, { activo: false })).statusCode).toBe(409);
    const nuevo = await admin.post('/api/admin/roles', { codigo: 'JEFE_BODEGA', nombre: 'Jefe de bodega', permisos: ['maquinas.ver'] });
    expect(nuevo.statusCode).toBe(201);
  });

  it('el operador solo ve las máquinas de su área', async () => {
    const { c: admin } = await clienteCon(app, ['ADMIN']);
    const e1 = await crearEstructura(admin, 'ALC1');
    const e2 = await crearEstructura(admin, 'ALC2');
    const m1 = (await admin.post('/api/admin/maquinas', { area_id: e1.area.id, codigo: 'M-A', nombre: 'Máquina A' })).json();
    const m2 = (await admin.post('/api/admin/maquinas', { area_id: e2.area.id, codigo: 'M-B', nombre: 'Máquina B' })).json();
    const { c } = await clienteCon(app, ['OPERADOR'], { alcances: [{ planta_id: e1.planta.id, nave_id: e1.nave.id, area_id: e1.area.id }] });
    const ids = ((await c.get('/api/maquinas')).json() as { id: string }[]).map((m) => m.id);
    expect(ids).toContain(m1.id);
    expect(ids).not.toContain(m2.id);
    expect((await c.get(`/api/maquinas/${m2.id}`)).statusCode).toBe(404);
    expect((await c.get(`/api/maquinas/${m1.id}`)).statusCode).toBe(200);
  });
});
