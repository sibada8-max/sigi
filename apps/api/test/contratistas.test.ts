import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { rutValido, normalizarRut } from '@sigi/shared';
import { Cliente, clienteCon, nuevaApp } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => {
  app = await nuevaApp();
  admin = (await clienteCon(app, ['ADMIN'])).c;
});
afterAll(async () => { await app.close(); });

/** RUT válido aleatorio (cuerpo de 8 dígitos y su dígito verificador). */
function rut(): string {
  const cuerpo = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
  let s = 0; let m = 2;
  for (let i = cuerpo.length - 1; i >= 0; i -= 1) { s += Number(cuerpo[i]) * m; m = m === 7 ? 2 : m + 1; }
  const x = 11 - (s % 11);
  return `${cuerpo}-${x === 11 ? '0' : x === 10 ? 'K' : x}`;
}

describe('Registro de empresas contratistas y su personal (etapa 6)', () => {
  it('valida RUT, registra empresa y trabajadores, impide duplicados y una persona activa en dos empresas; suspende con motivo', async () => {
    expect(rutValido('76.086.428-5')).toBe(true);
    expect(normalizarRut('76.086.428-5')).toBe('76086428-5');
    expect(rutValido('76086428-4')).toBe(false);
    const prev = await clienteCon(app, ['PREVENCIONISTA']);
    const tec = await clienteCon(app, ['TECNICO_ELECTRICO']);
    const re = rut();
    const emp = { rut: re.replace(/^(\d{2})(\d{3})(\d{3})/, '$1.$2.$3'), razon_social: 'Montajes del Sur SpA', contacto_nombre: 'Pedro Soto', contacto_correo: 'pedro@ejemplo.cl' };
    expect((await tec.c.post('/api/contratistas/empresas', emp)).statusCode).toBe(403);
    expect((await prev.c.post('/api/contratistas/empresas', { ...emp, rut: '11111111-2' })).statusCode).toBe(400);
    const r = await prev.c.post('/api/contratistas/empresas', emp);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ rut: re, estado: 'ACTIVA' });
    expect((await admin.post('/api/contratistas/empresas', emp)).statusCode).toBe(409);
    const eid = r.json().id;
    const rt = rut();
    const t = await admin.post(`/api/contratistas/empresas/${eid}/trabajadores`, { rut: rt, nombres: 'Juan', apellidos: 'Pérez', cargo: 'Soldador', induccion_vigente_hasta: '2020-01-01' });
    expect(t.statusCode).toBe(201);
    expect((await admin.post(`/api/contratistas/empresas/${eid}/trabajadores`, { rut: rt, nombres: 'Juan', apellidos: 'Pérez' })).statusCode).toBe(409);
    // Activa al personal el supervisor de especialidad, no prevención (Luis Sibada, 0.15.0); el supervisor no gestiona empresas.
    const rp = rut(); const dp = { rut: rp, nombres: 'Rosa', apellidos: 'Díaz', induccion_vigente_hasta: '2030-12-31' };
    const base = `/api/contratistas/empresas/${eid}/trabajadores`;
    const nueva = await prev.c.post(base, { ...dp, activo: true });
    expect(nueva.statusCode).toBe(201);
    expect(nueva.json().activo).toBe(false);
    const ruta = `${base}/${nueva.json().id}`;
    expect((await prev.c.put(ruta, { ...dp, activo: true })).statusCode).toBe(403);
    expect((await prev.c.put(ruta, { ...dp, cargo: 'Eléctrica', activo: false })).statusCode).toBe(200);
    for (const rol of ['TECNICO_ELECTRICO', 'SUPERVISOR_TURNO']) expect((await (await clienteCon(app, [rol])).c.put(ruta, { ...dp, activo: true })).statusCode).toBe(403);
    for (const rol of ['SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO', 'SUPERVISOR_MATRICERIA']) {
      const sup = (await clienteCon(app, [rol])).c;
      expect((await sup.put(ruta, { ...dp, activo: true })).json().activo).toBe(true);
      expect((await sup.post(`/api/contratistas/empresas/${eid}/estado`, { estado: 'SUSPENDIDA', motivo: 'Prueba' })).statusCode).toBe(403);
      expect((await prev.c.put(ruta, { ...dp, activo: false })).json().activo).toBe(false);
    }
    // La misma persona no puede estar activa en otra empresa.
    const otra = (await admin.post('/api/contratistas/empresas', { rut: rut(), razon_social: 'Otra Ltda', contacto_nombre: 'Ana' })).json();
    expect((await admin.post(`/api/contratistas/empresas/${otra.id}/trabajadores`, { rut: rt, nombres: 'Juan', apellidos: 'Pérez' })).json().error.codigo).toBe('OTRA_EMPRESA');
    const det = (await prev.c.get(`/api/contratistas/empresas/${eid}`)).json();
    expect(det.trabajadores.find((w: { rut: string }) => w.rut === rt)).toMatchObject({ rut: rt, induccion_vencida: true });
    expect((await admin.post(`/api/contratistas/empresas/${eid}/estado`, { estado: 'SUSPENDIDA' })).statusCode).toBe(400);
    expect((await admin.post(`/api/contratistas/empresas/${eid}/estado`, { estado: 'SUSPENDIDA', motivo: 'Seguro vencido' })).json().estado).toBe('SUSPENDIDA');
    await expect(sql`INSERT INTO empresa_contratista (rut, razon_social, contacto_nombre) VALUES ('12345678-0', 'X', 'Y')`.execute(app.db)).rejects.toThrow();
    // El administrador ya no autoriza trabajos de contratistas (función de seguridad).
    const adm = await app.db.selectFrom('rol_permiso as rp').innerJoin('rol as r', 'r.id', 'rp.rol_id').select('rp.permiso_codigo')
      .where('r.codigo', '=', 'ADMIN').where('rp.permiso_codigo', '=', 'contratistas.revisar').execute();
    expect(adm).toHaveLength(0);
  });
});
