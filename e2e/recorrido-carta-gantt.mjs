// Importar la carta Gantt (PDF) como programa de mantención, con revisión y confirmación del supervisor (0.4.2).
// Ejecutar después de recorrido-etapa4.mjs (usa supervisor1). Requiere un PDF de carta Gantt: GANTT_PDF=/ruta/carta.pdf
// (el archivo real de la planta no se guarda en el repositorio).
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
const pdf = process.env.GANTT_PDF ?? '/tmp/gantt/g.pdf';
if (!existsSync(pdf)) { console.log('Sin GANTT_PDF: recorrido omitido'); process.exit(0); }
mkdirSync('./capturas', { recursive: true });
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
p.on('pageerror', (e) => errores.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error' && !/status of 40[019]/.test(m.text())) errores.push(m.text()); });
await p.goto(B + '/login'); await p.fill('#l-user', 'supervisor1'); await p.fill('#l-pass', 'Supervisor-2027'); await p.click('button[type=submit]');
await p.getByText('Hola,').waitFor();

await p.click('nav >> text=Preventivo y órdenes'); await p.getByRole('button', { name: 'Programas de mantención' }).click();
await p.getByRole('link', { name: 'Importar carta Gantt (PDF)' }).click();
await p.setInputFiles('#cg-arch', pdf); await p.getByRole('button', { name: 'Leer carta Gantt' }).click();
await p.getByText(/Trabajos leídos \(\d+\)/).waitFor();
const total = Number((await p.getByText(/Trabajos leídos \(\d+\)/).innerText()).match(/\((\d+)\)/)[1]);
const crear = Number((await p.getByText(/se crearán \d+/).innerText()).match(/se crearán (\d+)/)[1]);
if (!(total > 0 && crear > 0 && crear <= total)) throw new Error(`lectura inesperada: ${total} / ${crear}`);
await shot(p, '70-carta-gantt-revision');
paso(`SIGI lee la carta Gantt: ${total} líneas, ${crear} trabajos propuestos (bloqueos aparte), sin crear nada aún`);

// El supervisor ajusta una línea: deja fuera el primer trabajo propuesto.
const primera = p.locator('tr[data-linea] input[type=checkbox][aria-label^="Crear trabajo"]:checked').first();
await primera.uncheck();
const boton = p.getByRole('button', { name: /Confirmar y crear programa con \d+ trabajo/ });
if (await boton.isDisabled()) {
  // Si alguna línea quedó sin máquina, se elige para todo su equipo.
  const sel = p.locator('select[aria-label^="Máquina de "]');
  for (let i = 0; i < await sel.count(); i++) await sel.nth(i).selectOption({ index: 1 });
}
const n = Number((await boton.innerText()).match(/(\d+) trabajo/)[1]);
if (n !== crear - 1) throw new Error(`esperaba ${crear - 1} trabajos, hay ${n}`);
await boton.click();
await p.getByText('Solicitar a producción:').waitFor();
await p.getByRole('link', { name: 'Ver carta Gantt' }).waitFor();
await shot(p, '71-programa-importado');
paso(`el supervisor revisa, quita un trabajo y confirma: programa creado con ${n} órdenes y la carta adjunta`);
await browser.close();
console.log('errores de consola:', errores.length ? errores : 'ninguno');
