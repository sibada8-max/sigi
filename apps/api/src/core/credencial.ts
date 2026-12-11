import { sql } from 'kysely';
import type { Config } from './config';
import type { Db } from './db';
import { enTransaccion } from './db';
import { ErrorSigi } from './errores';
import { registrarEvento } from './eventos';
import { verificarPassword } from './password';

/**
 * Identificación del técnico en la máquina (6.4 y 6.5): vuelve a verificar su contraseña o su PIN individual
 * aunque ya tenga sesión, para que la llegada y el cierre queden firmados por quien está presente.
 * Los intentos fallidos cuentan para el mismo bloqueo temporal del inicio de sesión.
 */
export async function verificarCredencial(db: Db, config: Config, usuarioId: string, c: { password?: string; pin?: string }, ip?: string) {
  const u = await db.selectFrom('usuario').select(['id', 'password_hash', 'pin_hash', 'intentos_fallidos', 'bloqueado_hasta'])
    .where('id', '=', usuarioId).executeTakeFirstOrThrow();
  if (u.bloqueado_hasta && new Date(u.bloqueado_hasta).getTime() > Date.now()) {
    throw new ErrorSigi(423, 'USUARIO_BLOQUEADO', 'Usuario bloqueado temporalmente por intentos fallidos');
  }
  if (c.pin && !u.pin_hash) throw new ErrorSigi(400, 'SIN_PIN', 'No tiene un PIN definido. Defínalo en Mi cuenta o use su contraseña.');
  const ok = c.pin ? await verificarPassword(u.pin_hash!, c.pin) : await verificarPassword(u.password_hash, c.password ?? '');
  if (ok) {
    if (u.intentos_fallidos > 0) {
      await enTransaccion(db, usuarioId, (trx) => trx.updateTable('usuario').set({ intentos_fallidos: 0 }).where('id', '=', usuarioId).execute());
    }
    return;
  }
  const intentos = u.intentos_fallidos + 1;
  const bloquear = intentos >= config.loginMaxIntentos;
  await enTransaccion(db, usuarioId, async (trx) => {
    await trx.updateTable('usuario').set(bloquear
      ? { intentos_fallidos: 0, bloqueado_hasta: sql`now() + make_interval(mins => ${config.loginBloqueoMin})` as never }
      : { intentos_fallidos: intentos }).where('id', '=', usuarioId).execute();
    await registrarEvento(trx, { tipo: 'IDENTIFICACION_FALLIDA', usuarioId, entidad: 'usuario', entidadId: usuarioId, datos: { metodo: c.pin ? 'pin' : 'password', intento: intentos }, ip });
    if (bloquear) await registrarEvento(trx, { tipo: 'USUARIO_BLOQUEADO', usuarioId, entidad: 'usuario', entidadId: usuarioId, datos: { minutos: config.loginBloqueoMin }, ip });
  });
  throw new ErrorSigi(401, 'CREDENCIAL_INVALIDA', c.pin ? 'PIN incorrecto' : 'Contraseña incorrecta', { campos: { credencial: c.pin ? 'PIN incorrecto' : 'Contraseña incorrecta' } });
}
