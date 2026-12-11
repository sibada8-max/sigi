// Recorrido funcional de la etapa 1 en un navegador real (Chrome). Requiere una base recién sembrada.
// Uso: cd e2e && npm install && ADMIN_PASS=<clave temporal del admin> node recorrido.mjs
import { chromium } from 'playwright-core';
const B = process.env.SIGI_URL ?? 'http://localhost:3000';
const shot = (p, n) => p.screenshot({ path: `./capturas/${n}.png`, fullPage: true });
import { mkdirSync } from 'node:fs';
mkdirSync('./capturas', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const p = await ctx.newPage();
const errores = [];
p.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });
p.on('pageerror', (e) => errores.push(String(e)));
const paso = (t) => console.log('✓', t);

await p.goto(B + '/'); await shot(p, '01-portal'); paso('portal');
await p.getByText('Personal de planta').click();
await p.fill('#l-user', 'admin'); await p.fill('#l-pass', 'mala'); await p.click('button[type=submit]');
await p.getByText('Usuario o contraseña incorrectos').waitFor(); paso('login fallido muestra error');
await p.fill('#l-pass', process.env.ADMIN_PASS); await p.click('button[type=submit]');
await p.getByText('Cambie su contraseña').waitFor(); await shot(p, '02-cambio-obligatorio'); paso('cambio de clave obligatorio');
await p.fill('#p-act', process.env.ADMIN_PASS); await p.fill('#p-new', 'AdminSigi-2026'); await p.fill('#p-rep', 'AdminSigi-2026');
await p.click('button[type=submit]');
await p.getByText('Hola, Administrador').waitFor(); await p.getByText('Hartmann 3').waitFor(); await shot(p, '03-inicio-admin'); paso('inicio admin con máquinas');

// Crear máquina
await p.click('text=Máquinas (ficha)'); await p.getByRole('button', { name: 'Nueva máquina' }).click();
await p.selectOption('#c-area_id', { index: 1 }); await p.fill('#c-codigo', 'PRENSA-1'); await p.fill('#c-nombre', 'Prensa 1');
await p.fill('#c-fabricante', 'Schuler'); await p.click('button:has-text("Guardar")');
await p.getByRole('cell', { name: 'Prensa 1' }).waitFor(); await shot(p, '04-maquinas-admin'); paso('máquina creada desde la UI');
// Duplicado
await p.getByRole('button', { name: 'Nueva máquina' }).click();
await p.selectOption('#c-area_id', { index: 1 }); await p.fill('#c-codigo', 'PRENSA-1'); await p.fill('#c-nombre', 'Dup');
await p.click('button:has-text("Guardar")'); await p.getByText('Ya existe una máquina con ese código').waitFor(); paso('duplicado rechazado');
await p.click('button:has-text("Cancelar")');

// Crear operador con alcance
await p.click('text=Usuarios'); await p.getByRole('button', { name: 'Nuevo usuario' }).click();
await p.fill('#u-username', 'operador1'); await p.fill('#u-nombres', 'Pedro'); await p.fill('#u-apellidos', 'Soto');
await p.fill('#u-password', 'Operador-2026');
await p.getByLabel('Operador de producción').check();
await p.click('text=Agregar alcance');
await shot(p, '05-form-usuario');
await p.click('button:has-text("Guardar")');
await p.getByRole('cell', { name: 'operador1' }).waitFor(); await shot(p, '06-usuarios'); paso('operador creado');

// Perfiles
await p.click('text=Perfiles y permisos'); await p.getByText('Técnico eléctrico').first().waitFor(); await shot(p, '07-perfiles'); paso('perfiles');
// Auditoría
await p.click('text=Auditoría'); await p.getByText('USUARIO_CREADO').first().waitFor(); await shot(p, '08-auditoria'); paso('auditoría muestra eventos');
await p.click('text=Cambios en datos'); await p.getByRole('cell', { name: 'maquina' }).first().waitFor(); paso('auditoría de cambios');
// Ficha
await p.click('text=Máquinas >> nth=0'); await p.click('text=Prensa 1'); await p.getByText('MAQUINA_CREADA').waitFor(); await shot(p, '09-ficha'); paso('ficha con bitácora');

await p.click('text=Cerrar sesión'); await p.getByText('Personal de planta').waitFor(); paso('logout');

// Operador
await p.goto(B + '/login'); await p.fill('#l-user', 'operador1'); await p.fill('#l-pass', 'Operador-2026'); await p.click('button[type=submit]');
await p.getByText('Cambie su contraseña').waitFor();
await p.fill('#p-act', 'Operador-2026'); await p.fill('#p-new', 'Operador-2027'); await p.fill('#p-rep', 'Operador-2027'); await p.click('button[type=submit]');
await p.getByText('Mis máquinas').waitFor(); await shot(p, '10-inicio-operador');
const menuAdmin = await p.locator('nav >> text=Usuarios').count();
if (menuAdmin) throw new Error('El operador ve el menú de administración');
paso('operador sin menú admin');
await p.goto(B + '/app/admin/usuarios'); await p.getByText('No tiene permiso para ver esta sección').waitFor(); paso('operador bloqueado en ruta admin');
// móvil
await p.setViewportSize({ width: 390, height: 800 }); await p.goto(B + '/app'); await p.getByText('Mis máquinas').waitFor(); await shot(p, '11-movil'); paso('vista móvil');

console.log('errores de consola:', errores.length ? errores : 'ninguno');
await browser.close();
