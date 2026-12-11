// Aceptar e iniciar / "Trabajo finalizado" con clave, y toma de una solicitud aceptada por alguien que no llegó (v0.3.5).
// Ejecutar después de recorrido-loto-autoverificado.mjs (el técnico usa su PIN 4815).
// Desde 0.4.0 el administrador no acepta solicitudes: un supervisor asigna a otro técnico que no llega a la máquina.
// Uso: cd e2e && node recorrido-tomar-solicitud.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
mkdirSync('./capturas', { recursive: true });
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
async function sesion(usuario, clave, nueva) {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  p.on('pageerror', (e) => errores.push(`${usuario}: ${String(e)}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 40[019]/.test(m.text())) errores.push(`${usuario}: ${m.text()}`); });
  await p.goto(B + '/login'); await p.fill('#l-user', usuario); await p.fill('#l-pass', clave); await p.click('button[type=submit]');
  if (nueva) {
    await p.getByText('Cambie su contraseña').waitFor();
    await p.fill('#p-act', clave); await p.fill('#p-new', nueva); await p.fill('#p-rep', nueva); await p.click('button[type=submit]');
  }
  await p.getByText('Hola,').waitFor();
  return p;
}
const enviar = (p) => p.click('.modal button[type=submit]');
const api = (p, metodo, ruta, data) => p.request.fetch(B + '/api' + ruta, { method: metodo, data, headers: { 'X-SIGI': '1' } }).then(async (r) => {
  if (!r.ok()) throw new Error(`${metodo} ${ruta}: ${r.status()} ${await r.text()}`); return r.json();
});

// El administrador crea un supervisor eléctrico y un segundo técnico eléctrico (los usa también recorrido-etapa4.mjs).
const adm = await sesion('admin', 'AdminSigi-2026');
const roles = await api(adm, 'GET', '/admin/roles');
const cat = await api(adm, 'GET', '/catalogo');
const elec = cat.especialidades.find((e) => e.codigo === 'ELEC').id;
const alc = [{ planta_id: cat.plantas[0].id }];
const sup = await api(adm, 'POST', '/admin/usuarios', { username: 'supervisor1', nombres: 'Rodrigo', apellidos: 'Fuentes', password: 'Supervisor-2026',
  roles: [roles.find((r) => r.codigo === 'SUPERVISOR_ELECTRICO').id], especialidad_id: elec, alcances: alc });
await api(adm, 'POST', '/admin/responsabilidades', { usuario_id: sup.id, tipo: 'SUPERVISOR_ELECTRICO', planta_id: cat.plantas[0].id });
await api(adm, 'POST', '/admin/usuarios', { username: 'tecnico2', nombres: 'Tomás', apellidos: 'Vera', password: 'Tecnico-2026',
  roles: [roles.find((r) => r.codigo === 'TECNICO_ELECTRICO').id], especialidad_id: elec, alcances: alc });
await api(adm, 'POST', '/admin/usuarios', { username: 'tecnicoadm1', nombres: 'Marcela', apellidos: 'Díaz', password: 'Tecnico-2026',
  roles: [roles.find((r) => r.codigo === 'TECNICO_ELECTRICO_ADM').id], especialidad_id: elec, alcances: alc });
await adm.goto(B + '/app/solicitudes'); // el administrador no tiene el botón de aceptar
await adm.context().close();
paso('el administrador crea un supervisor eléctrico, un segundo técnico y una técnica de horario administrativo');

// Operador notifica una falla en Hartmann 2.
const op = await sesion('operador1', 'Operador-2027');
await op.click('nav >> text=Producción y fallas');
const h2 = op.locator('.maquina', { has: op.getByRole('link', { name: 'Hartmann 2', exact: true }) });
await h2.getByRole('button', { name: 'Notificar falla' }).click();
await op.getByRole('button', { name: 'Falla eléctrica' }).click(); await op.fill('#f-desc', 'Motor principal no arranca'); await op.selectOption('#f-pri', 'ALTA');
await op.click('button:has-text("Registrar falla")'); await op.getByText(/Se creó la solicitud de mantenimiento SOL-/).waitFor();
await op.context().close();

// El técnico abre la solicitud (sin aceptarla) para conocer su dirección.
const tec = await sesion('tecnico1', 'Tecnico-2027');
await tec.click('nav >> text=Mantenimiento (técnico)');
await tec.locator('.rejilla-maquinas a', { hasText: 'Hartmann 2' }).first().click();
await tec.getByRole('button', { name: 'Aceptar e iniciar reparación' }).waitFor();
const url = tec.url();

// El supervisor asigna la solicitud al segundo técnico, que no llega a la máquina.
const sp = await sesion('supervisor1', 'Supervisor-2026', 'Supervisor-2027');
await sp.goto(url); await sp.getByRole('button', { name: /Asignar técnico \(supervisión\)/ }).click();
await sp.locator('.modal label.casilla', { hasText: 'Tomás Vera' }).locator('input').check();
await shot(sp, '53-supervisor-asigna'); await enviar(sp);
await sp.getByText(/Tomás Vera/).first().waitFor();
await sp.context().close();
paso('el supervisor asigna la solicitud a un técnico que no está en la máquina');

// El técnico de turno la toma con motivo e inicia la reparación.
await tec.reload(); await tec.getByText(/aún no registra su llegada/).waitFor();
await shot(tec, '50-tomar-solicitud');
await tec.getByRole('button', { name: 'Tomar la solicitud e iniciar reparación' }).click();
await tec.fill('#mot', 'El responsable no está en planta; atiende el técnico de turno'); await enviar(tec);
await tec.getByText(/Usted tomó la solicitud: su tiempo de reparación comenzó/).waitFor();
await tec.getByText('Reparación en curso').waitFor(); await tec.getByText(/Reemplazado .* sin llegar a la máquina/).waitFor();
await shot(tec, '51-reparacion-en-curso');
paso('el técnico de turno toma la solicitud; el reemplazo queda registrado con motivo');

// Trabajo finalizado: exige la clave (rechaza una incorrecta) y entrega a producción.
await tec.getByRole('button', { name: 'Trabajo finalizado' }).click();
await tec.fill('#fin-diagnostico', 'Guardamotor disparado'); await tec.fill('#fin-causa', 'Sobrecarga por atasco'); await tec.fill('#fin-trabajo_realizado', 'Retiro del atasco y rearme');
await tec.fill('#cred', '9999'); await enviar(tec); await tec.locator('.modal').locator('.error, .alerta.error').first().waitFor();
await tec.fill('#cred', '4815'); await shot(tec, '52-trabajo-finalizado'); await enviar(tec);
await tec.getByText(/Trabajo finalizado y entregado a producción/).waitFor();
await tec.getByText('Pendiente de puesta en marcha').first().waitFor();
paso('"Trabajo finalizado" con clave entrega la máquina a producción');
await tec.context().close();
console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
