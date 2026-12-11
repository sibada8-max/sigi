// Etapa 5 (parte 1): prevención publica matriz y procedimiento; el supervisor los asocia a una orden con ejecutores;
// la ejecutora recibe el aviso y ve el trabajo con su matriz y procedimiento.
// Ejecutar después de recorrido-etapa4.mjs y recorrido-carta-gantt.mjs. Uso: cd e2e && node recorrido-prevencion.mjs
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

// Prevención crea y publica una matriz de riesgo.
const pv = await sesion('prevencion1', 'Prevencion-2027');
await pv.click('nav >> text=Prevención de riesgos'); await pv.getByRole('heading', { name: 'Prevención de riesgos' }).waitFor();
await pv.getByRole('button', { name: 'Nueva matriz de riesgo' }).click();
await pv.locator('#mr-tit').waitFor();
await pv.fill('#mr-tit', 'Intervención eléctrica en tableros de máquina'); await pv.fill('#mr-act', 'Mantención de tableros y motores');
await pv.getByRole('button', { name: 'Agregar peligro' }).click();
await pv.fill('#pe-0', 'Contacto con energía eléctrica'); await pv.fill('#ri-0', 'Electrocución');
await pv.selectOption('#pr-0', '3'); await pv.selectOption('#co-0', '5');
await pv.fill('#ct-0', 'Bloqueo LOTO, verificación de energía cero, guantes dieléctricos');
await pv.getByRole('button', { name: 'Agregar peligro' }).click();
await pv.fill('#pe-1', 'Partes móviles'); await pv.fill('#ri-1', 'Atrapamiento'); await pv.selectOption('#pr-1', '2'); await pv.selectOption('#co-1', '4');
await pv.fill('#ct-1', 'Bloqueo de energía mecánica y neumática antes de intervenir');
await pv.getByText('15 · Crítico').waitFor();
await pv.getByRole('button', { name: 'Guardar y publicar' }).click();
await pv.locator('.modal').getByRole('button', { name: 'Publicar' }).click();
await pv.getByText('Versión publicada: ahora es la vigente.').waitFor();
await shot(pv, '80-matriz-publicada'); paso('prevención publica una matriz de riesgo (nivel crítico calculado)');

// Prevención crea y publica un procedimiento con secuencia y la matriz asociada.
await pv.click('nav >> text=Prevención de riesgos'); await pv.getByRole('button', { name: 'Procedimientos de trabajo' }).click();
await pv.getByRole('button', { name: 'Nuevo procedimiento' }).click();
await pv.locator('#pt-nombre_actividad').waitFor();
await pv.fill('#pt-nombre_actividad', 'Revisión de tablero eléctrico');
await pv.fill('#pt-epp', 'Guantes dieléctricos, lentes, casco, zapatos de seguridad');
await pv.fill('#pt-secuencia', 'Coordinar con producción la detención\nAplicar bloqueo LOTO y verificar energía cero\nReapretar bornes y medir aislación\nRetirar herramientas y candados');
await pv.locator('#pt-matriz option', { hasText: 'Intervención eléctrica' }).waitFor({ state: 'attached' });
await pv.selectOption('#pt-matriz', { label: (await pv.locator('#pt-matriz option', { hasText: 'Intervención eléctrica' }).textContent()) });
await pv.getByRole('button', { name: 'Guardar y publicar' }).click();
await pv.locator('.modal').getByRole('button', { name: 'Publicar' }).click();
await pv.getByText('Versión publicada: ahora es la vigente.').waitFor();
await shot(pv, '81-procedimiento-publicado'); paso('prevención publica el procedimiento de trabajo');
// Prevención registra la ficha de energías y un punto de aislamiento de Hartmann 1.
await pv.click('nav >> text=Máquinas'); await pv.getByRole('link', { name: 'Hartmann 1' }).first().click();
await pv.getByText('Seguridad: energías y puntos de aislamiento').waitFor();
await pv.getByRole('button', { name: 'Agregar punto de aislamiento' }).click();
await pv.fill('#pa-descripcion', 'Interruptor principal del tablero de fuerza'); await pv.fill('#pa-ubicacion', 'Sala eléctrica Nave 1, tablero TF-1');
await pv.fill('#pa-dispositivo', 'Interruptor general Q1'); await pv.fill('#pa-instrucciones', 'Abrir Q1, colocar pinza multicandado y candado personal');
await pv.fill('#pa-metodo_verificacion', 'Medir ausencia de tensión con detector y probar partida local');
await pv.locator('.modal button[type=submit]').click(); await pv.locator('.modal').waitFor({ state: 'detached' });
await pv.getByRole('button', { name: 'Editar energías' }).click();
await pv.locator('.modal label', { hasText: 'Eléctrica' }).locator('input').check();
await pv.locator('.modal label', { hasText: 'Neumática' }).locator('input').check();
await pv.locator('.modal label', { hasText: 'Obligatoria' }).locator('input').check();
await pv.locator('.modal button[type=submit]').click(); await pv.locator('.modal').waitFor({ state: 'detached' });
await pv.getByText('Ficha obligatoria en el LOTO').waitFor(); await pv.getByText(/Revisada por prevención/).waitFor();
await shot(pv, '84-ficha-energias-maquina'); paso('prevención registra energías y punto de aislamiento de la máquina');
await pv.context().close();

// El supervisor asocia matriz, procedimiento y la ejecutora a una orden programada.
const sp = await sesion('supervisor1', 'Supervisor-2027');
const ordenes = await (await sp.request.get(B + '/api/ordenes?estado=PROGRAMADA')).json();
let orden = null;
for (const o of ordenes) {
  const t = await (await sp.request.get(`${B}/api/maquinas/${o.maquina_id}/tecnicos`)).json();
  if (t.some((x) => x.apellidos === 'Díaz') && o.responsable_id !== t.find((x) => x.apellidos === 'Díaz').id) { orden = o; break; }
}
if (!orden) throw new Error('no hay una orden programada en una máquina de la técnica administrativa');
await sp.goto(`${B}/app/ordenes/${orden.id}`); await sp.getByText('Seguridad del trabajo').waitFor();
await sp.getByRole('button', { name: 'Matriz y procedimiento' }).click();
await sp.selectOption('#doc-mat', { label: await sp.locator('#doc-mat option', { hasText: 'Intervención eléctrica' }).textContent() });
await sp.selectOption('#doc-proc', { label: await sp.locator('#doc-proc option', { hasText: 'Revisión de tablero' }).textContent() });
await sp.locator('.modal button[type=submit]').click();
await sp.getByText('Matriz y procedimiento actualizados.').waitFor();
await sp.getByRole('button', { name: 'Ejecutores' }).click();
await sp.locator('.modal label', { hasText: 'Marcela Díaz' }).locator('input').check();
await sp.locator('.modal button[type=submit]').click();
await sp.locator('.modal').waitFor({ state: 'detached' });
await sp.getByText('Electrocución').waitFor();
await shot(sp, '82-orden-con-matriz-y-ejecutores'); paso('el supervisor asocia matriz, procedimiento y ejecutora a la orden');
await sp.context().close();

// La ejecutora recibe el aviso y ve su trabajo con la matriz y el procedimiento.
const ta = await sesion('tecnicoadm1', 'Tecnico-2027');
await ta.click('nav >> text=Notificaciones'); await ta.getByText(/Revise la matriz de riesgo y el procedimiento/).first().waitFor();
await ta.click('nav >> text=Preventivo y órdenes'); await ta.locator(`a[href="/app/ordenes/${orden.id}"]`).first().click();
await ta.getByText('Seguridad del trabajo').waitFor(); await ta.getByText('Electrocución').waitFor();
await ta.getByText('Aplicar bloqueo LOTO y verificar energía cero').waitFor();
await shot(ta, '83-ejecutora-ve-matriz-y-procedimiento'); paso('la ejecutora recibe el aviso y ve el trabajo con su matriz y procedimiento');
await ta.context().close();
console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
