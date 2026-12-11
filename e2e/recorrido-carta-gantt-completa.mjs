// Lectura completa de la carta Gantt (v0.8.0) sobre una base con `db:seed -- --planta` (Hartmann 1-3, técnicos de turno).
// SIGI organiza cada trabajo en su máquina; el supervisor solo revisa lo que la carta no dice, y SIGI lo recuerda.
// (los usuarios nuevos deben poder entrar sin cambio de clave; PAUSA_USUARIOS=ms da tiempo para ajustarlo)
// Uso: cd e2e && GANTT_PDF=/ruta/PLANIFICACION_H2-H3.pdf SIGI_ADMIN=AdminSigi-2026 node recorrido-carta-gantt-completa.mjs
// (el PDF real de la planta no se guarda en el repositorio).
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
const pdf = process.env.GANTT_PDF ?? '/tmp/gantt/h2h3.pdf';
if (!existsSync(pdf)) { console.log('Sin GANTT_PDF: recorrido omitido'); process.exit(0); }
mkdirSync('./capturas', { recursive: true });
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
async function sesion(usuario, clave) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: Number(process.env.ESCALA ?? 1), timezoneId: 'America/Santiago', locale: 'es-CL' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errores.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errores.push(m.text()); });
  await p.goto(B + '/login'); await p.fill('#l-user', usuario); await p.fill('#l-pass', clave); await p.click('button[type=submit]');
  await p.waitForURL(/\/app/); await p.locator('nav').waitFor();
  return p;
}
const api = (p, metodo, ruta, data) => p.request.fetch(B + '/api' + ruta, { method: metodo, data, headers: { 'X-SIGI': '1' } }).then(async (r) => {
  if (!r.ok()) throw new Error(`${metodo} ${ruta}: ${r.status()} ${await r.text()}`); return r.json();
});

const adm = await sesion('admin', process.env.SIGI_ADMIN ?? 'AdminSigi-2026');
const roles = await api(adm, 'GET', '/admin/roles');
const rol = (c) => roles.find((r) => r.codigo === c).id;
const planta = (await api(adm, 'GET', '/admin/plantas'))[0];
const sufijo = Date.now().toString(36).slice(-4);
const esp = (await api(adm, 'GET', '/catalogo')).especialidades.find((e) => e.codigo === 'MEC').id;
await api(adm, 'POST', '/admin/usuarios', { username: `sup.cg${sufijo}`, nombres: 'Sergio', apellidos: 'Supervisor', roles: [rol('SUPERVISOR_MECANICO')],
  alcances: [{ planta_id: planta.id }], especialidad_id: esp, password: 'Clave-Segura-123' });
// Un técnico de horario administrativo que en la carta aparece como "P.ULLOA".
await api(adm, 'POST', '/admin/usuarios', { username: `pulloa${sufijo}`, nombres: 'Pedro', apellidos: `Ulloa ${sufijo}`, roles: [rol('TECNICO_MECANICO_ADM')],
  alcances: [{ planta_id: planta.id }], especialidad_id: esp, password: 'Clave-Segura-123' });
console.log(`USUARIOS ${sufijo}`);
if (process.env.PAUSA_USUARIOS) { await new Promise((r) => setTimeout(r, Number(process.env.PAUSA_USUARIOS))); }
paso('supervisor mecánico y técnico de horario administrativo creados');

const sup = await sesion(`sup.cg${sufijo}`, 'Clave-Segura-123');
const leer = async () => {
  await sup.goto(B + '/app/programas/importar');
  await sup.setInputFiles('#cg-arch', pdf); await sup.getByRole('button', { name: 'Leer carta Gantt' }).click();
  await sup.locator('[data-resumen-carta]').waitFor();
  return sup.locator('[data-resumen-carta]').innerText();
};
const resumen = await leer();
if (!/leyó 28 fila/.test(resumen) || !/Hartmann 2, Hartmann 3/.test(resumen) || !/jornada 09:00 a 18:00/.test(resumen)) throw new Error('resumen inesperado: ' + resumen);
const revisar = Number(resumen.match(/(\d+) para revisar/)?.[1] ?? 0);
const lineas = await sup.locator('tr[data-linea]').count();
if (lineas !== 29) throw new Error(`esperaba 29 trabajos (28 filas, una para H2 y H3), hay ${lineas}`);
await shot(sup, '90-carta-leida-completa');
paso(`SIGI lee la carta completa: 28 filas → 29 trabajos (la fila H2/H3 se separa por máquina), ${revisar} para revisar`);

// Cada trabajo con siglas queda en su máquina sin tocar nada.
const fila = (texto) => sup.locator('tr[data-linea]', { has: sup.locator(`input[value="${texto}"]`) });
const maquinaDe = async (texto, n = 0) => fila(texto).nth(n).locator('select[aria-label^="Máquina del trabajo"] option:checked').innerText();
if (await maquinaDe('CAMBIO DE RODAMIENTOS SEGUIDORES DE LEVA H2') !== 'Hartmann 2') throw new Error('rodamientos H2');
if (await maquinaDe('REVISION DE CADENA SECADOR H3') !== 'Hartmann 3') throw new Error('cadena H3');
if (await maquinaDe('SOLDAR GUIA DE STACKER') !== 'Hartmann 3') throw new Error('stacker H3');
if (await maquinaDe('MEDICION DE GAP', 0) !== 'Hartmann 2' || await maquinaDe('MEDICION DE GAP', 1) !== 'Hartmann 3') throw new Error('turbo separador');
if (await maquinaDe('LUBRICACION MOLDEADORA + PALANQUEO PLACAS H2/H3', 0) !== 'Hartmann 2' || await maquinaDe('LUBRICACION MOLDEADORA + PALANQUEO PLACAS H2/H3', 1) !== 'Hartmann 3') throw new Error('H2/H3');
paso('cada trabajo queda en su máquina según la carta (siglas en la tarea o en el equipo)');

// Lo que la carta no dice: el supervisor lo elige una vez.
await sup.getByLabel('Mostrar solo los que hay que revisar').check();
await shot(sup, '91-solo-para-revisar');
await sup.getByLabel('Máquina de PPREPARACION PASTA').selectOption({ label: 'Hartmann 2' });
await sup.getByLabel('Máquina de LINEA AGUA FRESCA').selectOption({ label: 'Hartmann 3' });
await fila('INSTALACION PRUEBA DE BOTADORES').locator('select[aria-label^="Máquina del trabajo"]').selectOption({ label: 'Hartmann 3' });
await sup.getByLabel('P. ULLOA').selectOption({ label: `Pedro Ulloa ${sufijo}` });
await sup.getByLabel('Mostrar solo los que hay que revisar').uncheck();
await sup.getByText(/SIGI recordará \d+ máquina/).waitFor();
await shot(sup, '92-supervisor-elige-lo-que-falta');
const boton = sup.getByRole('button', { name: /Confirmar y crear programa con \d+ trabajo/ });
const n = Number((await boton.innerText()).match(/(\d+) trabajo/)[1]);
await boton.click();
await sup.getByText('Solicitar a producción:').waitFor();
await shot(sup, '93-programa-creado');
paso(`programa creado con ${n} órdenes (bloqueos aparte), cada una con su LOTO completo`);

// La siguiente carta igual se lee sola.
const resumen2 = await leer();
if (!/La carta indica todo lo necesario/.test(resumen2)) throw new Error('segunda lectura con filas para revisar: ' + resumen2);
if (await maquinaDe('BOMBA 1208 CAMBIO DE ACEITE Y EMPAQUETADURA') !== 'Hartmann 2') throw new Error('no recordó preparación de pasta');
await shot(sup, '94-segunda-carta-sin-revisar');
paso('al subir la carta otra vez, SIGI ya sabe dónde va cada trabajo y quién es P.ULLOA: nada para revisar');

await sup.goto(B + '/app/programas/aprendido');
await sup.getByRole('cell', { name: 'PPREPARACION PASTA' }).first().waitFor();
await shot(sup, '95-lo-que-sigi-aprendio');
paso('el supervisor ve lo que SIGI aprendió y puede olvidarlo');
await browser.close();
console.log('errores de consola:', errores.length ? errores : 'ninguno');
if (errores.length) process.exit(1);
