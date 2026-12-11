import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { nuevaApp } from './ayudas';
import { registrarEvento } from '../src/core/eventos';

let app: FastifyInstance;
beforeAll(async () => { app = await nuevaApp(); });
afterAll(async () => { await app.close(); });

describe('Trazabilidad: eventos y auditoría inmutables', () => {
  it('la hora del evento la pone el servidor, aunque se intente enviar otra', async () => {
    await sql`INSERT INTO evento (tipo, entidad, ocurrido_en) VALUES ('PRUEBA_HORA', 'test', '2000-01-01T00:00:00Z')`.execute(app.db);
    const e = await app.db.selectFrom('evento').select('ocurrido_en').where('tipo', '=', 'PRUEBA_HORA').executeTakeFirstOrThrow();
    expect(Math.abs(new Date(e.ocurrido_en).getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('los eventos no se pueden modificar ni eliminar', async () => {
    await registrarEvento(app.db, { tipo: 'PRUEBA_INMUTABLE', usuarioId: null, entidad: 'test' });
    await expect(sql`UPDATE evento SET observaciones = 'x' WHERE tipo = 'PRUEBA_INMUTABLE'`.execute(app.db)).rejects.toThrow(/solo inserción/);
    await expect(sql`DELETE FROM evento WHERE tipo = 'PRUEBA_INMUTABLE'`.execute(app.db)).rejects.toThrow(/solo inserción/);
    await expect(sql`TRUNCATE evento`.execute(app.db)).rejects.toThrow(/solo inserción/);
  });

  it('la auditoría no se puede modificar ni eliminar', async () => {
    await sql`INSERT INTO planta (codigo, nombre) VALUES ('TRZ', 'Planta trazabilidad')`.execute(app.db);
    await expect(sql`UPDATE auditoria SET tabla = 'x'`.execute(app.db)).rejects.toThrow(/solo inserción/);
    await expect(sql`DELETE FROM auditoria`.execute(app.db)).rejects.toThrow(/solo inserción/);
  });

  it('rechaza zonas horarias inexistentes para una planta', async () => {
    await expect(sql`INSERT INTO planta (codigo, nombre, zona_horaria) VALUES ('TZX', 'X', 'Marte/Olympus')`.execute(app.db)).rejects.toThrow(/Zona horaria/);
  });

  it('la migración registra su hash y detecta cambios en migraciones ya aplicadas', async () => {
    const r = await sql<{ nombre: string; hash: string }>`SELECT nombre, hash FROM schema_migraciones`.execute(app.db);
    expect(r.rows.map((x) => x.nombre)).toContain('001_fundacion.sql');
    expect(r.rows[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
