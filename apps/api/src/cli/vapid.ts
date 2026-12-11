import * as webpush from 'web-push';

/** Genera el par de claves VAPID para notificaciones push. Copie las líneas en el archivo .env del servidor. */
const k = webpush.generateVAPIDKeys();
console.log('# Claves para notificaciones push (Web Push). Guárdelas en .env y no las comparta.');
console.log(`VAPID_PUBLICA=${k.publicKey}`);
console.log(`VAPID_PRIVADA=${k.privateKey}`);
console.log('VAPID_CONTACTO=mailto:correo-de-mantenimiento@su-empresa.cl');
