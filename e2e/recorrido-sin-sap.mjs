// Instalación sin SAP (SAP_ACTIVO sin definir o false): no aparece nada de SAP.
// Uso: cd e2e && SIGI_ADMIN=AdminSigi-2026 node recorrido-sin-sap.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
const DIR = process.env.CAPTURAS ?? './capturas';
mkdirSync(DIR, { recursive: true });
const paso = (t) => console.log('✓', t);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: Number(process.env.ESCALA ?? 1), timezoneId: 'America/Santiago', locale: 'es-CL' });
const p = await ctx.newPage();
const errores = [];
p.on('pageerror', (e) => errores.push(String(e)));
await p.goto(B + '/login'); await p.fill('#l-user', 'admin'); await p.fill('#l-pass', process.env.SIGI_ADMIN ?? 'AdminSigi-2026'); await p.click('button[type=submit]');
await p.getByText('Hola,').waitFor();
const me = await (await p.request.get(B + '/api/auth/me')).json();
if (me.sap !== false) throw new Error('El servidor tiene SAP activo: inicie con SAP_ACTIVO=false');
if (await p.getByRole('link', { name: 'Exportar a SAP' }).count()) throw new Error('El menú muestra "Exportar a SAP" sin SAP');
paso('el menú no tiene "Exportar a SAP"');
await p.goto(B + '/app/sap');
await p.waitForURL(B + '/app');
if ((await p.request.get(B + '/api/sap/exportacion?desde=2026-12-01&hasta=2026-12-18')).status() !== 404) throw new Error('La API de SAP responde sin SAP');
paso('la pantalla y la API de SAP no existen');
await p.goto(B + '/app/admin/maquinas');
await p.getByRole('cell', { name: 'HARTMANN-1' }).waitFor();
if (await p.getByRole('button', { name: 'Vincular con SAP (IH06)' }).count()) throw new Error('Aparece el vínculo con SAP');
await p.getByRole('row', { name: /HARTMANN-1/ }).getByRole('button', { name: 'Editar' }).click();
await p.getByLabel('Descripción').waitFor();
if (await p.getByText(/SAP/).count()) throw new Error('La ficha de máquina muestra campos SAP');
await p.screenshot({ path: `${DIR}/120-sin-sap-ficha-maquina.png`, fullPage: true });
paso('la ficha de máquina no tiene campos SAP');
await browser.close();
if (errores.length) { console.error(errores); process.exit(1); }
console.log('Recorrido sin SAP: OK');
