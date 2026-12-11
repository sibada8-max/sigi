import { api } from './api';

/** Push del navegador (Web Push con claves VAPID). Requiere HTTPS, salvo en localhost. */
export function pushSoportado() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function claveABytes(base64: string) {
  const relleno = '='.repeat((4 - (base64.length % 4)) % 4);
  const b = atob((base64 + relleno).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export async function suscripcionActual(): Promise<PushSubscription | null> {
  if (!pushSoportado()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export async function activarPush(): Promise<void> {
  const { clave } = await api.get<{ clave: string | null }>('/notificaciones/push/clave');
  if (!clave) throw new Error('El servidor aún no tiene configuradas las claves de notificaciones push (VAPID). Pida al administrador que las genere.');
  const permiso = await Notification.requestPermission();
  if (permiso !== 'granted') throw new Error('El navegador no autorizó las notificaciones. Habilítelas en la configuración del sitio.');
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claveABytes(clave) });
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await api.post('/notificaciones/push/suscripcion', { endpoint: j.endpoint, keys: j.keys });
}

export async function desactivarPush(): Promise<void> {
  const sub = await suscripcionActual();
  if (!sub) return;
  await api.post('/notificaciones/push/baja', { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
