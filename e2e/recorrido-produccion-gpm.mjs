// Recorrido de producción bruta por golpes por minuto (v0.7.0) sobre una base con `db:seed -- --planta`.
// Crea un operador y un jefe de turno; el jefe asigna formatos y el operador informa GPM; SIGI calcula golpes y bandejas.
// Uso: cd e2e && SIGI_ADMIN=AdminSigi-2026 node recorrido-produccion-gpm.mjs   (los usuarios nuevos deben poder entrar sin cambio de clave)
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
mkdirSync('./capturas', { recursive: true });
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
async function sesion(usuario, clave) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1, timezoneId: 'America/Santiago', locale: 'es-CL' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errores.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errores.push(m.text()); });
  await p.goto(B + '/login'); await p.fill('#l-user', usuario); await p.fill('#l-pass', clave); await p.click('button[type=submit]');
  await p.getByText('Hola,').waitFor();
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
for (const [u, r, n] of [[`op.gpm${sufijo}`, 'OPERADOR', 'Olga'], [`jefe.gpm${sufijo}`, 'SUPERVISOR_TURNO', 'Julio']]) {
  await api(adm, 'POST', '/admin/usuarios', { username: u, nombres: n, apellidos: 'Prueba', roles: [rol(r)], alcances: [{ planta_id: planta.id }], password: 'Clave-Segura-123' });
}
console.log(`USUARIOS ${sufijo}`);
if (process.env.PAUSA_USUARIOS) { await new Promise((r) => setTimeout(r, Number(process.env.PAUSA_USUARIOS))); }
paso('operador y jefe de turno creados');

// Jefe de turno: catálogo de formatos y asignación.
const jefe = await sesion(`jefe.gpm${sufijo}`, 'Clave-Segura-123');
await jefe.goto(B + '/app/produccion');
await jefe.getByRole('button', { name: 'Formatos de fabricación' }).click();
await jefe.locator('.modal').getByRole('cell', { name: 'Ovo 30' }).waitFor();
await jefe.getByRole('button', { name: 'Nuevo formato' }).click();
await jefe.fill('#ff-nom', 'Bandeja palta'); await jefe.fill('#ff-pz', '2');
await jefe.getByLabel('Keyes 2').check();
await jefe.getByRole('button', { name: 'Guardar' }).click();
await jefe.locator('.modal').getByRole('cell', { name: 'Bandeja palta' }).first().waitFor();
await shot(jefe, '80-catalogo-formatos'); paso('catálogo con Tapa/Ovo y nuevo formato Bandeja palta para Keyes 2');
await jefe.locator('.modal').getByRole('button', { name: 'Cerrar' }).click();

const tarjeta = (p, nombre) => p.locator('.maquina', { has: p.getByRole('heading', { name: nombre, exact: true }) });
await tarjeta(jefe, 'Hartmann 2').getByRole('button', { name: /(Asignar|Cambiar) formato/ }).click();
await jefe.getByRole('button', { name: /Ovo 30/ }).click();
await jefe.getByRole('button', { name: 'Verde', exact: true }).click();
await shot(jefe, '81-asignar-formato');
await jefe.getByRole('button', { name: 'Asignar formato' }).last().click();
await jefe.getByText('Hartmann 2 fabrica ahora Ovo 30 Verde').waitFor();
paso('jefe asigna Ovo 30 verde a Hartmann 2');

// Operador: inicia con GPM (hace 60 min) y cambia el GPM.
const op = await sesion(`op.gpm${sufijo}`, 'Clave-Segura-123');
await op.goto(B + '/app/produccion');
await tarjeta(op, 'Hartmann 2').getByRole('button', { name: 'Iniciar registro' }).click();
await op.fill('#g-gpm', '60');
const local = (min) => new Date(Date.now() - min * 60_000).toLocaleString('sv-SE', { timeZone: 'America/Santiago' }).replace(' ', 'T').slice(0, 16);
await op.fill('#r-hora', local(60));
await shot(op, '82-iniciar-con-gpm');
await op.getByRole('button', { name: 'Iniciar', exact: true }).click();
await tarjeta(op, 'Hartmann 2').getByText('60 GPM').waitFor();
await tarjeta(op, 'Hartmann 2').getByRole('button', { name: 'Cambiar GPM' }).click();
await op.fill('#g-gpm', '55'); await op.fill('#g-hora', local(20)); await op.fill('#g-obs', 'Ajuste de velocidad por secado');
await op.getByRole('button', { name: 'Registrar' }).click();
await op.getByText('55 GPM registrado').waitFor();
await shot(op, '83-panel-gpm-en-curso'); paso('operador inicia a 60 GPM y cambia a 55 GPM');

// El jefe cambia el formato en marcha: se abre un tramo nuevo con el mismo GPM.
await jefe.reload();
await tarjeta(jefe, 'Hartmann 2').getByRole('button', { name: 'Cambiar formato' }).click();
await jefe.getByRole('button', { name: /Tapa 20/ }).click();
await jefe.getByRole('button', { name: 'Gris', exact: true }).click();
await jefe.getByRole('button', { name: 'Asignar formato' }).last().click();
await jefe.getByText('Hartmann 2 fabrica ahora Tapa 20 Gris').waitFor();
paso('jefe cambia a Tapa 20 gris durante el registro');

// Cierre del registro: SIGI informa la producción bruta.
await op.reload();
await tarjeta(op, 'Hartmann 2').getByRole('button', { name: 'Cerrar registro' }).click();
await op.getByText('Producción bruta hasta ahora').waitFor();
await shot(op, '84-cerrar-registro');
await op.locator('.modal').getByRole('button', { name: 'Cerrar registro' }).click();
const msg = await op.getByText(/Registro cerrado\. Producción bruta/).textContent();
console.log('  ', msg.trim());
await op.getByRole('heading', { name: 'Por turno' }).scrollIntoViewIfNeeded();
await shot(op, '85-produccion-bruta-turno-dia'); paso('cierre con producción bruta y resumen por día y turno');

const informe = await api(op, 'GET', '/produccion/bruta');
const r = informe.registros.filter((x) => x.maquina === 'Hartmann 2').at(-1);
console.log('   tramos:', r.tramos.map((t) => `${t.gpm} GPM ${t.formato ?? ''} ${t.color ?? ''} × ${t.piezas_por_golpe} → ${t.golpes} golpes`).join(' | '));
console.log(`   total: ${r.golpes} golpes = ${r.piezas} bandejas`);
// Primer tramo: 60 GPM × 40 min = 2400 golpes exactos. El total es la suma GPM × minutos en marcha de cada tramo, × 4 moldes.
const esperado = r.tramos.reduce((a, t) => a + Number(t.gpm) * (t.segundos - t.segundos_detenido) / 60, 0);
if (Math.abs(Number(r.tramos[0].golpes) - 2400) > 1 || Math.abs(Number(r.golpes) - esperado) > 1 || Math.abs(Number(r.piezas) - 4 * Number(r.golpes)) > 0.1) {
  throw new Error('Producción bruta inesperada');
}
if (errores.length) { console.error('Errores de consola:', errores); process.exit(1); }
paso('cálculo verificado: golpes = Σ GPM × minutos en marcha; bandejas = golpes × 4 moldes');
await browser.close();
