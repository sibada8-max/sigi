// Recorrido funcional de la etapa 3 en Chrome: alerta al técnico, atención completa, permiso LOTO con prevención,
// entrega y puesta en marcha por producción, calendario de turnos y administración.
// Ejecutar después de recorrido.mjs y recorrido-etapa2.mjs sobre la misma base (usa la solicitud crítica de Hartmann 3).
// Uso: cd e2e && node recorrido-etapa3.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
mkdirSync('./capturas', { recursive: true });
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const errores = [];
async function sesion(usuario, clave, nueva) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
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
const api = (p, metodo, ruta, data) => p.request.fetch(B + '/api' + ruta, { method: metodo, data, headers: { 'X-SIGI': '1' } }).then(async (r) => {
  if (!r.ok()) throw new Error(`${metodo} ${ruta}: ${r.status()} ${await r.text()}`); return r.json();
});
const modal = (p) => p.locator('.modal');
const enviar = (p) => p.click('.modal button[type=submit]');

// --- Administración: prevencionista, calendario de turnos, asignación por grupo y política de alertas ---
const adm = await sesion('admin', 'AdminSigi-2026');
const roles = await api(adm, 'GET', '/admin/roles');
const cat = await api(adm, 'GET', '/catalogo');
await api(adm, 'POST', '/admin/usuarios', { username: 'prevencion1', nombres: 'Carla', apellidos: 'Muñoz', password: 'Prevencion-2026',
  roles: [roles.find((r) => r.codigo === 'PREVENCIONISTA').id], alcances: [{ planta_id: cat.plantas[0].id }] });
paso('el administrador crea una prevencionista (perfil con permiso LOTO para otra persona)');
// Este recorrido prueba el flujo con prevención activa: se fija el horario de prevención para que cubra todo el día.
await api(adm, 'PUT', '/loto/configuracion', { autoverificacion_activa: true, prevencion_dias: [1, 2, 3, 4, 5, 6, 7], prevencion_desde: '00:00', prevencion_hasta: '23:59' });

await adm.click('nav >> text=Calendario de turnos'); await adm.getByText('Técnicos de turno').waitFor();
await adm.getByText('Nicolás Pérez').waitFor(); await adm.getByText('Kevin Chacón').waitFor(); await adm.getByText(/Turno vigente ahora/).waitFor();
await shot(adm, '30-calendario-turnos'); paso('calendario rotativo A-D con técnicos de cada turno y turno vigente');
// Cambio puntual en un día (feriado): queda registrado y se puede deshacer.
await adm.locator('table.calendario tbody tr').first().locator('td').nth(24).click();
await adm.selectOption('#ct', ''); await adm.fill('#cm', 'Feriado de prueba'); await enviar(adm);
await adm.getByRole('cell', { name: 'Feriado de prueba' }).waitFor(); await adm.locator('td.cambio').first().waitFor();
await adm.getByRole('button', { name: 'Volver a la rotación' }).click(); await adm.getByText('Sin cambios: rige la rotación.').waitFor();
paso('cambio puntual del calendario registrado y anulado');

await adm.click('nav >> text=Máquinas (ficha)'); await adm.getByRole('button', { name: /Asignar máquinas a nave o área por grupo/ }).click();
await adm.getByText('Prensa 1').waitFor();
await modal(adm).getByLabel(/Prensa 1/).check();
await adm.selectOption('#mv-dest', await adm.locator('#mv-dest option', { hasText: 'Nave 1 · Producción Nave 1' }).first().getAttribute('value'));
await shot(adm, '31-asignar-por-grupo'); await enviar(adm);
await adm.getByText(/1 máquina\(s\) asignadas a Nave 1/).waitFor(); paso('asignación de máquinas a nave por grupo');

await adm.click('nav >> text=Política de alertas'); await adm.getByLabel('Repetir CRITICA').waitFor();
await shot(adm, '32-politica-alertas'); paso('política de repetición y escalamiento editable');
await adm.context().close();

// --- Técnico: alerta en pantalla, panel y atención ---
const tec = await sesion('tecnico1', 'Tecnico-2027');
await tec.locator('.alerta-flotante').waitFor();
await tec.locator('.alerta-flotante').getByText('Hartmann 3').first().waitFor();
await shot(tec, '33-alerta-tecnico'); paso('el técnico recibe la alerta visual con máquina, prioridad y descripción');
await tec.click('nav >> text=Mantenimiento (técnico)'); await tec.getByText('Pendientes de mi especialidad').waitFor();
await tec.getByText('Alerta sin reconocer').first().waitFor();
await shot(tec, '34-panel-tecnico'); paso('panel del técnico con pendientes de su especialidad');
await tec.locator('.rejilla-maquinas a', { hasText: 'Hartmann 3' }).first().click();
const sol = tec.url().split('/').pop();
await tec.getByRole('button', { name: /^Solo aceptar/ }).click(); await tec.getByText('usted es el técnico responsable').waitFor();
await tec.locator('.alerta-flotante').waitFor({ state: 'detached', timeout: 10000 }); // aceptar detiene la alerta
await tec.getByRole('button', { name: 'Voy en camino' }).click(); await tec.getByText('Registrado: en camino.').waitFor();
await tec.getByRole('button', { name: 'Registrar llegada' }).click();
await modal(tec).getByLabel(/Estoy en la máquina/).check();
await tec.fill('#cred', 'mala-clave-1'); await enviar(tec); await modal(tec).locator('.error, .alerta.error').first().waitFor();
await tec.fill('#cred', 'Tecnico-2027'); await enviar(tec); await tec.getByText('Llegada registrada.').waitFor();
paso('aceptar, en camino y llegada con re-identificación (rechaza clave incorrecta)');
await tec.getByRole('button', { name: 'Diagnóstico' }).click(); await tec.getByText('Estado: diagnóstico.').waitFor();
if (await tec.getByRole('button', { name: 'Trabajo en ejecución' }).count()) throw new Error('Sin LOTO firmado no debe ofrecerse iniciar el trabajo');
await tec.getByRole('button', { name: 'Comenzar bloqueos LOTO' }).click();
await tec.fill('#lobs', 'Tablero principal TG-3 y válvula neumática'); await enviar(tec);
await tec.getByText(/Bloqueos LOTO iniciados\. Se avisó a [1-9]/).waitFor();
await tec.getByText(/Trabajo detenido hasta la firma del permiso LOTO/).waitFor();
await shot(tec, '35-loto-iniciado'); paso('el técnico comienza los bloqueos: prevención es avisada de inmediato');

// --- Prevención: aviso, en camino ---
const prev = await sesion('prevencion1', 'Prevencion-2026', 'Prevencion-2027');
await prev.locator('.alerta-flotante').getByText(/Permiso LOTO/).waitFor();
await shot(prev, '36-alerta-prevencion');
await prev.locator('.alerta-flotante').getByRole('button', { name: 'Voy en camino' }).click();
await prev.locator('.alerta-flotante').waitFor({ state: 'detached' });
await prev.click('nav >> text=Permisos LOTO'); await prev.getByText('Bloqueos en curso').first().waitFor(); await prev.getByText(/En camino: Carla Muñoz/).waitFor();
await shot(prev, '37-bandeja-loto'); paso('prevención recibe la alerta al inicio de los bloqueos y confirma que va en camino');

// --- Técnico termina los bloqueos ---
await tec.reload(); await tec.getByRole('button', { name: 'Terminé los bloqueos' }).click();
await tec.fill('#cand', 'C-12, C-13'); await tec.fill('#cand-personal', 'CP-12'); await modal(tec).getByLabel(/caja de bloqueo departamental/).check(); await enviar(tec);
await tec.getByText(/Bloqueos terminados: prevención fue notificada/).waitFor();
if (await tec.getByRole('button', { name: 'Trabajo en ejecución' }).count()) throw new Error('Sin firma no debe iniciarse el trabajo');
paso('el técnico declara candados y llaves en la caja departamental');

// --- Prevención firma en SIGI ---
await prev.goto(B + `/app/solicitudes/${sol}`);
await prev.getByRole('button', { name: 'Firmar permiso LOTO' }).click();
await modal(prev).getByLabel(/Revisé en terreno/).check(); await prev.fill('#fobs', 'Bloqueos verificados en terreno'); await prev.fill('#cred', 'Prevencion-2027');
await shot(prev, '38-firma-loto'); await enviar(prev);
await prev.getByText(/Permiso LOTO firmado: el trabajo puede comenzar/).waitFor();
await prev.getByText('Trabajo en ejecución').first().waitFor();
paso('la prevencionista firma con re-identificación y el trabajo queda en ejecución');
await prev.context().close();

// --- Técnico: aviso de trabajo autorizado, finaliza y entrega ---
await tec.goto(B + '/app/notificaciones'); await tec.getByText(/Trabajo autorizado|autoriz/i).first().waitFor();
await shot(tec, '39-notificaciones-tecnico'); paso('los ejecutores reciben la notificación de inicio del trabajo');
await tec.goto(B + `/app/solicitudes/${sol}`);
await tec.getByRole('button', { name: 'Trabajo finalizado' }).click();
await tec.fill('#fin-diagnostico', 'Contactor principal con contactos fundidos');
await tec.fill('#fin-causa', 'Desgaste por arranques frecuentes');
await tec.fill('#fin-trabajo_realizado', 'Reemplazo del contactor y prueba en vacío');
await modal(tec).getByRole('button', { name: 'Agregar repuesto' }).click();
await modal(tec).getByLabel('Descripción').fill('Contactor 25A'); await modal(tec).getByLabel('Cantidad').fill('1');
await modal(tec).getByLabel(/Retiré mis candados/).check(); await modal(tec).getByLabel(/Entregar la máquina a producción ahora/).uncheck(); await tec.fill('#cred', 'Tecnico-2027');
await shot(tec, '40-finalizar'); await enviar(tec);
await tec.getByText('Reparación terminada. Falta entregar a producción.').waitFor();
await tec.getByRole('button', { name: 'Entregar a producción' }).click(); await tec.fill('#cred', 'Tecnico-2027'); await enviar(tec);
await tec.getByText(/Entregada a producción: se pidió/).waitFor();
paso('finaliza con diagnóstico, causa, repuestos y retiro de candados; entrega a producción');

// --- Producción confirma la puesta en marcha ---
const op = await sesion('operador1', 'Operador-2027');
await op.click('nav >> text=Producción y fallas');
await op.getByRole('button', { name: 'Confirmar puesta en marcha' }).click();
await op.fill('#pobs', 'Produciendo normal'); await enviar(op);
await op.getByText(/Puesta en marcha confirmada\. Solicitud cerrada\. Detención DET-.* terminada/).waitFor();
await shot(op, '41-puesta-en-marcha'); paso('producción confirma la puesta en marcha: se cierra la solicitud y la detención');
await op.context().close();

// --- Trazabilidad final y Mi cuenta ---
await tec.goto(B + `/app/solicitudes/${sol}`); await tec.getByText('Tramos de estado').waitFor();
await tec.getByText('Solicitud cerrada').first().waitFor(); await tec.getByText(/Retiro de candados declarado/).waitFor();
await shot(tec, '42-detalle-trazabilidad'); paso('detalle con tiempos por fase, tramos, LOTO completo y repuestos');
await tec.click('nav >> text=Mi cuenta'); await tec.fill('#pin-pass', 'Tecnico-2027'); await tec.fill('#pin-nuevo', '4815'); await tec.click('button:has-text("Guardar PIN")');
await tec.getByText('PIN guardado.').waitFor(); await tec.getByRole('heading', { name: 'Notificaciones push' }).waitFor();
await shot(tec, '43-mi-cuenta-pin-push'); paso('PIN personal y activación de push en Mi cuenta');
await tec.setViewportSize({ width: 390, height: 844 }); await tec.goto(B + '/app/mantenimiento'); await tec.getByText('Mi historial').waitFor();
await shot(tec, '44-panel-tecnico-movil'); paso('panel del técnico en móvil');
await tec.context().close();

console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
