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
await pv.getByRole('button', { name: /^Empresas/ }).click();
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
await pv.click('nav >> text=Contratistas'); await pv.getByRole('button', { name: /^Empresas/ }).click(); await pv.getByRole('cell', { name: '76.086.428-5' }).waitFor();
await shot(pv, '101-contratistas-lista');

// El administrador gestiona el registro pero no tiene el permiso de seguridad de revisar trabajos.
const sp = await sesion('supervisor1', 'Supervisor-2027');
await sp.click('nav >> text=Contratistas'); await sp.getByRole('button', { name: /^Empresas/ }).click(); await sp.getByRole('link', { name: 'Montajes Industriales del Sur SpA' }).waitFor();
if (await sp.getByRole('button', { name: 'Registrar empresa' }).count()) throw new Error('el supervisor no debe registrar empresas');
paso('el supervisor consulta el registro sin poder modificarlo');


// ---- Parte 2: el supervisor programa el trabajo y entrega el código; la contratista ingresa por el portal.
await sp.getByRole('button', { name: 'Trabajos', exact: true }).click();
await sp.getByRole('button', { name: 'Programar trabajo de contratista' }).click();
await sp.locator('#tc-emp').selectOption({ label: 'Montajes Industriales del Sur SpA' });
await sp.locator('#tc-resp').selectOption({ label: 'Pedro Soto Vidal' });
await sp.locator('#tc-maq').selectOption({ label: 'Hartmann 1' });
await sp.locator('#tc-tipo').selectOption({ label: 'Trabajo en caliente' });
await sp.fill('#tc-tit', 'Soldadura de soporte de la moldeadora'); await sp.fill('#tc-ubi', 'Nave 1, costado norte de la moldeadora');
await enviar(sp);
const codigo = (await sp.locator('.codigo-acceso').textContent()).trim();
await sp.getByAltText('QR de ingreso al portal de contratistas').waitFor();
await shot(sp, '102-codigo-acceso-qr'); paso(`el supervisor programa el trabajo y recibe el código ${codigo} con su QR (se muestra una sola vez)`);
const enlaceQr = (await modal(sp).locator('p', { hasText: '/externo?codigo=' }).textContent()).trim();
await sp.getByRole('link', { name: 'Ver el trabajo' }).click();
await sp.getByText('Esperando a la contratista').waitFor();

// La contratista abre el enlace del QR, ingresa con el RUT del responsable y ve todo precargado.
const ex = await (await browser.newContext({ viewport: { width: 420, height: 860 }, isMobile: true })).newPage();
ex.on('pageerror', (e) => errores.push(`externo: ${String(e)}`));
ex.on('console', (m) => { if (m.type() === 'error' && !/status of 40[0139]/.test(m.text())) errores.push(`externo: ${m.text()}`); });
await ex.goto(enlaceQr);
await ex.fill('#ex-rut', '15.555.555-6'); await ex.click('button[type=submit]');
await ex.getByText(/RUT o código incorrectos/).waitFor();
paso('con el RUT de otra persona el código no sirve');
await ex.fill('#ex-rut', '12.345.678-5'); await ex.click('button[type=submit]');
await ex.getByRole('heading', { name: 'Soldadura de soporte de la moldeadora' }).waitFor();
await ex.getByText('2. Seguridad: lea con su personal antes de entrar').waitFor();
if (!(await ex.getByLabel(/Jorge Muñoz Lagos/).isDisabled())) throw new Error('un trabajador con inducción vencida no debe poder seleccionarse');
paso('la contratista ingresa con RUT + código: el trabajo viene precargado, con la matriz y el procedimiento; el personal con inducción vencida queda bloqueado');
if (!(await ex.getByRole('button', { name: 'Enviar a prevención' }).isDisabled())) throw new Error('sin la declaración no se envía');
for (const c of await ex.locator('fieldset', { hasText: 'Requisitos del permiso' }).getByRole('checkbox').all()) await c.check();
await ex.fill('#ex-obs', 'Llevamos extintor PQS y biombo');
await ex.getByLabel(/Declaro que leí la matriz de riesgo/).check();
await shot(ex, '103-portal-contratista');
await ex.getByRole('button', { name: 'Enviar a prevención' }).click();
await ex.getByText(/En revisión de prevención/).waitFor();
await shot(ex, '104-portal-en-revision'); paso('declara que su personal conoce la matriz y el procedimiento y envía; queda en revisión de prevención');

// Prevención recibe el aviso, pide corregir; la contratista reenvía; prevención autoriza.
await pv.goto(B + '/app/contratistas'); await pv.locator('tr', { hasText: 'Soldadura de soporte' }).getByRole('link').first().click();
await pv.getByText('En revisión de prevención').waitFor();
await pv.locator('dd a.mono', { hasText: /^PTR-/ }).click();
await pv.getByRole('button', { name: 'Pedir corrección' }).click();
await pv.fill('#pm-mot', 'Indique quién será el vigía de fuego'); await enviar(pv);
await pv.getByText('Corrección pedida al solicitante.').waitFor();
await ex.reload(); await ex.getByText(/Prevención pide corregir: Indique quién será el vigía de fuego/).waitFor();
for (const c of await ex.locator('fieldset', { hasText: 'Requisitos del permiso' }).getByRole('checkbox').all()) await c.check();
await ex.fill('#ex-obs', 'Vigía de fuego: Pedro Soto. Extintor PQS y biombo.');
await ex.getByLabel(/Declaro que leí la matriz de riesgo/).check();
await ex.getByRole('button', { name: 'Reenviar corregido a prevención' }).click();
await ex.getByText(/En revisión de prevención/).waitFor();
paso('prevención pide corregir; la contratista lo ve en el portal y reenvía');
await pv.reload(); await pv.getByRole('button', { name: 'Autorizar permiso' }).click();
await modal(pv).getByLabel(/Revisé la documentación/).check(); await pv.fill('#cred', 'Prevencion-2027'); await enviar(pv);
await pv.getByText(/Permiso autorizado/).waitFor({ timeout: 8000 }).catch(async () => { throw new Error(`autorizar: ${await modal(pv).innerText()}`); });
await ex.reload(); await ex.getByText(/Autorizado por prevención/).waitFor();
await shot(ex, '105-portal-autorizado'); paso('prevención autoriza con su firma y la contratista lo ve en el portal');
await sp.reload(); await sp.getByText('Autorizado').first().waitFor();
await shot(sp, '106-trabajo-contratista-planta');

if (errores.length) { console.log(errores.join('\n')); process.exit(1); }
console.log('Recorrido de contratistas (etapa 6, partes 1 y 2) OK');
await browser.close();
