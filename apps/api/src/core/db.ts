import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import type { DB } from './tipos-db';

// Fechas tipo DATE se devuelven como texto AAAA-MM-DD (sin desplazamiento de zona horaria).
pg.types.setTypeParser(1082, (v) => v);
// BIGINT (ids de eventos y auditoría) como texto para no perder precisión.
pg.types.setTypeParser(20, (v) => v);

export type Db = Kysely<DB>;
export type Trx = Transaction<DB>;

export function crearDb(databaseUrl: string): Db {
  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 10 }) }),
  });
}

/**
 * Ejecuta una transacción identificando al usuario responsable.
 * Los disparadores de auditoría leen `sigi.usuario_id` para registrar quién hizo cada cambio.
 */
export async function enTransaccion<T>(db: Db, usuarioId: string | null, fn: (trx: Trx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => {
    if (usuarioId) await sql`SELECT set_config('sigi.usuario_id', ${usuarioId}, true)`.execute(trx);
    return fn(trx);
  });
}
