// LOTO autoverificado sin prevencionista activo (decisión de planta). Ejecutar después de recorrido-etapa3.mjs.
// El técnico usa su PIN (4815), definido en recorrido-etapa3.mjs.
// Uso: cd e2e && node recorrido-loto-autoverificado.mjs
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
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 40[019]/.test(m.text())) errores.push(`${usuario}: ${m.text()}`); });
  await p.goto(B + '/login'); await p.fill('#l-user', usuario); await p.fill('#l-pass', clave); await p.click('button[type=submit]');
  await p.getByText('Hola,').waitFor();
  return p;
}
const enviar = (p) => p.click('.modal button[type=submit]');

// Prevención define su horario: hoy queda fuera (ningún día marcado) para simular la noche o el fin de semana.
const prev = await sesion('prevencion1', 'Prevencion-2027');
await prev.click('nav >> text=Permisos LOTO'); await prev.getByText('Horario de prevención y LOTO sin prevencionista').waitFor();
for (const d of ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']) {
  const c = prev.locator('label.casilla', { hasText: d }).locator('input'); if (await c.isChecked()) await c.uncheck();
}
await prev.click('button:has-text("Guardar")'); await prev.getByText('Configuración guardada.').waitFor();
paso('prevención configura su horario (hoy fuera de horario)');

// Operador notifica una falla en TPM 2.
const op = await sesion('operador1', 'Operador-2027');
await op.click('nav >> text=Producción y fallas');
const t2 = op.locator('.maquina', { has: op.getByRole('link', { name: 'TPM 2', exact: true }) });
await t2.getByRole('button', { name: 'Notificar falla' }).click();
await op.getByRole('button', { name: 'Falla eléctrica' }).click(); await op.fill('#f-desc', 'Variador en falla'); await op.selectOption('#f-pri', 'ALTA');
await op.click('button:has-text("Registrar falla")'); await op.getByText(/Se creó la solicitud de mantenimiento SOL-/).waitFor();
await op.context().close();

// Técnico de turno: atiende, bloquea y autoriza sin prevencionista.
const tec = await sesion('tecnico1', 'Tecnico-2027');
await tec.click('nav >> text=Mantenimiento (técnico)');
await tec.locator('.rejilla-maquinas a', { hasText: 'TPM 2' }).first().click();
await tec.getByRole('button', { name: 'Aceptar solicitud' }).click(); await tec.getByText('usted es el técnico responsable').waitFor();
await tec.getByRole('button', { name: 'Registrar llegada' }).click(); await tec.locator('.modal').getByLabel(/Estoy en la máquina/).check();
await tec.fill('#cred', '4815'); await enviar(tec); await tec.getByText('Llegada registrada.').waitFor();
await tec.getByRole('button', { name: 'Comenzar bloqueos LOTO' }).click(); await enviar(tec);
await tec.getByText(/No hay prevencionista activo en la planta: al terminar los bloqueos podrá autorizar/).waitFor();
await tec.getByRole('button', { name: 'Terminé los bloqueos' }).click();
await tec.fill('#cand', 'C-21'); await tec.locator('.modal').getByLabel(/caja de bloqueo departamental/).check(); await enviar(tec);
await tec.getByRole('button', { name: 'Autorizar el trabajo sin prevencionista' }).click();
await tec.fill('#av-mot', 'Turno de noche, sin prevencionista en planta');
await tec.locator('.modal').getByLabel(/Verifiqué personalmente/).check(); await tec.fill('#cred', '4815');
await shot(tec, '46-loto-autoverificar'); await enviar(tec);
await tec.getByText(/Trabajo autorizado con LOTO autoverificado/).waitFor();
await tec.getByText('Autoverificado sin prevencionista').first().waitFor(); await tec.getByText('Pendiente de revisión por prevención').waitFor();
await shot(tec, '47-loto-autoverificado-detalle');
paso('el técnico autoriza su trabajo con motivo y clave; queda marcado como autoverificado');
await tec.context().close();

// Prevención revisa después.
await prev.reload(); await prev.getByText(/Autoverificados sin prevencionista: por revisar \(1\)/).waitFor();
await prev.getByRole('button', { name: 'Revisar' }).click(); await prev.locator('.modal').getByLabel('Conforme').check(); await enviar(prev);
await prev.getByText(/por revisar \(0\)/).waitFor(); await shot(prev, '48-loto-revision');
paso('prevención revisa el permiso autoverificado');
// Restablece el horario por defecto (lunes a viernes).
for (const d of ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes']) await prev.locator('label.casilla', { hasText: d }).locator('input').check();
await prev.click('button:has-text("Guardar")'); await prev.getByText('Configuración guardada.').waitFor();
await prev.context().close();
console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
