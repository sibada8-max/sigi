import pg from 'pg';
import { migrar } from '../src/core/migraciones';
import { crearDb } from '../src/core/db';
import { semillaBase } from '../src/core/semilla';

/** Recrea el esquema de la base de pruebas, aplica migraciones y carga los datos base. */
export default async function () {
  const url = process.env.TEST_DATABASE_URL ?? 'postgres://sigi:sigi_dev@localhost:5432/sigi_test';
  if (!/test/.test(url)) throw new Error('Por seguridad, la base de pruebas debe contener "test" en su nombre');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrar(url, () => {});
  const db = crearDb(url);
  await semillaBase(db);
  await db.destroy();
}
