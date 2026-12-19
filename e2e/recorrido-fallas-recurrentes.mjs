// Fallas recurrentes (v0.14.0): 6 reportes de calefactor escritos distinto en Hartmann 2 → aviso al supervisor de electrocontrol,
// que lo incluye en la carta Gantt; pestaña de palabras asociadas. Base recién sembrada (--planta), admin con SIGI_ADMIN_PASSWORD=AdminSigi-2026.
// Uso: cd e2e && node recorrido-fallas-recurrentes.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
const OUT = './capturas'; mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
async function sesion(u, c) {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })).newPage();
  p.on('pageerror', (e) => errores.push(`${u}: ${e}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 40[019]/.test(m.text())) errores.push(`${u}: ${m.text()}`); });
  await p.goto(B + '/login'); await p.fill('#l-user', u); await p.fill('#l-pass', c); await p.click('button[type=submit]');
  await p.waitForTimeout(1200);
  if (await p.getByText('Cambie su contraseña').count()) {
    await p.fill('#p-act', c); await p.fill('#p-new', c + 'x'); await p.fill('#p-rep', c + 'x'); await p.click('button[type=submit]');
  }
  await p.getByText('Hola,').waitFor();
  return p;
}
const api = (p, m, r, data) => p.request.fetch(B + '/api' + r, { method: m, data, headers: { 'X-SIGI': '1' } }).then(async (x) => { if (!x.ok()) throw new Error(`${m} ${r} ${x.status()} ${await x.text()}`); return x.json(); });
const adm = await sesion('admin', 'AdminSigi-2026');
const roles = await api(adm, 'GET', '/admin/roles');
const cat = await api(adm, 'GET', '/catalogo');
const rol = (c) => roles.find((r) => r.codigo === c).id;
const elec = cat.especialidades.find((e) => e.codigo === 'ELEC').id;
const alc = [{ planta_id: cat.plantas[0].id }];
await api(adm, 'POST', '/admin/usuarios', { username: 'dpizarro', nombres: 'Damián', apellidos: 'Pizarro', password: 'Supervisor-2026', debe_cambiar_password: false, roles: [rol('SUPERVISOR_ELECTRICO')], especialidad_id: elec, alcances: alc });
await api(adm, 'POST', '/admin/usuarios', { username: 'operador1', nombres: 'Camila', apellidos: 'Rojas', password: 'Operador-2026', debe_cambiar_password: false, roles: [rol('OPERADOR')], alcances: alc });
const op = await sesion('operador1', 'Operador-2026');
const maqs = await api(op, 'GET', '/maquinas');
const h2 = maqs.find((m) => m.nombre === 'Hartmann 2');
const tipos = await api(op, 'GET', '/tipos-detencion');
const fe = tipos.find((t) => t.codigo === 'F-ELEC').id;
const textos = ['Falla de calefactor', 'calefactor dañado', 'Calefactores no calientan, zona 3', 'Resistencia del calefactor quemada', 'calefator malo otra vez', 'falla calefactor molde superior'];
for (const t of textos) {
  const r = await api(op, 'POST', '/fallas', { maquina_id: h2.id, tipo_detencion_id: fe, descripcion: t, prioridad: 'MEDIA', estado_maquina: 'OPERANDO_RESTRINGIDA' });
  console.log(t, JSON.stringify(r.recurrencia));
}
const sup = await sesion('dpizarro', 'Supervisor-2026');
for (const n of (await api(sup, 'GET', '/notificaciones?solo_pendientes=true')).notificaciones) {
  await sup.request.fetch(B + `/api/notificaciones/${n.id}/reconocer`, { method: 'POST', data: {}, headers: { 'X-SIGI': '1' } });
}
await sup.reload(); await sup.waitForTimeout(800);
await api(sup, 'POST', '/programas', { titulo: 'Detención programada H2-H3', fecha: '2026-12-27' });
await sup.goto(B + '/app/notificaciones'); await sup.getByText('Falla recurrente').first().waitFor(); await shot(sup, '180-aviso-supervisor');
await sup.goto(B + '/app/supervision'); await sup.getByText('Fallas recurrentes sin revisar').waitFor(); await shot(sup, '181-panel-supervision');
await sup.goto(B + '/app/fallas-recurrentes'); await sup.getByText('Calefactor').first().waitFor(); await shot(sup, '182-lista');
await sup.click('a.mono'); await sup.getByText('Reportes que forman el aviso').waitFor(); await shot(sup, '183-detalle');
await sup.getByRole('button', { name: 'Incluir en carta Gantt' }).click();
await sup.selectOption('#o-prg', { index: 1 });
await sup.waitForTimeout(400); await shot(sup, '184-incluir-carta-gantt');
await sup.click('.modal button[type=submit]');
await sup.getByText('En la carta Gantt:').waitFor(); await shot(sup, '185-en-carta-gantt');
await sup.goto(B + '/app/fallas-recurrentes'); await sup.getByRole('button', { name: 'Palabras asociadas y regla' }).click();
await sup.fill('#p-txt', 'resistencias quemadas en molde'); await sup.getByRole('button', { name: 'Probar' }).click();
await sup.getByText('SIGI lo cuenta como').waitFor(); await shot(sup, '186-palabras-y-regla');
console.log('errores:', errores);
await browser.close();
