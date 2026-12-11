import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Cliente, clienteCon, crearEstructura, nuevaApp, PASS } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
let adminId: string;
beforeAll(async () => {
  app = await nuevaApp();
  const a = await clienteCon(app, ['ADMIN']);
  admin = a.c; adminId = a.id;
});
afterAll(async () => { await app.close(); });

describe('Administración de estructura y máquinas', () => {
  it('crea planta → nave → área → máquina y la máquina queda con identidad única', async () => {
    const { area } = await crearEstructura(admin, 'MAE1');
    const r = await admin.post('/api/admin/maquinas', { area_id: area.id, codigo: 'hartmann-3', nombre: 'Hartmann 3', fabricante: 'Hartmann', numero_serie: 'SN-001' });
    expect(r.statusCode).toBe(201);
    expect(r.json().codigo).toBe('HARTMANN-3');
    const dup = await admin.post('/api/admin/maquinas', { area_id: area.id, codigo: 'HARTMANN-3', nombre: 'Otra' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.mensaje).toMatch(/máquina con ese código/);
  });

  it('el código de máquina es único en toda la planta, aunque esté en otra área', async () => {
    const { nave, area } = await crearEstructura(admin, 'MAE2');
    const area2 = (await admin.post('/api/admin/areas', { nave_id: nave.id, codigo: 'A2', nombre: 'Área 2' })).json();
    await admin.post('/api/admin/maquinas', { area_id: area.id, codigo: 'TPM-1', nombre: 'TPM 1' });
    expect((await admin.post('/api/admin/maquinas', { area_id: area2.id, codigo: 'TPM-1', nombre: 'TPM 1 bis' })).statusCode).toBe(409);
  });

  it('valida datos y responde con mensajes por campo', async () => {
    const r = await admin.post('/api/admin/plantas', { codigo: 'con espacios', nombre: '' });
    expect(r.statusCode).toBe(400);
    expect(Object.keys(r.json().error.campos)).toEqual(expect.arrayContaining(['codigo', 'nombre']));
    const t = await admin.post('/api/admin/turnos', { planta_id: '00000000-0000-0000-0000-000000000000', codigo: 'X', nombre: 'X', hora_inicio: '07:00', hora_fin: '07:00' });
    expect(t.statusCode).toBe(400);
  });

  it('registra turnos que cruzan medianoche', async () => {
    const { planta } = await crearEstructura(admin, 'TUR1');
    const r = await admin.post('/api/admin/turnos', { planta_id: planta.id, codigo: 'C', nombre: 'Noche', hora_inicio: '23:00', hora_fin: '07:00' });
    expect(r.statusCode).toBe(201);
    expect(r.json().cruza_medianoche).toBe(true);
  });

  it('no permite borrar: solo desactivar, y exige desactivar primero los dependientes', async () => {
    const { planta, nave, area } = await crearEstructura(admin, 'DES1');
    const m = (await admin.post('/api/admin/maquinas', { area_id: area.id, codigo: 'M1', nombre: 'M1' })).json();
    expect((await admin.delete(`/api/admin/maquinas/${m.id}`)).statusCode).toBe(404); // no existe ruta de borrado
    const r = await admin.patch(`/api/admin/areas/${area.id}/activo`, { activo: false });
    expect(r.statusCode).toBe(409);
    expect((await admin.patch(`/api/admin/maquinas/${m.id}/activo`, { activo: false, motivo: 'Fuera de servicio' })).statusCode).toBe(200);
    expect((await admin.patch(`/api/admin/areas/${area.id}/activo`, { activo: false })).statusCode).toBe(200);
    expect((await admin.patch(`/api/admin/naves/${nave.id}/activo`, { activo: false })).statusCode).toBe(200);
    expect((await admin.post('/api/admin/areas', { nave_id: nave.id, codigo: 'NV', nombre: 'Nueva' })).statusCode).toBe(400);
    expect(planta.id).toBeDefined();
    // También a nivel de base de datos
    await expect(app.db.deleteFrom('maquina').where('id', '=', m.id).execute()).rejects.toThrow(/No se permite eliminar/);
  });

  it('cada cambio queda auditado con antes, después y el usuario responsable', async () => {
    const { area } = await crearEstructura(admin, 'AUD1');
    const m = (await admin.post('/api/admin/maquinas', { area_id: area.id, codigo: 'AUD-M', nombre: 'Original' })).json();
    await admin.put(`/api/admin/maquinas/${m.id}`, { area_id: area.id, codigo: 'AUD-M', nombre: 'Renombrada', modelo: 'X200' });
    const aud = await app.db.selectFrom('auditoria').selectAll().where('tabla', '=', 'maquina').where('registro_id', '=', m.id).orderBy('id').execute();
    expect(aud.map((a) => a.operacion)).toEqual(['INSERT', 'UPDATE']);
    expect(aud[1]!.usuario_id).toBe(adminId);
    expect(aud[1]!.cambios).toEqual(['modelo', 'nombre']);
    expect((aud[1]!.antes as { nombre: string }).nombre).toBe('Original');
    expect((aud[1]!.despues as { nombre: string }).nombre).toBe('Renombrada');
  });

  it('la ficha de la máquina muestra su bitácora de eventos y cambios', async () => {
    const { area } = await crearEstructura(admin, 'FIC1');
    const m = (await admin.post('/api/admin/maquinas', { area_id: area.id, codigo: 'FIC-M', nombre: 'Ficha' })).json();
    await admin.patch(`/api/admin/maquinas/${m.id}/activo`, { activo: false, motivo: 'Traslado' });
    const f = (await admin.get(`/api/maquinas/${m.id}`)).json();
    expect(f.maquina.nombre).toBe('Ficha');
    expect(f.eventos.map((e: { tipo: string }) => e.tipo)).toEqual(['MAQUINA_DESACTIVADA', 'MAQUINA_CREADA']);
    expect(f.eventos[0].observaciones).toBe('Traslado');
    expect(f.cambios.length).toBe(2);
  });

  it('asigna responsabilidades validando la jerarquía de planta', async () => {
    const e1 = await crearEstructura(admin, 'RES1');
    const e2 = await crearEstructura(admin, 'RES2');
    const { id: tecnico } = await clienteCon(app, ['TECNICO_ELECTRICO']);
    const malo = await admin.post('/api/admin/responsabilidades', { usuario_id: tecnico, tipo: 'TECNICO_ELECTRICO', planta_id: e1.planta.id, nave_id: e2.nave.id });
    expect(malo.statusCode).toBe(400);
    const ok = await admin.post('/api/admin/responsabilidades', { usuario_id: tecnico, tipo: 'TECNICO_ELECTRICO', planta_id: e1.planta.id, nave_id: e1.nave.id, area_id: e1.area.id });
    expect(ok.statusCode).toBe(201);
    const m = (await admin.post('/api/admin/maquinas', { area_id: e1.area.id, codigo: 'RES-M', nombre: 'Con responsable' })).json();
    const f = (await admin.get(`/api/maquinas/${m.id}`)).json();
    expect(f.responsables.map((r: { tipo: string }) => r.tipo)).toContain('TECNICO_ELECTRICO');
  });

  it('gestiona usuarios: crear con alcance, restablecer contraseña temporal y forzar cambio', async () => {
    const e = await crearEstructura(admin, 'USR1');
    const roles = (await admin.get('/api/admin/roles')).json() as { id: string; codigo: string }[];
    const operador = roles.find((r) => r.codigo === 'OPERADOR')!.id;
    const creado = await admin.post('/api/admin/usuarios', {
      username: 'Juan.Perez', nombres: 'Juan', apellidos: 'Pérez', identificacion: '11.111.111-1', password: PASS,
      roles: [operador], alcances: [{ planta_id: e.planta.id, nave_id: e.nave.id, area_id: e.area.id }],
    });
    expect(creado.statusCode).toBe(201);
    expect(creado.json().username).toBe('juan.perez');
    const detalle = (await admin.get(`/api/admin/usuarios/${creado.json().id}`)).json();
    expect(detalle.alcances).toHaveLength(1);
    expect(detalle).not.toHaveProperty('password_hash');

    const reset = await admin.post(`/api/admin/usuarios/${creado.json().id}/restablecer-password`);
    const temporal = reset.json().password_temporal as string;
    expect(temporal).toMatch(/^[A-Za-z0-9]{12}$/);
    const c = new Cliente(app);
    const login = await c.login('juan.perez', temporal);
    expect(login.json().debe_cambiar_password).toBe(true);
    // El administrador también puede escribir la contraseña inicial (sigue siendo temporal) y se valida su fortaleza.
    expect((await admin.post(`/api/admin/usuarios/${creado.json().id}/restablecer-password`, { password: 'corta' })).statusCode).toBe(400);
    const manual = await admin.post(`/api/admin/usuarios/${creado.json().id}/restablecer-password`, { password: 'ClaveInicial-2026' });
    expect(manual.statusCode).toBe(200);
    expect(manual.json().password_temporal).toBeNull();
    const login2 = await new Cliente(app).login('juan.perez', 'ClaveInicial-2026');
    expect(login2.json().debe_cambiar_password).toBe(true);

    const dup = await admin.post('/api/admin/usuarios', { username: 'juan.perez', nombres: 'J', apellidos: 'P', password: PASS, roles: [operador] });
    expect(dup.statusCode).toBe(409);
  });

  it('la auditoría nunca guarda hashes de contraseñas', async () => {
    const filas = await app.db.selectFrom('auditoria').select(['antes', 'despues']).where('tabla', '=', 'usuario').execute();
    expect(filas.length).toBeGreaterThan(0);
    for (const f of filas) {
      expect(JSON.stringify(f)).not.toMatch(/password_hash|argon2/);
    }
  });

  it('el catálogo entrega la estructura activa para formularios', async () => {
    const r = (await admin.get('/api/catalogo')).json();
    expect(r.especialidades.map((e: { codigo: string }) => e.codigo)).toEqual(expect.arrayContaining(['ELEC', 'MEC']));
    expect(r.plantas.length).toBeGreaterThan(0);
  });
});
