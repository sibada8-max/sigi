// Recorrido funcional de la etapa 2 en Chrome. Ejecutar después de recorrido.mjs sobre la misma base
// (usa admin / AdminSigi-2026 y operador1 / Operador-2027 creados allí).
// Uso: cd e2e && node recorrido-etapa2.mjs
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
mkdirSync('./capturas', { recursive: true });
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);
// Imagen PNG mínima válida (1x1) para probar la fotografía de la falla.
writeFileSync('./capturas/foto.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
async function sesion(usuario, clave) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errores.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 40[19]/.test(m.text())) errores.push(m.text()); });
  await p.goto(B + '/login'); await p.fill('#l-user', usuario); await p.fill('#l-pass', clave); await p.click('button[type=submit]');
  await p.getByText('Hola,').waitFor();
  return p;
}
const api = (p, metodo, ruta, data) => p.request.fetch(B + '/api' + ruta, { method: metodo, data, headers: { 'X-SIGI': '1' } }).then(async (r) => {
  if (!r.ok()) throw new Error(`${metodo} ${ruta}: ${r.status()} ${await r.text()}`); return r.json();
});

// Admin: crea un técnico eléctrico con alcance en la planta.
const adm = await sesion('admin', 'AdminSigi-2026');
const roles = await api(adm, 'GET', '/admin/roles');
const cat = await api(adm, 'GET', '/catalogo');
const tecRol = roles.find((r) => r.codigo === 'TECNICO_ELECTRICO');
await api(adm, 'POST', '/admin/usuarios', { username: 'tecnico1', nombres: 'Ana', apellidos: 'Rojas', password: 'Tecnico-2026', roles: [tecRol.id],
  especialidad_id: cat.especialidades.find((e) => e.codigo === 'ELEC').id, alcances: [{ planta_id: cat.plantas[0].id }] });
paso('el administrador crea un técnico eléctrico');
await adm.click('text=Tipos de detención'); await adm.getByRole('cell', { name: 'Falla eléctrica' }).waitFor(); await shot(adm, '20-tipos-detencion'); paso('admin ve tipos de detención configurables');
await adm.context().close();

// Operador
const op = await sesion('operador1', 'Operador-2027');
await op.getByRole('link', { name: '⚠ NOTIFICAR FALLA' }).waitFor(); paso('botón NOTIFICAR FALLA visible en inicio del operador');
await op.click('nav >> text=Producción y fallas'); await op.getByText('Panel de producción').waitFor();
const tarjeta = (nombre) => op.locator('.maquina', { has: op.getByRole('link', { name: nombre, exact: true }) });
const h3 = tarjeta('Hartmann 3');
await h3.getByRole('button', { name: 'Iniciar registro' }).click();
await op.fill('#r-cont', '1000'); await op.click('.modal button[type=submit]');
await h3.getByText('Registro en curso').waitFor(); await shot(op, '21-panel-registro'); paso('registro de producción iniciado con contador');

// Falla técnica con foto
await h3.getByRole('button', { name: 'Notificar falla' }).click();
await op.getByRole('button', { name: 'Falla eléctrica' }).click();
await op.fill('#f-desc', 'Motor principal no arranca, salta protección térmica');
await op.selectOption('#f-pri', 'CRITICA');
await op.setInputFiles('#f-foto', './capturas/foto.png');
await shot(op, '22-notificar-falla');
await op.click('button:has-text("Registrar falla")');
await op.getByText(/Se creó la solicitud de mantenimiento SOL-/).waitFor();
await h3.getByText('Detenida hace').waitFor(); await h3.getByText(/Solicitud SOL-/).waitFor();
if (await h3.getByRole('button', { name: 'Reanudar producción' }).count()) throw new Error('Falla técnica no debe poder reanudarse por el operador');
await shot(op, '23-panel-falla-tecnica'); paso('falla técnica: detención, solicitud automática, sin reanudar por operador');

// Detención operacional y reanudación en otra máquina
const t1 = tarjeta('TPM 1');
await t1.getByRole('button', { name: 'Notificar falla' }).click();
await op.getByRole('button', { name: 'Limpieza' }).click();
await op.fill('#f-desc', 'Limpieza de rodillos'); await op.selectOption('#f-pri', 'BAJA');
await op.click('button:has-text("Registrar falla")'); await op.getByText('No requiere mantenimiento.').waitFor();
await t1.getByRole('button', { name: 'Reanudar producción' }).click(); await op.click('button:has-text("Confirmar reanudación")');
await op.getByText(/Producción reanudada en TPM 1/).waitFor(); paso('detención operacional y reanudación por operador');

// Cierre del registro: el tiempo detenido se descuenta
await h3.getByRole('button', { name: 'Cerrar registro' }).click();
await op.fill('#c-fin', '1250'); await op.getByText('Volumen calculado: 250').waitFor();
await op.click('form >> button:has-text("Cerrar registro")');
await op.getByText(/Registro cerrado: 250 unidades/).waitFor(); await shot(op, '24-registro-cerrado'); paso('registro cerrado con volumen calculado y tiempo efectivo');

// Ficha de la máquina con historial
await h3.getByRole('link', { name: 'Hartmann 3' }).click();
await op.getByText('Historial de fallas').waitFor(); await op.getByText('Motor principal no arranca').first().waitFor(); await op.getByText('FALLA_REGISTRADA').first().waitFor();
await shot(op, '25-ficha-historial'); paso('ficha con fallas, detenciones, registros y tiempo detenido');
// móvil
await op.setViewportSize({ width: 390, height: 844 }); await op.goto(B + '/app/produccion'); await op.getByText('Panel de producción').waitFor();
await shot(op, '26-panel-movil'); paso('panel del operador en móvil');
await op.context().close();

// Técnico: primer ingreso con cambio de clave, ve la solicitud y su línea de tiempo.
const ctxT = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const pt = await ctxT.newPage(); pt.on('pageerror', (e) => errores.push(String(e)));
await pt.goto(B + '/login'); await pt.fill('#l-user', 'tecnico1'); await pt.fill('#l-pass', 'Tecnico-2026'); await pt.click('button[type=submit]');
await pt.getByText('Cambie su contraseña').waitFor();
await pt.fill('#p-act', 'Tecnico-2026'); await pt.fill('#p-new', 'Tecnico-2027'); await pt.fill('#p-rep', 'Tecnico-2027'); await pt.click('button[type=submit]');
await pt.getByText('Hola, Ana').waitFor();
if (await pt.locator('nav >> text=Producción y fallas').count()) throw new Error('El técnico no debe ver el panel de producción');
await pt.click('nav >> text=Solicitudes'); await pt.getByText('Motor principal no arranca').first().waitFor(); await pt.getByText('Crítica').first().waitFor();
await shot(pt, '27-solicitudes-tecnico'); paso('técnico ve la solicitud con prioridad y espera');
await pt.locator('a', { hasText: /^SOL-/ }).first().click(); await pt.getByText('Línea de tiempo').waitFor(); await pt.getByText('SOLICITUD_CREADA').waitFor();
await pt.locator('img[alt="Fotografía de la falla"]').waitFor();
const ok = await pt.locator('img[alt="Fotografía de la falla"]').evaluate((i) => i.complete && i.naturalWidth > 0);
if (!ok) throw new Error('La fotografía no cargó');
await shot(pt, '28-detalle-solicitud'); paso('detalle de solicitud con línea de tiempo y fotografía');
await ctxT.close();

console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
