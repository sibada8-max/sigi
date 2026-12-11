import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { api } from '../lib/api';
import { MensajeError } from './ui';

interface Acceso { direcciones: { interfaz: string; direccion: string }[]; https: boolean; cookie_segura: boolean; inicio_sesion_por_red_local: boolean }

function Qr({ texto }: { texto: string }) {
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => { void QRCode.toDataURL(texto, { margin: 1, width: 180 }).then(setImg); }, [texto]);
  return img ? <img src={img} alt={`QR para abrir ${texto}`} width={180} height={180} /> : null;
}

/** Cómo abrir e instalar SIGI en un iPhone o un Android (mismo Wi-Fi que el servidor, o la dirección HTTPS de la planta). */
export function AccesoMovil() {
  const q = useQuery({ queryKey: ['acceso-movil'], queryFn: () => api.get<Acceso>('/sistema/acceso-movil') });
  const enEsteEquipo = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const direcciones = enEsteEquipo ? (q.data?.direcciones ?? []).map((d) => d.direccion) : [window.location.origin];
  return (
    <div className="tarjeta">
      <h2>Usar SIGI en el celular</h2>
      <MensajeError error={q.error} />
      {q.data && !q.data.https && q.data.cookie_segura && (
        <div className="alerta aviso">Este servidor exige HTTPS para iniciar sesión (COOKIE_SECURE). Para entrar por el Wi-Fi de la planta, el servidor debe iniciarse con COOKIE_SECURE=false.</div>
      )}
      {direcciones.length === 0 && q.data && <p>Este equipo no está conectado a una red local: conéctelo al Wi-Fi o a la red de la planta.</p>}
      {direcciones.length > 0 && (
        <>
          <p>Conecte el celular al <b>mismo Wi-Fi</b> que este equipo y escanee el código con la cámara, o escriba la dirección en el navegador.</p>
          <div className="acciones" style={{ alignItems: 'flex-start' }}>
            {direcciones.map((d) => <div key={d} style={{ textAlign: 'center' }}><Qr texto={`${d}/login`} /><div className="mono" style={{ fontSize: '0.9rem' }}>{d}</div></div>)}
          </div>
        </>
      )}
      <div className="rejilla-2" style={{ marginTop: 12 }}>
        <div>
          <h3>iPhone (Safari)</h3>
          <ol><li>Abra la dirección en <b>Safari</b>.</li><li>Toque <b>Compartir</b> (cuadro con flecha).</li><li>Elija <b>Agregar a inicio</b> y luego <b>Agregar</b>.</li></ol>
        </div>
        <div>
          <h3>Android (Chrome)</h3>
          <ol><li>Abra la dirección en <b>Chrome</b>.</li><li>Toque el menú <b>⋮</b>.</li><li>Elija <b>Instalar aplicación</b> o <b>Agregar a la pantalla principal</b>.</li></ol>
        </div>
      </div>
      <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)', marginBottom: 0 }}>
        {q.data?.https ? 'Conexión segura (HTTPS): puede activar las notificaciones push en "Notificaciones push".'
          : 'Por el Wi-Fi local (sin HTTPS) SIGI funciona completo en el navegador y avisa con la campana y el sonido mientras está abierto; las notificaciones push con la aplicación cerrada requieren HTTPS.'}
      </p>
    </div>
  );
}
