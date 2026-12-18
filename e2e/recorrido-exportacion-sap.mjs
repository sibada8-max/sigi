// Recorrido de la exportación a SAP PM (v0.10.0) sobre una base con `db:seed -- --planta`.
// El administrador registra los códigos SAP; un técnico atiende fallas con repuestos; el supervisor eléctrico exporta.
// Requiere el servidor con SAP_ACTIVO=true.
// Uso: cd e2e && SIGI_ADMIN=AdminSigi-2026 DATABASE_URL=postgres://... IH06=/ruta/EXPORT.xlsx node recorrido-exportacion-sap.mjs
// (IH06: exportación de ubicaciones técnicas de SAP; sin ella, los códigos se escriben a mano en la ficha)
// (con DATABASE_URL, los usuarios de prueba entran sin el cambio de clave inicial)
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
const DIR = process.env.CAPTURAS ?? './capturas';
mkdirSync(DIR, { recursive: true });
const shot = (p, n) => p.screenshot({ path: `${DIR}/${n}.png`, fullPage: true });
const paso = (t) => console.log('✓', t);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
async function sesion(usuario, clave) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: Number(process.env.ESCALA ?? 1), timezoneId: 'America/Santiago', locale: 'es-CL', acceptDownloads: true });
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
const esp = await api(adm, 'GET', '/admin/especialidades');
const elec = esp.find((e) => e.codigo === 'ELEC');
const sufijo = Date.now().toString(36).slice(-4);

// 1. Códigos SAP: especialidad; máquinas vinculadas desde la exportación IH06 (o a mano en la ficha).
await api(adm, 'PUT', `/admin/especialidades/${elec.id}`, { codigo: elec.codigo, nombre: elec.nombre, sap_puesto_trabajo: 'ELEC01' });
const maquinas = await api(adm, 'GET', '/admin/maquinas');
const maq = (c) => maquinas.find((m) => m.codigo === c);
await adm.goto(B + '/app/admin/maquinas');
if (process.env.IH06) {
  await adm.getByRole('button', { name: 'Vincular con SAP (IH06)' }).click();
  await adm.setInputFiles('#ih06', process.env.IH06);
  await adm.getByText(/ubicaciones técnicas leídas/).waitFor();
  await shot(adm, '114-vincular-ih06');
  const boton = adm.getByRole('button', { name: /^Vincular \d+ máquina/ });
  const texto = await boton.textContent();
  await boton.click();
  await adm.getByText(/máquina\(s\) vinculadas con SAP/).waitFor();
  paso(`IH06: ${texto.trim()} con su ubicación técnica, centro de coste y grupo`);
  // Keyes 2 queda sin código para mostrar el aviso de lo que falta.
  const k2 = maq('KEYES-2');
  await api(adm, 'PUT', `/admin/maquinas/${k2.id}`, { area_id: k2.area_id, codigo: k2.codigo, nombre: k2.nombre, produccion_por_gpm: String(k2.produccion_por_gpm), piezas_por_golpe: k2.piezas_por_golpe, sap_ubicacion_tecnica: '', sap_centro_coste: '', sap_grupo_planificacion: '' });
  await adm.reload();
} else {
  const pl = (await api(adm, 'GET', '/admin/plantas'))[0];
  await api(adm, 'PUT', `/admin/plantas/${pl.id}`, { codigo: pl.codigo, nombre: pl.nombre, direccion: pl.direccion, zona_horaria: pl.zona_horaria, sap_centro: '2501' });
  await adm.getByRole('row', { name: /HARTMANN-1/ }).getByRole('button', { name: 'Editar' }).click();
  await adm.getByLabel('Ubicación técnica SAP').fill('2501-NV1-410');
  await adm.getByRole('button', { name: 'Guardar' }).click();
  paso('admin registra la ubicación técnica SAP de Hartmann 1');
}
await adm.getByRole('row', { name: /HARTMANN-1/ }).getByRole('button', { name: 'Editar' }).click();
await adm.getByLabel('Equipo SAP').fill('10004512');
await shot(adm, '110-codigos-sap-maquina');
await adm.getByRole('button', { name: 'Guardar' }).click();
await adm.getByRole('cell', { name: /2501-NV1-410 · 10004512/ }).waitFor();
paso('ficha de Hartmann 1 con ubicación técnica y equipo SAP');
const rep = await api(adm, 'POST', '/admin/repuestos', { codigo: `CONT-9A-${sufijo}`, nombre: 'Contactor 9A 220V', unidad: 'UN', sap_material: '300012345' });

// 2. Personas: operador, técnico eléctrico (con N° de personal SAP) y supervisor de electrocontrol.
const alc = [{ planta_id: planta.id }];
const usuarios = [[`op.sap${sufijo}`, 'OPERADOR', 'Olga', null, null], [`tec.sap${sufijo}`, 'TECNICO_ELECTRICO', 'Tomás', elec.id, '4521'], [`sup.sap${sufijo}`, 'SUPERVISOR_ELECTRICO', 'Sara', elec.id, null]];
for (const [u, r, n, e, np] of usuarios) {
  await api(adm, 'POST', '/admin/usuarios', { username: u, nombres: n, apellidos: 'Prueba', roles: [rol(r)], alcances: alc, especialidad_id: e, sap_numero_personal: np, password: 'Clave-Segura-123' });
}
console.log(`USUARIOS ${sufijo}`);
if (process.env.DATABASE_URL) execFileSync('psql', [process.env.DATABASE_URL, '-qc', `UPDATE usuario SET debe_cambiar_password = false WHERE username LIKE '%.sap${sufijo}'`]);
paso('operador, técnico (N° personal 4521) y supervisor creados');

// 3. Fallas atendidas: Hartmann 1 y Keyes 2 (sin código SAP), con repuestos; producción confirma la puesta en marcha.
const op = await sesion(`op.sap${sufijo}`, 'Clave-Segura-123');
const tec = await sesion(`tec.sap${sufijo}`, 'Clave-Segura-123');
const tipos = await api(op, 'GET', '/catalogo').then((c) => c.tipos_detencion ?? []);
const tipoElec = tipos.find?.((t) => t.codigo === 'F-ELEC')?.id;
const cred = { password: 'Clave-Segura-123' };
for (const [codigo, desc] of [['HARTMANN-1', 'Motor de la bomba de vacío no arranca'], ['KEYES-2', 'Falla en sensor de posición del molde']]) {
  const m = maq(codigo);
  const f = await api(op, 'POST', '/fallas', { maquina_id: m.id, tipo_detencion_id: tipoElec, descripcion: desc, prioridad: 'ALTA', estado_maquina: 'DETENIDA' });
  const id = f.solicitud.id;
  await api(tec, 'POST', `/solicitudes/${id}/aceptar`, {});
  await api(tec, 'POST', `/solicitudes/${id}/llegada`, { credencial: cred, maquina_id: m.id, confirma_ubicacion: true });
  await new Promise((r) => setTimeout(r, 1500));
  await api(tec, 'POST', `/solicitudes/${id}/finalizar`, { credencial: cred, diagnostico: 'Contactor quemado', causa: 'Desgaste por ciclos', trabajo_realizado: 'Reemplazo de contactor y prueba en vacío',
    estado_final: 'REPARADA', entregar: true, repuestos: [{ repuesto_id: rep.id, cantidad: 1 }, { descripcion: 'Terminal de cobre 6 mm', cantidad: 4, unidad: 'UN' }] });
  await api(op, 'POST', `/solicitudes/${id}/puesta-en-marcha`, {});
}
paso('dos fallas reparadas, con repuestos, y puesta en marcha confirmada');

// 4. Supervisor: pantalla Exportar a SAP, vista previa, avisos de códigos faltantes y descargas.
const sup = await sesion(`sup.sap${sufijo}`, 'Clave-Segura-123');
await sup.getByRole('link', { name: 'Exportar a SAP' }).click();
await sup.getByRole('heading', { name: 'Exportar a SAP' }).waitFor();
await sup.getByRole('tab', { name: /Avisos \(\d+\)/ }).waitFor();
await sup.getByText(/equipo o ubicación técnica SAP de KEYES-2 \(\d+ filas?\)/).waitFor();
await shot(sup, '111-exportar-sap-avisos');
paso('vista previa: 2 avisos y aviso de que falta el código SAP de Keyes 2');
await sup.getByRole('tab', { name: /Notificaciones/ }).click();
await sup.getByRole('cell', { name: '4521' }).first().waitFor();
await shot(sup, '112-exportar-sap-horas');
await sup.getByRole('tab', { name: /Repuestos/ }).click();
await sup.getByRole('cell', { name: '300012345' }).first().waitFor();
await shot(sup, '113-exportar-sap-repuestos');
paso('horas por técnico con N° de personal y repuestos con material SAP');
const [descarga] = await Promise.all([sup.waitForEvent('download'), sup.getByRole('link', { name: 'Descargar Excel (todas las hojas)' }).click()]);
await descarga.saveAs(`${DIR}/${descarga.suggestedFilename()}`);
paso(`Excel descargado: ${descarga.suggestedFilename()}`);
const [csv] = await Promise.all([sup.waitForEvent('download'), sup.getByRole('link', { name: /CSV avisos/ }).click()]);
await csv.saveAs(`${DIR}/${csv.suggestedFilename()}`);
paso(`CSV descargado: ${csv.suggestedFilename()}`);

// 5. La descarga queda en la auditoría.
await adm.goto(B + '/app/auditoria');
await adm.fill('#f-tipo', 'EXPORTACION_SAP');
await adm.getByRole('cell', { name: 'EXPORTACION_SAP' }).first().waitFor();
paso('cada descarga queda en la bitácora');

await browser.close();
if (errores.length) { console.error('Errores en consola:', errores); process.exit(1); }
console.log('Recorrido de exportación a SAP: OK');
