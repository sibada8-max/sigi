/**
 * Sonido y avisos del sistema para las notificaciones de SIGI.
 *
 * Los navegadores no dejan sonar una página hasta que el usuario la toca al menos una vez, y en el celular
 * suspenden el audio al apagar la pantalla o cambiar de aplicación. Por eso:
 *  - el audio se desbloquea con el primer toque, clic o tecla en cualquier parte de SIGI (no solo con el botón);
 *  - al volver a la pantalla de SIGI se reactiva solo;
 *  - en el PC (localhost o HTTPS) se puede mostrar además el aviso de Windows, que suena aunque SIGI esté minimizado.
 */

export type TipoSonido = 'aviso' | 'alerta' | 'critica';

let ctx: AudioContext | null = null;
const oyentes = new Set<() => void>();
function avisarCambio() { for (const f of oyentes) f(); }

function audio(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  ctx = new Ctor();
  ctx.onstatechange = avisarCambio;
  return ctx;
}

export function sonidoHabilitado() { return !!ctx && ctx.state === 'running'; }

/** Se suscribe a los cambios de estado del audio (para mostrar u ocultar el botón "Activar sonido"). */
export function alCambiarSonido(f: () => void) { oyentes.add(f); return () => { oyentes.delete(f); }; }

export async function habilitarSonido() {
  const c = audio();
  if (!c) return;
  try { await c.resume(); } catch { /* el navegador aún no lo permite: se intentará con el próximo toque */ }
  // Un sonido silencioso corto termina de desbloquear el audio en Safari (iPhone).
  if (c.state === 'running') {
    const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0.0001;
    o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.01);
    localStorage.setItem('sigi-sonido', '1');
  }
  avisarCambio();
}

let preparado = false;
/** Deja el audio listo para desbloquearse con el primer toque y reactivarse al volver a SIGI. Se llama una vez. */
export function prepararSonido() {
  if (preparado) return;
  preparado = true;
  const intentar = () => { if (!sonidoHabilitado()) void habilitarSonido(); };
  for (const ev of ['pointerdown', 'touchend', 'keydown', 'click'] as const) window.addEventListener(ev, intentar, { capture: true, passive: true });
  // Al volver de la pantalla apagada o de otra aplicación el navegador suele dejar el audio suspendido.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ctx && ctx.state !== 'running') void ctx.resume().then(avisarCambio, () => undefined); });
  window.addEventListener('focus', () => { if (ctx && ctx.state !== 'running') void ctx.resume().then(avisarCambio, () => undefined); });
}

function tono(c: AudioContext, inicio: number, frecuencia: number, duracion: number, volumen: number, forma: OscillatorType) {
  const o = c.createOscillator(); const g = c.createGain();
  o.type = forma; o.frequency.value = frecuencia;
  g.gain.setValueAtTime(0.0001, inicio);
  g.gain.exponentialRampToValueAtTime(volumen, inicio + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, inicio + duracion);
  o.connect(g).connect(c.destination); o.start(inicio); o.stop(inicio + duracion + 0.02);
}

/**
 * Hace sonar el aviso. "aviso": dos tonos cortos (notificación común); "alerta": tres pulsos;
 * "critica": seis pulsos fuertes. Vibra en los celulares que lo permiten.
 * Devuelve false si el audio todavía está bloqueado por el navegador.
 */
export function sonar(tipo: TipoSonido): boolean {
  navigator.vibrate?.(tipo === 'critica' ? [400, 150, 400, 150, 400] : tipo === 'alerta' ? [300, 150, 300] : [200, 100, 200]);
  if (!ctx || ctx.state !== 'running') { if (ctx) void ctx.resume().catch(() => undefined); return false; }
  const t0 = ctx.currentTime + 0.02;
  if (tipo === 'aviso') {
    tono(ctx, t0, 988, 0.22, 0.35, 'sine');
    tono(ctx, t0 + 0.24, 1319, 0.4, 0.35, 'sine');
    return true;
  }
  const pulsos = tipo === 'critica' ? 6 : 3;
  for (let i = 0; i < pulsos; i++) tono(ctx, t0 + i * 0.3, i % 2 ? 660 : 880, 0.25, 0.3, 'square');
  return true;
}

// ---------------------------------------------------------------------
// Avisos del sistema (Windows / Android) mientras SIGI está abierto en segundo plano.
// Requieren conexión segura: funcionan en el PC servidor (localhost) y con HTTPS, no por el Wi-Fi con http.
// ---------------------------------------------------------------------

export function avisosSistemaPosibles() { return window.isSecureContext && 'Notification' in window; }
export function avisosSistemaActivos() { return avisosSistemaPosibles() && Notification.permission === 'granted' && localStorage.getItem('sigi-avisos-sistema') !== '0'; }

export async function activarAvisosSistema(): Promise<void> {
  if (!avisosSistemaPosibles()) throw new Error('Este navegador o esta conexión no permiten avisos del sistema (se necesita localhost o HTTPS).');
  const p = await Notification.requestPermission();
  if (p !== 'granted') throw new Error('El navegador no autorizó los avisos. Habilítelos en el candado de la barra de direcciones → Notificaciones → Permitir.');
  localStorage.setItem('sigi-avisos-sistema', '1');
  // El service worker permite abrir la solicitud al tocar el aviso.
  if ('serviceWorker' in navigator) await navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
}
export function desactivarAvisosSistema() { localStorage.setItem('sigi-avisos-sistema', '0'); }

/** Muestra un aviso del sistema (con el sonido de Windows o Android). Usa el service worker si está, para poder abrir SIGI al tocarlo. */
export async function mostrarAvisoSistema(n: { id: string; titulo: string; cuerpo: string; critica: boolean; url: string }) {
  if (!avisosSistemaActivos()) return;
  const opciones: NotificationOptions & { renotify?: boolean; vibrate?: number[] } = {
    body: n.cuerpo, icon: '/icono-192.png', badge: '/icono-192.png', tag: n.id, renotify: true,
    requireInteraction: n.critica, data: { url: n.url },
  };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/') : undefined;
    if (reg) { await reg.showNotification(n.titulo, opciones); return; }
  } catch { /* se intenta sin service worker */ }
  const aviso = new Notification(n.titulo, opciones);
  aviso.onclick = () => { window.focus(); location.assign(n.url); aviso.close(); };
}
