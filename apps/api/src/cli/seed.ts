import { crearDb } from '../core/db';
import { aplicarRotacionTurnos, crearTecnicosDeTurno, aplicarEstructuraPlanta, crearAdministradorInicial, esquemaListo, semillaBase, semillaPlanta } from '../core/semilla';
import { generarPasswordTemporal } from '../core/password';

/**
 * Carga datos base. Uso:
 *   npm run db:seed                 → permisos, perfiles, especialidades, admin inicial
 *   npm run db:seed -- --planta     → además, planta con turnos, departamentos y la estructura real de naves y máquinas
 *   npm run db:seed -- --estructura → en una base existente: completa naves, máquinas, turnos rotativos A-D y técnicos de turno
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
  // El administrador se crea antes que la planta: la planta crea a los técnicos de turno y el admin solo se crea en una base sin usuarios.
  const password = process.env.SIGI_ADMIN_PASSWORD || generarPasswordTemporal();
  const id = await crearAdministradorInicial(db, password);
  if (id) {
    console.log('\nAdministrador inicial creado.');
    console.log('  Usuario: admin');
    if (!process.env.SIGI_ADMIN_PASSWORD) console.log(`  Contraseña temporal: ${password}   (se pedirá cambiarla al ingresar)`);
  } else {
    console.log('Ya existen usuarios; no se creó administrador inicial.');
  }
  if (process.argv.includes('--planta')) {
    console.log((await semillaPlanta(db)) ? 'Planta inicial creada: Nave 1, Nave 2 y Módulo de conversión con sus máquinas.' : 'Ya existe estructura de planta; no se modificó (use --estructura para completarla).');
  }
  if (process.argv.includes('--estructura')) {
    const cambios = [...await aplicarEstructuraPlanta(db), ...await aplicarRotacionTurnos(db), ...await crearTecnicosDeTurno(db)];
    console.log(cambios.length ? `Estructura de planta actualizada:\n  ${cambios.join('\n  ')}` : 'La estructura de planta ya estaba al día.');
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
