// Etapa 5 (parte 2): LOTO por punto con energía cero, candado personal de cada trabajador y retiro excepcional con dos aprobaciones.
// Ejecutar después de recorrido-prevencion.mjs (Hartmann 1 con ficha obligatoria y la orden con Marcela Díaz como ejecutora).
// Uso: cd e2e && node recorrido-loto-candados.mjs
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
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 40[0139]/.test(m.text())) errores.push(`${usuario}: ${m.text()}`); });
  await p.goto(B + '/login'); await p.fill('#l-user', usuario); await p.fill('#l-pass', clave); await p.click('button[type=submit]');
  await Promise.race([p.getByText('Hola,').waitFor(), p.getByText('Cambie su contraseña').waitFor()]);
  if (nueva && await p.getByText('Cambie su contraseña').count()) {
    await p.fill('#p-act', clave); await p.fill('#p-new', nueva); await p.fill('#p-rep', nueva); await p.click('button[type=submit]');
    await p.getByText('Hola,').waitFor();
  }
  return p;
}
const modal = (p) => p.locator('.modal');
const enviar = (p) => p.click('.modal button[type=submit]');

// El supervisor suma a Tomás Vera como segundo ejecutor de la orden de Hartmann 1 que tiene a Marcela Díaz.
const sp = await sesion('supervisor1', 'Supervisor-2027');
const ordenes = await (await sp.request.get(B + '/api/ordenes?estado=PROGRAMADA')).json();
const orden = ordenes.find((o) => o.maquina === 'Hartmann 1' && /Díaz/.test(o.ejecutores_nombres ?? ''));
if (!orden) throw new Error('falta la orden del recorrido de prevención');
const tecs = await (await sp.request.get(`${B}/api/maquinas/${orden.maquina_id}/tecnicos`)).json();
const id = (ap) => tecs.find((t) => t.apellidos === ap).id;
const r = await sp.request.put(`${B}/api/ordenes/${orden.id}/ejecutores`, { data: { ejecutores_ids: [id('Díaz'), id('Vera')] }, headers: { 'X-SIGI': '1' } });
if (!r.ok()) throw new Error(`ejecutores: ${await r.text()}`);
const url = `${B}/app/ordenes/${orden.id}`;

// Marcela comienza los bloqueos; la ficha es obligatoria: registra el punto con energía cero y su candado personal.
const ma = await sesion('tecnicoadm1', 'Tecnico-2027');
await ma.goto(url); await ma.getByRole('button', { name: 'Comenzar bloqueos LOTO' }).click();
await ma.fill('#lobs', 'Detención para cambio de rodamientos'); await enviar(ma);
await ma.getByText(/Bloqueos LOTO iniciados/).waitFor();
await ma.getByText('Ficha obligatoria: faltan 1 de 1 puntos por registrar.').waitFor();
await ma.getByRole('button', { name: 'Terminé los bloqueos' }).click();
await ma.fill('#cand', 'Pinza PZ-1'); await ma.fill('#cand-personal', 'Candado azul MD-03'); await modal(ma).getByLabel(/llaves en la caja/).check(); await enviar(ma);
await modal(ma).getByText(/falta registrar el bloqueo de P1/).waitFor();
await modal(ma).getByRole('button', { name: 'Cerrar' }).click();
paso('con ficha obligatoria no se declaran terminados los bloqueos sin todos los puntos');
await ma.getByRole('button', { name: 'Registrar bloqueo' }).click();
await ma.fill('#pb-cand', 'Pinza PZ-1 en Q1'); await modal(ma).getByLabel(/Verifiqué energía cero/).check(); await ma.fill('#pb-ver', '0 V entre fases con detector');
await enviar(ma); await ma.getByText('Bloqueado · energía cero').waitFor();
await ma.getByRole('button', { name: 'Terminé los bloqueos' }).click();
await ma.fill('#cand', 'Pinza PZ-1'); await ma.fill('#cand-personal', 'Candado azul MD-03'); await modal(ma).getByLabel(/llaves en la caja/).check(); await enviar(ma);
await ma.getByText(/prevención fue notificada/).waitFor();
await shot(ma, '90-bloqueo-por-punto-y-candado'); paso('la ejecutora registra el punto con energía cero y su candado personal');

// Tomás pone su candado personal.
const to = await sesion('tecnico2', 'Tecnico-2026', 'Tecnico-2027');
await to.goto(url); await to.getByRole('button', { name: 'Poner mi candado personal' }).click();
await to.fill('#cp-cand', 'Candado verde TV-11'); await enviar(to); await to.getByText('Candado verde TV-11').waitFor();
paso('el segundo ejecutor registra su propio candado');
await to.context().close();

// Prevención revisa puntos y candados y firma.
const pv = await sesion('prevencion1', 'Prevencion-2027');
await pv.goto(url); await pv.getByText('Candado verde TV-11').waitFor();
await pv.getByRole('button', { name: 'Firmar permiso LOTO' }).click();
await modal(pv).getByLabel(/Revisé en terreno/).check(); await pv.fill('#cred', 'Prevencion-2027'); await enviar(pv);
await pv.getByText(/Permiso LOTO firmado/).waitFor();
paso('prevención firma viendo puntos y candados personales');

// Marcela no puede cerrar el trabajo mientras Tomás tenga su candado puesto.
await ma.reload(); await ma.getByRole('button', { name: 'Trabajo finalizado' }).click();
await ma.fill('#ot-trab', 'Rodamientos reemplazados'); await modal(ma).getByLabel(/Retiré mis candados/).check(); await ma.fill('#cred', 'Tecnico-2027'); await enviar(ma);
await modal(ma).getByText(/Tomás Vera/).waitFor();
await shot(ma, '91-no-cierra-con-candado-ajeno'); paso('no se cierra el trabajo con un candado personal ajeno puesto');
await modal(ma).getByRole('button', { name: 'Cerrar' }).click();

// Retiro excepcional: prevención solicita y aprueba; el supervisor de la especialidad aprueba y registra el retiro hecho.
await pv.reload(); await pv.locator('li', { hasText: 'Tomás Vera' }).getByRole('button', { name: 'Solicitar retiro excepcional' }).click();
await pv.fill('#rx-mot', 'Tomás terminó su jornada y se retiró sin sacar su candado'); await pv.fill('#rx-ubi', 'Llamado a su celular y por radio, sin respuesta');
await modal(pv).getByLabel(/Se verificó el área/).check(); await enviar(pv);
await pv.getByText('Esperando aprobaciones').waitFor();
await pv.getByRole('button', { name: 'Aprobar retiro' }).click(); await pv.fill('#cred', 'Prevencion-2027'); await enviar(pv);
await pv.getByText(/Prevención: Carla Muñoz/).waitFor();
if (await pv.getByRole('button', { name: 'Registrar retiro hecho' }).count()) throw new Error('no se registra con una sola aprobación');
paso('prevención solicita y aprueba el retiro excepcional; falta la segunda aprobación');
await sp.goto(url); await sp.getByRole('button', { name: 'Aprobar retiro' }).click(); await sp.fill('#cred', 'Supervisor-2027'); await enviar(sp);
await sp.getByText('Aprobado: falta registrar el retiro').waitFor();
await sp.getByRole('button', { name: 'Registrar retiro hecho' }).click();
await modal(sp).getByLabel(/retirado físicamente/).check(); await sp.fill('#rx-eobs', 'Retirado en presencia de prevención'); await sp.fill('#cred', 'Supervisor-2027'); await enviar(sp);
await sp.getByText(/Retiro excepcional ·/).waitFor();
await shot(sp, '92-retiro-excepcional'); paso('el supervisor de especialidad aprueba y registra el retiro hecho');

// Ahora Marcela cierra el trabajo retirando su propio candado.
await ma.reload(); await ma.getByRole('button', { name: 'Trabajo finalizado' }).click();
await ma.fill('#ot-trab', 'Rodamientos reemplazados'); await modal(ma).getByLabel(/Retiré mis candados/).check(); await ma.fill('#cred', 'Tecnico-2027'); await enviar(ma);
await ma.getByText(/Orden ejecutada/).waitFor();
await ma.reload(); await ma.getByText(/Retirado por su dueño/).first().waitFor();
await shot(ma, '93-orden-cerrada-candados'); paso('la ejecutora cierra el trabajo y su candado queda retirado por ella');
console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
