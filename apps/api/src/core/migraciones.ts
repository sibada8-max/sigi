import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** Busca db/migrations subiendo desde este archivo (funciona en desarrollo y compilado). */
export function directorioMigraciones(): string {
  if (process.env.MIGRACIONES_DIR) return resolve(process.env.MIGRACIONES_DIR);
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const c = join(dir, 'db', 'migrations');
    if (existsSync(c)) return c;
    dir = dirname(dir);
  }
  throw new Error('No se encontró el directorio db/migrations (defina MIGRACIONES_DIR)');
}

/**
 * Aplica en orden las migraciones SQL pendientes, cada una en su propia transacción.
 * Guarda el hash de cada archivo: si una migración ya aplicada se modifica, se detiene con error.
 */
export async function migrar(databaseUrl: string, log: (m: string) => void = console.log): Promise<string[]> {
  const cliente = new pg.Client({ connectionString: databaseUrl });
  await cliente.connect();
  const aplicadas: string[] = [];
  try {
    await cliente.query(`CREATE TABLE IF NOT EXISTS schema_migraciones (
      nombre text PRIMARY KEY, hash text NOT NULL, aplicada_en timestamptz NOT NULL DEFAULT now())`);
    await cliente.query('SELECT pg_advisory_lock(727274)');
    const dir = directorioMigraciones();
    const archivos = readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
    const previas = new Map((await cliente.query<{ nombre: string; hash: string }>('SELECT nombre, hash FROM schema_migraciones')).rows
      .map((r) => [r.nombre, r.hash]));
    for (const f of archivos) {
      const sqlTexto = readFileSync(join(dir, f), 'utf8');
      const hash = createHash('sha256').update(sqlTexto).digest('hex');
      const previa = previas.get(f);
      if (previa) {
        if (previa !== hash) throw new Error(`La migración ${f} ya aplicada fue modificada. Cree una migración nueva en su lugar.`);
        continue;
      }
      log(`Aplicando ${f}...`);
      await cliente.query('BEGIN');
      try {
        await cliente.query(sqlTexto);
        await cliente.query('INSERT INTO schema_migraciones (nombre, hash) VALUES ($1, $2)', [f, hash]);
        await cliente.query('COMMIT');
      } catch (e) {
        await cliente.query('ROLLBACK');
        throw new Error(`Error en ${f}: ${(e as Error).message}`);
      }
      aplicadas.push(f);
    }
    log(aplicadas.length ? `${aplicadas.length} migración(es) aplicada(s).` : 'Base de datos al día.');
    return aplicadas;
  } finally {
    await cliente.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
    await cliente.end();
  }
}
