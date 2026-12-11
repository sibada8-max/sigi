import { crearDb } from '../core/db';
import { crearAdministradorInicial, esquemaListo, semillaBase, semillaPlanta } from '../core/semilla';
import { generarPasswordTemporal } from '../core/password';

/**
 * Carga datos base. Uso:
 *   npm run db:seed                 → permisos, perfiles, especialidades, admin inicial
 *   npm run db:seed -- --planta     → además, planta de ejemplo con Hartmann 2/3 y TPM 1/2
 * La contraseña del admin se toma de SIGI_ADMIN_PASSWORD o se genera y se muestra una sola vez.
 */
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Falta DATABASE_URL');
  process.exit(1);
}
const db = crearDb(url);
try {
  if (!(await esquemaListo(db))) throw new Error('El esquema no existe. Ejecute primero: npm run db:migrate');
  await semillaBase(db);
  console.log('Permisos, perfiles y especialidades cargados.');
  if (process.argv.includes('--planta')) {
    console.log((await semillaPlanta(db)) ? 'Planta inicial creada (Hartmann 2, Hartmann 3, TPM 1, TPM 2).' : 'Ya existe estructura de planta; no se modificó.');
  }
  const password = process.env.SIGI_ADMIN_PASSWORD || generarPasswordTemporal();
  const id = await crearAdministradorInicial(db, password);
  if (id) {
    console.log('\nAdministrador inicial creado.');
    console.log('  Usuario: admin');
    if (!process.env.SIGI_ADMIN_PASSWORD) console.log(`  Contraseña temporal: ${password}   (se pedirá cambiarla al ingresar)`);
  } else {
    console.log('Ya existen usuarios; no se creó administrador inicial.');
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
