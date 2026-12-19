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

// Marcela (horario administrativo) pide el bloqueo: lo hace la técnica eléctrica de turno (punto eléctrico).
const ma = await sesion('tecnicoadm1', 'Tecnico-2027');
await ma.goto(url); await ma.getByRole('button', { name: 'Pedir bloqueo LOTO a técnicos de turno' }).click();
await ma.fill('#lobs', 'Detención para cambio de rodamientos'); await enviar(ma);
await ma.getByText(/Bloqueo LOTO pedido/).waitFor();
if (await ma.getByRole('button', { name: 'Terminé los bloqueos' }).count()) throw new Error('la ejecutora de día no declara los bloqueos');
if (await ma.getByRole('button', { name: 'Registrar bloqueo' }).count()) throw new Error('la ejecutora de día no bloquea puntos');
paso('la ejecutora de horario administrativo pide el bloqueo a los técnicos de turno');

const an = await sesion('tecnico1', 'Tecnico-2027');
await an.goto(url); await an.getByText('Ficha obligatoria: faltan 1 de 1 puntos por registrar.').waitFor();
await an.getByText('eléctrico de turno').first().waitFor();
await an.getByRole('button', { name: 'Terminé los bloqueos' }).click();
await an.fill('#cand', 'Pinza PZ-1'); await modal(an).getByLabel(/llaves en la caja/).check(); await enviar(an);
await modal(an).getByText(/falta registrar el bloqueo de P1/).waitFor();
await modal(an).getByRole('button', { name: 'Cerrar' }).click();
paso('con ficha obligatoria no se declaran terminados los bloqueos sin todos los puntos');
await an.getByRole('button', { name: 'Registrar bloqueo' }).click();
await an.fill('#pb-cand', 'Pinza PZ-1 en Q1'); await modal(an).getByLabel(/Verifiqué energía cero/).check(); await an.fill('#pb-ver', '0 V entre fases con detector');
await enviar(an); await an.getByText('Bloqueado · energía cero').waitFor();
await an.getByRole('button', { name: 'Terminé los bloqueos' }).click();
await an.fill('#cand', 'Pinza PZ-1'); await modal(an).getByLabel(/llaves en la caja/).check(); await enviar(an);
await an.getByText(/se avisó a prevención y a los ejecutores/).waitFor();
await shot(an, '90-bloqueo-por-punto-y-candado'); paso('la técnica eléctrica de turno bloquea el punto eléctrico con energía cero y deja las llaves en la caja');
await an.context().close();

// Cada ejecutor pone su candado personal en las argollas de la caja.
await ma.reload(); await ma.getByRole('button', { name: 'Poner mi candado personal' }).click();
await ma.fill('#cp-cand', 'Candado azul MD-03'); await enviar(ma); await ma.getByText('Candado azul MD-03').waitFor();
const to = await sesion('tecnico2', 'Tecnico-2026', 'Tecnico-2027');
await to.goto(url); await to.getByRole('button', { name: 'Poner mi candado personal' }).click();
await to.fill('#cp-cand', 'Candado verde TV-11'); await enviar(to); await to.getByText('Candado verde TV-11').waitFor();
paso('cada ejecutor registra su propio candado');
await to.context().close();

// Prevención no firma sin el candado del supervisor (primero en poner); el supervisor lo pone y prevención firma.
const pv = await sesion('prevencion1', 'Prevencion-2027');
await pv.goto(url); await pv.getByText('Candado verde TV-11').waitFor();
await pv.getByText(/Falta el candado del supervisor/).waitFor();
await pv.getByRole('button', { name: 'Firmar permiso LOTO' }).click();
await modal(pv).getByLabel(/Revisé en terreno/).check(); await pv.fill('#cred', 'Prevencion-2027'); await enviar(pv);
await modal(pv).getByText(/candado del supervisor/).waitFor();
await modal(pv).getByRole('button', { name: 'Cerrar' }).click();
paso('sin el candado del supervisor en la caja prevención no puede firmar');
await sp.goto(url); await sp.getByRole('button', { name: 'Poner candado de supervisor' }).click();
await sp.fill('#cs-cand', 'Candado supervisor S-01'); await enviar(sp); await sp.getByText('Candado supervisor S-01').waitFor();
await shot(sp, '89-candado-supervisor'); paso('el supervisor eléctrico pone su candado en las argollas de la caja');
await pv.reload(); await pv.getByRole('button', { name: 'Firmar permiso LOTO' }).click();
await modal(pv).getByLabel(/Revisé en terreno/).check(); await pv.fill('#cred', 'Prevencion-2027'); await enviar(pv);
await pv.getByText(/Permiso LOTO firmado/).waitFor();
paso('prevención firma viendo puntos, candados personales y el del supervisor');

// Marcela no puede cerrar el trabajo mientras Tomás tenga su candado puesto.
await ma.reload(); await ma.getByRole('button', { name: 'Trabajo finalizado' }).click();
await ma.fill('#ot-trab', 'Rodamientos reemplazados'); await modal(ma).getByLabel(/Retiré mi candado personal/).check(); await ma.fill('#cred', 'Tecnico-2027'); await enviar(ma);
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
await ma.fill('#ot-trab', 'Rodamientos reemplazados'); await modal(ma).getByLabel(/Retiré mi candado personal/).check(); await ma.fill('#cred', 'Tecnico-2027'); await enviar(ma);
await ma.getByText(/Orden ejecutada/).waitFor();
await ma.reload(); await ma.getByText(/Retirado por su dueño/).first().waitFor();
paso('la ejecutora cierra el trabajo y su candado queda retirado por ella');
// Último en sacar: el supervisor retira su candado y el permiso se cierra.
await sp.goto(url); await sp.getByText(/el supervisor retira su candado/).waitFor();
await sp.getByRole('button', { name: 'Retiré mi candado' }).click();
await modal(sp).getByLabel(/Retiré mi candado personal de la caja/).check(); await sp.fill('#cred', 'Supervisor-2027'); await enviar(sp);
await modal(sp).waitFor({ state: 'detached' }); await sp.reload(); await sp.getByText('LOTO_RETIRO_DECLARADO').waitFor();
await shot(sp, '93-orden-cerrada-candados'); paso('el supervisor retira su candado al final y el permiso queda cerrado');

// Carta Gantt v0.17.0: cada trabajo lleva su propio bloqueo y su propia caja departamental (Luis Sibada, 2026-12-19).
const progs = await (await sp.request.get(B + '/api/programas')).json();
const prog = progs.find((p) => p.titulo === 'Detención H2-H3');
if (!prog) throw new Error('falta el programa del recorrido de etapa 4');
const maqs = await (await sp.request.get(B + '/api/maquinas')).json();
const h2 = maqs.find((m) => m.nombre === 'Hartmann 2');
const hoy = (await (await sp.request.get(`${B}/api/programas/${prog.id}`)).json()).fecha;
const tecsH2 = await (await sp.request.get(`${B}/api/maquinas/${h2.id}/tecnicos`)).json();
const idH2 = (ap) => tecsH2.find((t) => t.apellidos === ap).id;
for (const [titulo, resp] of [['Cambio de cuchillos del moldeador', 'Díaz'], ['Revisión de reductor del stacker', 'Vera']]) {
  const ro = await sp.request.post(`${B}/api/ordenes`, { data: { maquina_id: h2.id, titulo, fecha_programada: hoy, duracion_estimada_min: 60, requiere_loto: true,
    responsable_id: idH2(resp), programa_id: prog.id }, headers: { 'X-SIGI': '1' } });
  if (!ro.ok()) throw new Error(`orden: ${await ro.text()}`);
}
await sp.goto(`${B}/app/programas/${prog.id}`);
if (await sp.getByRole('button', { name: 'Bloqueo grupal LOTO' }).count()) throw new Error('ya no debe existir el bloqueo grupal');
await sp.getByRole('button', { name: 'Pedir bloqueos por trabajo' }).click();
await modal(sp).getByLabel(/Cambio de cuchillos del moldeador/).check(); await modal(sp).getByLabel(/Revisión de reductor del stacker/).check();
await shot(sp, '94-bloqueos-por-trabajo-dialogo');
await enviar(sp); await modal(sp).getByText(/uno por trabajo/).first().waitFor(); await modal(sp).locator('button.btn:not(.secundario)', { hasText: 'Cerrar' }).click();
await sp.getByText('Bloqueos LOTO de los trabajos').waitFor();
paso('el supervisor pide los bloqueos de dos trabajos de la carta Gantt: un permiso LOTO por trabajo');
const grupo = (await (await sp.request.get(`${B}/api/programas/${prog.id}`)).json());
const og = grupo.ordenes.filter((o) => /cuchillos|reductor/.test(o.titulo));
const cuchillos = og.find((k) => /cuchillos/.test(k.titulo)); const reductor = og.find((k) => /reductor/.test(k.titulo));
const an2 = await sesion('tecnico1', 'Tecnico-2027');
for (const [o, cand, caja] of [[cuchillos, 'C-21 tablero moldeador', 'Caja 1 · moldeador'], [reductor, 'C-31 tablero stacker', 'Caja 2 · stacker']]) {
  await an2.goto(`${B}/app/ordenes/${o.id}`);
  await an2.getByRole('button', { name: 'Terminé los bloqueos' }).click();
  await an2.fill('#cand', cand); await an2.fill('#caja-dep', caja); await modal(an2).getByLabel(/llaves en la caja/).check(); await enviar(an2);
  await an2.getByText(/se avisó a prevención y a los ejecutores/).waitFor();
}
await an2.context().close();
paso('la técnica de turno bloquea cada trabajo por separado y anota su caja departamental');
// Cada ejecutor pone su candado solo en la caja de SU trabajo; el supervisor pone el suyo en cada caja.
for (const [u, c, o] of [[ma, 'Candado azul MD-03', cuchillos], [await sesion('tecnico2', 'Tecnico-2027'), 'Candado verde TV-11', reductor]]) {
  await u.goto(`${B}/app/ordenes/${o.id}`); await u.getByRole('button', { name: 'Poner mi candado personal' }).click();
  await u.fill('#cp-cand', c); await enviar(u); await u.getByText(c).first().waitFor();
}
for (const [o, c] of [[cuchillos, 'Candado supervisor S-01'], [reductor, 'Candado supervisor S-02']]) {
  await sp.goto(`${B}/app/ordenes/${o.id}`); await sp.getByRole('button', { name: 'Poner candado de supervisor' }).click();
  await sp.fill('#cs-cand', c); await enviar(sp); await sp.getByText(c).waitFor();
}
await sp.getByText('Candados en la caja departamental · Caja 2 · stacker').waitFor();
await shot(sp, '96-caja-de-cada-trabajo');
// Prevención firma el trabajo de los cuchillos: solo ese inicia; el del reductor sigue esperando su firma.
await pv.goto(`${B}/app/ordenes/${cuchillos.id}`); await pv.getByRole('button', { name: 'Firmar permiso LOTO' }).click();
await modal(pv).getByLabel(/Revisé en terreno/).check(); await pv.fill('#cred', 'Prevencion-2027'); await enviar(pv);
await pv.getByText(/Permiso LOTO firmado/).waitFor();
const est = Object.fromEntries((await (await sp.request.get(`${B}/api/programas/${prog.id}`)).json()).ordenes.filter((o) => /cuchillos|reductor/.test(o.titulo)).map((o) => [o.titulo, o.estado]));
if (est['Cambio de cuchillos del moldeador'] !== 'EN_EJECUCION' || est['Revisión de reductor del stacker'] !== 'ESPERA_BLOQUEO') throw new Error(`cada trabajo inicia con su propia firma: ${JSON.stringify(est)}`);
await sp.goto(`${B}/app/programas/${prog.id}`); await sp.getByText('Firmado: trabajo en ejecución').waitFor(); await sp.getByText('Esperando candados y firma').waitFor();
await shot(sp, '95-bloqueos-por-trabajo-programa'); paso('cada firma de prevención deja en ejecución solo su trabajo; el otro sigue esperando la suya');
console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
