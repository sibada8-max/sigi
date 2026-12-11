// Etapa 5 (parte 4): permisos de trabajo por tipo, autorizados solo por prevención (documento maestro 9.3; decisión 4).
// Ejecutar después de recorrido-loto-candados.mjs (usuarios de las etapas anteriores).
// Uso: cd e2e && node recorrido-permisos-trabajo.mjs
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
const pdf = process.env.GANTT_PDF ?? '/tmp/gantt/g.pdf';

// Prevención ve los tipos configurables.
const pv = await sesion('prevencion1', 'Prevencion-2027');
await pv.click('nav >> text=Permisos de trabajo');
await pv.getByRole('button', { name: 'Tipos de permiso' }).click();
await pv.getByText('Espacio confinado').waitFor();
await shot(pv, '96-tipos-permiso-trabajo'); paso('prevención ve y configura los tipos de permiso (eléctrico, mecánico, caliente, altura, confinado, excavación, otros)');

// El supervisor crea una orden sin LOTO para Marcela (cambio de luminaria en altura sobre Hartmann 1).
const sp = await sesion('supervisor1', 'Supervisor-2027');
const maqs = await (await sp.request.get(B + '/api/maquinas')).json();
const h1 = maqs.find((m) => m.nombre === 'Hartmann 1');
const tecs = await (await sp.request.get(`${B}/api/maquinas/${h1.id}/tecnicos`)).json();
const id = (ap) => tecs.find((t) => t.apellidos === ap).id;
const hoy = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const ro = await sp.request.post(`${B}/api/ordenes`, { data: { maquina_id: h1.id, titulo: 'Cambio de luminarias sobre la moldeadora', fecha_programada: hoy,
  duracion_estimada_min: 90, requiere_loto: false, responsable_id: id('Díaz') }, headers: { 'X-SIGI': '1' } });
if (!ro.ok()) throw new Error(`orden: ${await ro.text()}`);
const orden = await ro.json();
const url = `${B}/app/ordenes/${orden.id}`;

// Marcela solicita el permiso de trabajo en altura desde la orden, sin confirmar todos los requisitos.
const ma = await sesion('tecnicoadm1', 'Tecnico-2027');
await ma.goto(url); await ma.getByRole('heading', { name: 'Permisos de trabajo' }).waitFor();
await ma.getByRole('button', { name: 'Solicitar permiso de trabajo' }).click();
await modal(ma).locator('#pt-tipo').selectOption({ label: 'Trabajo en altura' });
await ma.fill('#pt-desc', 'Cambio de 4 luminarias LED sobre la moldeadora de Hartmann 1'); await ma.fill('#pt-ubi', 'Nave 1, techumbre sobre moldeadora, 7 m');
await modal(ma).getByLabel('Arnés y línea de vida revisados').check(); await modal(ma).getByLabel('Punto de anclaje certificado').check();
await modal(ma).getByLabel('Tomás Vera').check();
await ma.setInputFiles('#pt-doc', pdf); await modal(ma).getByLabel('Qué documento es').fill('Análisis de trabajo seguro firmado');
await shot(ma, '97-solicitar-permiso-trabajo');
await enviar(ma); await modal(ma).waitFor({ state: 'detached' });
await ma.getByText(/no puede iniciar hasta que prevención autorice PTR-/).waitFor();
await ma.getByRole('button', { name: 'Iniciar trabajo' }).click();
await ma.getByText(/permiso de trabajo PTR-.* no está autorizado/).waitFor();
await shot(ma, '98-orden-espera-permiso'); paso('la ejecutora solicita el permiso en altura desde la orden; sin autorización el trabajo no inicia');

// El supervisor ve el permiso pero no puede autorizarlo.
await sp.goto(B + '/app/permisos-trabajo'); await sp.getByText('Cambio de 4 luminarias').first().waitFor();
await sp.locator('tr', { hasText: 'Cambio de 4 luminarias' }).getByRole('link').click();
await sp.getByText('No hay acciones disponibles para usted').waitFor();
paso('el supervisor ve el permiso pero no lo autoriza (solo prevención)');
await sp.context().close();

// Prevención: con requisitos sin confirmar pide corrección.
await pv.getByRole('button', { name: 'Permisos' }).click();
await pv.locator('tr', { hasText: 'Cambio de 4 luminarias' }).getByRole('link').click();
await pv.getByText(/requisito\(s\) sin confirmar/).waitFor();
await pv.getByRole('button', { name: 'Pedir corrección' }).click();
await pv.fill('#pm-mot', 'Confirme la inspección de la plataforma y la delimitación del área inferior'); await enviar(pv);
await pv.getByText('Corrección pedida al solicitante.').waitFor();
paso('prevención revisa la documentación y pide corregir');

// Marcela corrige y reenvía.
await ma.click('nav >> text=Permisos de trabajo');
await ma.locator('tr', { hasText: 'Cambio de 4 luminarias' }).getByRole('link').click();
await ma.getByRole('button', { name: 'Corregir y reenviar' }).click();
await modal(ma).getByText(/Prevención pidió/).waitFor();
for (const r of ['Arnés y línea de vida revisados', 'Punto de anclaje certificado', 'Andamio o plataforma inspeccionado', 'Área inferior delimitada']) await modal(ma).getByLabel(r).check();
await enviar(ma); await modal(ma).waitFor({ state: 'detached' });
await ma.getByText('Por autorizar').first().waitFor();
paso('la ejecutora corrige y reenvía');

// Prevención autoriza con su firma; vigencia según el tipo.
await pv.reload(); await pv.getByRole('button', { name: 'Autorizar permiso' }).click();
await modal(pv).getByLabel(/Revisé la documentación/).check(); await pv.fill('#pf-obs', 'Plataforma revisada en terreno'); await pv.fill('#cred', 'Prevencion-2027'); await enviar(pv);
await pv.getByText(/Permiso autorizado/).waitFor();
await shot(pv, '99-permiso-autorizado'); paso('prevención autoriza con su clave: queda registrada la firma, la hora y la vigencia');

// Marcela inicia el trabajo y al terminar cierra el permiso.
await ma.goto(url); await ma.getByRole('button', { name: 'Iniciar trabajo' }).click(); await ma.getByText('Trabajo iniciado.').waitFor();
await ma.locator('tr', { hasText: 'Cambio de 4 luminarias' }).getByRole('link').click();
await ma.getByRole('button', { name: 'Cerrar permiso' }).click();
await modal(ma).getByLabel(/área quedó normalizada/).check(); await ma.fill('#cred', 'Tecnico-2027'); await enviar(ma);
await ma.getByText('Permiso cerrado.').waitFor(); await ma.getByText('PERMISO_TRABAJO_CERRADO').waitFor();
paso('con el permiso autorizado el trabajo inicia; al terminar la ejecutora cierra el permiso con su clave');
console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
