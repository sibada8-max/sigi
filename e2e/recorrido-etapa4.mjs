// Etapa 4: panel de supervisión, plan preventivo con LOTO completo (firma de prevención), programa de mantención (carta Gantt) e indicadores.
// Ejecutar después de recorrido-tomar-solicitud.mjs (usa supervisor1, tecnico1 con PIN 4815 y prevencion1).
// Uso: cd e2e && node recorrido-etapa4.mjs
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
const pdf = process.env.GANTT_PDF ?? '/tmp/gantt/g.pdf';
if (!existsSync(pdf)) writeFileSync(pdf, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

// Supervisor: panel de planta.
const sp = await sesion('supervisor1', 'Supervisor-2027');
await sp.click('nav >> text=Supervisión'); await sp.getByRole('button', { name: 'Panel de planta' }).waitFor();
await sp.getByText('Técnicos').first().waitFor();
await shot(sp, '60-panel-supervision'); paso('el supervisor ve el panel de planta (máquinas, solicitudes, técnicos)');

// Plan preventivo mensual sobre Hartmann 1, con primera ejecución hoy y LOTO obligatorio.
await sp.click('nav >> text=Preventivo y órdenes'); await sp.getByRole('button', { name: 'Planes preventivos' }).click();
await sp.getByRole('button', { name: 'Nuevo plan preventivo' }).click();
const maq = await sp.locator('#p-maq option', { hasText: 'Hartmann 1' }).first().getAttribute('value');
await sp.selectOption('#p-maq', maq);
await sp.fill('#p-tit', 'Revisión tablero eléctrico y apriete de bornes'); await sp.fill('#p-desc', 'Medir aislación del motor principal y reapretar bornes');
await sp.selectOption('#p-frec', 'MENSUAL'); await sp.fill('#p-int', '1'); await sp.fill('#p-fec', hoy); await sp.fill('#p-dur', '90');
await sp.selectOption('#p-esp', { label: 'Eléctrica' });
await sp.locator('#p-resp option', { hasText: 'Rojas' }).first().waitFor({ state: 'attached' });
await sp.selectOption('#p-resp', { label: await sp.locator('#p-resp option', { hasText: 'Rojas' }).first().innerText() });
await sp.setInputFiles('#p-proc', pdf);
await shot(sp, '61-nuevo-plan'); await enviar(sp);
await sp.locator('.modal').waitFor({ state: 'detached' });
await sp.getByRole('cell', { name: /Revisión tablero eléctrico/ }).waitFor();
paso('el supervisor crea un plan preventivo mensual con procedimiento PDF y LOTO obligatorio');
await sp.getByRole('button', { name: 'Agenda' }).click(); await sp.getByText('Revisión tablero eléctrico').first().waitFor();
await shot(sp, '62-agenda'); paso('SIGI genera la orden de hoy y la muestra en la agenda');

// Programa de mantención (carta Gantt) con su PDF y un trabajo.
await sp.getByRole('button', { name: 'Programas de mantención' }).click();
await sp.getByRole('button', { name: 'Nuevo programa manual' }).click();
await sp.fill('#pr-tit', 'Detención H2-H3'); await sp.fill('#pr-fec', hoy); await sp.fill('#pr-req', 'Moldeadora limpia\nLínea de agua fresca sin presión');
await sp.setInputFiles('#pr-arch', pdf); await enviar(sp);
await sp.locator('tr', { hasText: 'Detención H2-H3' }).getByRole('link').first().click();
await sp.getByText('Solicitar a producción:').waitFor();
await sp.getByRole('button', { name: 'Agregar trabajo' }).click();
await sp.selectOption('#o-maq', maq); await sp.fill('#o-eq', 'Stacker H2'); await sp.fill('#o-tit', 'Cambio de rodamientos del stacker');
await sp.fill('#o-hi', '08:00'); await sp.fill('#o-hf', '10:00'); await sp.fill('#o-dur', '120'); await sp.fill('#o-ejec', 'Eléctrico de turno');
await enviar(sp); await sp.getByText('Cambio de rodamientos del stacker').waitFor();
await shot(sp, '63-programa-carta-gantt'); paso('el supervisor registra la detención (carta Gantt en PDF) con sus trabajos');

// Técnico: ve la orden en "Tareas programadas" y comienza los bloqueos LOTO.
const tec = await sesion('tecnico1', 'Tecnico-2027');
await tec.click('nav >> text=Mantenimiento (técnico)');
await tec.locator('a.tarjeta', { hasText: 'Revisión tablero eléctrico' }).click();
await tec.getByRole('button', { name: 'Comenzar bloqueos LOTO' }).click();
await tec.fill('#lobs', 'Interruptor general del tablero TG-H1'); await enviar(tec);
await tec.getByText(/Bloqueo LOTO pedido/).waitFor();
if (await tec.getByRole('button', { name: 'Iniciar trabajo' }).count()) throw new Error('no debe poder iniciar sin firma de prevención');
await tec.getByRole('button', { name: 'Terminé los bloqueos' }).click();
await tec.fill('#cand', 'Candado rojo C-07'); await tec.fill('#cand-personal', 'CP-07'); await tec.locator('.modal').getByLabel(/llaves en la caja/).check(); await enviar(tec);
await tec.getByText(/se avisó a prevención y a los ejecutores/).waitFor();
await shot(tec, '64-orden-espera-firma'); paso('el técnico de turno declara los bloqueos; la orden espera la firma de prevención (sin autoverificación)');
// Preventivo: el supervisor pone su candado en las argollas de la caja antes de la firma (primero en poner).
const urlOrden = tec.url();
await sp.goto(urlOrden); await sp.getByRole('button', { name: 'Poner candado de supervisor' }).click();
await sp.fill('#cs-cand', 'Candado supervisor S-01'); await enviar(sp); await sp.getByText('Candado supervisor S-01').waitFor();
paso('el supervisor pone su candado en la caja departamental');

// Prevención firma desde su bandeja.
const prev = await sesion('prevencion1', 'Prevencion-2027');
await prev.click('nav >> text=Permisos LOTO');
const tarjeta = prev.locator('.tarjeta', { hasText: 'preventivo' }).first();
await tarjeta.getByText(/Revisión tablero eléctrico/).waitFor();
await shot(prev, '65-bandeja-loto-preventivo');
await tarjeta.getByRole('link', { name: 'Revisar y firmar' }).click();
await prev.getByRole('button', { name: 'Firmar permiso LOTO' }).click();
await prev.locator('.modal').getByLabel(/Revisé en terreno/).check(); await prev.fill('#cred', 'Prevencion-2027'); await enviar(prev);
await prev.getByText(/Permiso LOTO firmado: la orden quedó en ejecución/).waitFor();
await prev.context().close();
paso('prevención revisa y firma: la orden pasa a ejecución');

// Técnico: trabajo finalizado con PIN; se genera la orden del mes siguiente.
await tec.reload(); await tec.getByRole('button', { name: 'Trabajo finalizado' }).click();
await tec.fill('#ot-trab', 'Aislación 500 MΩ; bornes reapretados'); await tec.locator('.modal').getByLabel(/Retiré mi candado personal/).check();
await tec.fill('#cred', '4815'); await enviar(tec);
await tec.getByText(/Orden ejecutada. Se generó la siguiente orden del plan/).waitFor();
await shot(tec, '66-orden-ejecutada'); paso('el técnico finaliza con su PIN y SIGI genera la siguiente orden del plan');
// Último en sacar: el supervisor retira su candado y el permiso se cierra.
await sp.goto(urlOrden); await sp.getByRole('button', { name: 'Retiré mi candado' }).click();
await sp.locator('.modal').getByLabel(/Retiré mi candado personal de la caja/).check(); await sp.fill('#cred', 'Supervisor-2027'); await enviar(sp);
await sp.locator('.modal').waitFor({ state: 'detached' }); await sp.reload();
await sp.getByText('LOTO_RETIRO_DECLARADO').waitFor();
paso('el supervisor retira su candado al final y el permiso queda cerrado');
await tec.context().close();

// Indicadores.
await sp.click('nav >> text=Supervisión'); await sp.getByRole('button', { name: 'Indicadores' }).click();
await sp.getByText('Fallas por día en').waitFor();
await sp.locator('.indicador.parte-mes').first().getByText(/en el mes/).waitFor();
if ((await sp.locator('.grafico svg').count()) < 3) throw new Error('faltan gráficos del día y del mes');
await shot(sp, '67-indicadores-dia'); paso('indicadores del día con gráficos y su peso en el mes');
await sp.getByRole('button', { name: 'Periodo (tablas)' }).click();
await sp.getByText(/Cumplimiento/).first().waitFor();
await shot(sp, '67-indicadores'); paso('indicadores por periodo: solicitudes, técnicos y cumplimiento preventivo');
await sp.context().close();
// Técnica de horario administrativo: ve fallas, llamados y bloqueos activos; no atiende llamados por fallas.
const ta = await sesion('tecnicoadm1', 'Tecnico-2026', 'Tecnico-2027');
await ta.getByRole('link', { name: 'Mis órdenes de trabajo' }).waitFor();
if (await ta.locator('nav >> text=Mantenimiento (técnico)').count()) throw new Error('no debe tener el panel de atención de fallas');
await shot(ta, '68-tecnico-administrativo-inicio');
await ta.getByRole('link', { name: 'Llamados activos' }).click(); await ta.locator('table').first().waitFor();
const enlace = ta.locator('table a').first();
if (await enlace.count()) {
  await enlace.click(); await ta.getByText(/Solicitud SOL-/).first().waitFor();
  for (const b of ['Aceptar e iniciar reparación', 'Solo aceptar (aún no estoy en la máquina)', 'Tomar la solicitud e iniciar reparación']) {
    if (await ta.getByRole('button', { name: b }).count()) throw new Error(`no debe ver "${b}"`);
  }
}
await ta.click('nav >> text=Permisos LOTO'); await ta.getByRole('heading', { name: 'Bloqueos LOTO activos' }).waitFor();
if (await ta.getByRole('button', { name: 'Voy en camino' }).count()) throw new Error('solo lectura en bloqueos');
await shot(ta, '69-tecnico-administrativo-bloqueos');
await ta.context().close();
paso('la técnica de horario administrativo ve llamados y bloqueos activos, sin atender llamados ni firmar');
console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
