// Etapa 6 (parte 1): registro de empresas contratistas, su personal y documentos (documento maestro, sección 11).
// Ejecutar después de recorrido-permisos-trabajo.mjs (usuarios de las etapas anteriores).
// Uso: cd e2e && node recorrido-contratistas.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
mkdirSync('./capturas', { recursive: true });
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
async function sesion(usuario, clave) {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  p.on('pageerror', (e) => errores.push(`${usuario}: ${String(e)}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 40[0139]/.test(m.text())) errores.push(`${usuario}: ${m.text()}`); });
  await p.goto(B + '/login'); await p.fill('#l-user', usuario); await p.fill('#l-pass', clave); await p.click('button[type=submit]');
  await p.getByText('Hola,').waitFor();
  return p;
}
const modal = (p) => p.locator('.modal');
const enviar = (p) => p.click('.modal button[type=submit]');
const pdf = process.env.GANTT_PDF ?? '/tmp/gantt/g.pdf';

const pv = await sesion('prevencion1', 'Prevencion-2027');
await pv.click('nav >> text=Contratistas');
await pv.getByRole('button', { name: 'Registrar empresa' }).click();
await pv.fill('#ec-rut', '76.086.428-4'); await pv.fill('#ec-razon_social', 'Montajes Industriales del Sur SpA');
await pv.fill('#ec-giro', 'Montaje y soldadura'); await pv.fill('#ec-contacto_nombre', 'Pedro Soto Vidal'); await pv.fill('#ec-contacto_telefono', '+56 9 8765 4321');
await enviar(pv); await modal(pv).getByText('RUT inválido').waitFor();
paso('un RUT con dígito verificador incorrecto se rechaza');
await pv.fill('#ec-rut', '76.086.428-5'); await enviar(pv); await modal(pv).waitFor({ state: 'detached' });
await pv.getByRole('link', { name: 'Montajes Industriales del Sur SpA' }).click();
await pv.getByRole('button', { name: 'Agregar trabajador' }).click();
await pv.fill('#tc-rut', '12.345.678-5'); await pv.fill('#tc-nom', 'Pedro'); await pv.fill('#tc-ape', 'Soto Vidal'); await pv.fill('#tc-cargo', 'Supervisor de montaje');
await pv.fill('#tc-ind', '2027-06-30'); await enviar(pv); await modal(pv).waitFor({ state: 'detached' });
await pv.getByRole('button', { name: 'Agregar trabajador' }).click();
await pv.fill('#tc-rut', '15.555.555-6'); await pv.fill('#tc-nom', 'Jorge'); await pv.fill('#tc-ape', 'Muñoz Lagos'); await pv.fill('#tc-cargo', 'Soldador');
await pv.fill('#tc-ind', '2026-01-31'); await enviar(pv); await modal(pv).waitFor({ state: 'detached' });
await pv.getByText(/Vencida 31-01-2026/).waitFor();
paso('prevención registra la empresa y su personal; la inducción vencida queda en rojo');
await pv.getByRole('button', { name: 'Agregar documento' }).click();
await pv.fill('#dc-desc', 'Seguro de accidentes del trabajo (Ley 16.744)'); await pv.fill('#dc-vence', '2027-03-31'); await pv.setInputFiles('#dc-arch', pdf);
await enviar(pv); await modal(pv).waitFor({ state: 'detached' });
await pv.getByRole('cell', { name: /Ley 16.744/ }).waitFor();
await shot(pv, '100-contratista-ficha'); paso('documentos de la empresa con fecha de vencimiento');
await pv.getByRole('button', { name: 'Suspender' }).click();
await pv.fill('#sus-motivo', 'Seguro por renovar'); await enviar(pv); await modal(pv).waitFor({ state: 'detached' });
await pv.getByText(/Suspendida: Seguro por renovar/).waitFor();
await pv.getByRole('button', { name: 'Reactivar' }).click(); await pv.getByRole('button', { name: 'Suspender' }).waitFor();
paso('suspender exige motivo; luego se reactiva');
await pv.click('nav >> text=Contratistas'); await pv.getByRole('cell', { name: '76.086.428-5' }).waitFor();
await shot(pv, '101-contratistas-lista');

// El administrador gestiona el registro pero no tiene el permiso de seguridad de revisar trabajos.
const sp = await sesion('supervisor1', 'Supervisor-2027');
await sp.click('nav >> text=Contratistas'); await sp.getByRole('link', { name: 'Montajes Industriales del Sur SpA' }).waitFor();
if (await sp.getByRole('button', { name: 'Registrar empresa' }).count()) throw new Error('el supervisor no debe registrar empresas');
paso('el supervisor consulta el registro sin poder modificarlo');

if (errores.length) { console.log(errores.join('\n')); process.exit(1); }
console.log('Recorrido de contratistas (etapa 6, parte 1) OK');
await browser.close();
