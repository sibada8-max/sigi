import { AccesoMovil } from '../components/AccesoMovil';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, erroresDeCampo } from '../components/ui';
import { activarAvisosSistema, avisosSistemaActivos, avisosSistemaPosibles, desactivarAvisosSistema, habilitarSonido, sonar } from '../lib/sonido';
import { activarPush, desactivarPush, pushSoportado, suscripcionActual } from '../lib/push';

/** PIN personal para identificarse rápido al llegar, finalizar, entregar o firmar LOTO (se exige la contraseña para definirlo). */
function FormularioPin() {
  const { yo, recargar } = useSesion();
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [ok, setOk] = useState(false);
  const m = useMutation({
    mutationFn: () => api.post('/auth/pin', { password, pin }),
    onSuccess: async () => { setOk(true); setPassword(''); setPin(''); await recargar(); },
  });
  const err = erroresDeCampo(m.error);
  return (
    <form onSubmit={(e) => { e.preventDefault(); setOk(false); m.mutate(); }}>
      <p style={{ fontSize: '0.9rem' }}>{yo?.tiene_pin ? 'Ya tiene un PIN definido. Puede reemplazarlo.' : 'Aún no tiene PIN: se le pedirá la contraseña en cada identificación.'}</p>
      {ok && <div className="alerta ok">PIN guardado.</div>}
      {m.error && !err.pin && !err.password ? <MensajeError error={m.error} /> : null}
      <div className="campo"><label htmlFor="pin-pass">Contraseña actual</label>
        <input id="pin-pass" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {err.password && <span className="error">{err.password}</span>}</div>
      <div className="campo"><label htmlFor="pin-nuevo">Nuevo PIN (4 a 8 dígitos)</label>
        <input id="pin-nuevo" type="password" inputMode="numeric" autoComplete="off" required pattern="[0-9]{4,8}" value={pin} onChange={(e) => setPin(e.target.value)} />
        <small style={{ color: 'var(--gris-3)' }}>Sin secuencias ni dígitos repetidos (no 1234 ni 1111).</small>
        {err.pin && <span className="error">{err.pin}</span>}</div>
      <button className="btn" type="submit" disabled={m.isPending}>Guardar PIN</button>
    </form>
  );
}

interface Dispositivo { id: string; agente: string | null; creada_en: string; ultimo_error: string | null }

/** Activación de notificaciones push en este dispositivo y lista de dispositivos suscritos. */
function Push() {
  const qc = useQueryClient();
  const clave = useQuery({ queryKey: ['push-clave'], queryFn: () => api.get<{ clave: string | null }>('/notificaciones/push/clave') });
  const disp = useQuery({ queryKey: ['push-dispositivos'], queryFn: () => api.get<Dispositivo[]>('/notificaciones/push/dispositivos') });
  const sub = useQuery({ queryKey: ['push-sub'], queryFn: async () => !!(await suscripcionActual()) });
  const refrescar = () => { void qc.invalidateQueries({ queryKey: ['push-dispositivos'] }); void qc.invalidateQueries({ queryKey: ['push-sub'] }); };
  const activar = useMutation({ mutationFn: activarPush, onSettled: refrescar });
  const desactivar = useMutation({ mutationFn: desactivarPush, onSettled: refrescar });
  return (
    <div>
      {!window.isSecureContext ? <div className="alerta aviso">Las notificaciones push con la aplicación cerrada requieren una conexión segura (HTTPS). Por el Wi-Fi local, las alertas llegan dentro de SIGI con la campana y el sonido.</div>
        : !pushSoportado() ? <div className="alerta aviso">{/iPhone|iPad/.test(navigator.userAgent) ? 'En iPhone, primero agregue SIGI a la pantalla de inicio (Safari → Compartir → Agregar a inicio) y ábralo desde ese ícono para activar las notificaciones.' : 'Este navegador no admite notificaciones push.'}</div>
        : clave.data && !clave.data.clave ? <div className="alerta error">El servidor no tiene configuradas las claves push (VAPID). Las alertas siguen llegando dentro de SIGI con sonido.</div>
        : (
          <div className="acciones">
            {sub.data ? <><span className="estado verde">Activadas en este dispositivo</span>
              <button className="btn secundario chico" disabled={desactivar.isPending} onClick={() => desactivar.mutate()}>Desactivar</button></>
              : <button className="btn" disabled={activar.isPending} onClick={() => activar.mutate()}>Activar notificaciones en este dispositivo</button>}
          </div>
        )}
      <MensajeError error={activar.error ?? desactivar.error ?? disp.error} />
      {(disp.data?.length ?? 0) > 0 && (
        <ul style={{ fontSize: '0.85rem' }}>{disp.data!.map((d) => <li key={d.id}>{(d.agente ?? 'Dispositivo').slice(0, 80)} · desde {fechaHora(d.creada_en)}{d.ultimo_error ? ` · último error: ${d.ultimo_error}` : ''}</li>)}</ul>
      )}
    </div>
  );
}

/** Prueba del sonido y avisos del sistema mientras SIGI está abierto en este equipo. */
function SonidoYAvisos() {
  const [msg, setMsg] = useState<string | null>(null);
  const [avisos, setAvisos] = useState(avisosSistemaActivos());
  const activar = useMutation({ mutationFn: activarAvisosSistema, onSuccess: () => setAvisos(true) });
  const probar = async (tipo: 'aviso' | 'critica') => {
    await habilitarSonido();
    setMsg(sonar(tipo) ? 'Debería escucharse ahora. Si no suena, suba el volumen del equipo (y en el celular, el volumen multimedia).'
      : 'El navegador todavía no deja sonar SIGI. Toque la pantalla una vez y vuelva a probar.');
  };
  return (
    <div>
      <p style={{ fontSize: '0.9rem' }}>Con SIGI abierto, cada notificación nueva suena y las alertas suenan repetidas hasta que se reconocen. El navegador exige tocar la pantalla una vez cada vez que se abre SIGI: cualquier toque sirve.</p>
      <div className="acciones">
        <button className="btn secundario" onClick={() => void probar('aviso')}>Probar aviso</button>
        <button className="btn secundario" onClick={() => void probar('critica')}>Probar alerta crítica</button>
      </div>
      {msg && <div className="alerta aviso">{msg}</div>}
      <h3 style={{ marginTop: 12 }}>Avisos de Windows o del celular</h3>
      {!avisosSistemaPosibles() ? (
        <p style={{ fontSize: '0.85rem' }}>Por el Wi-Fi con http el celular suena con SIGI abierto en pantalla. Con la pantalla bloqueada o con SIGI cerrado se necesita el servidor con HTTPS.</p>
      ) : avisos ? (
        <div className="acciones"><span className="estado verde">Activos: si SIGI queda minimizado o en otra pestaña, aparece el aviso del sistema con su sonido</span>
          <button className="btn secundario chico" onClick={() => { desactivarAvisosSistema(); setAvisos(false); }}>Desactivar</button></div>
      ) : (
        <div className="acciones"><button className="btn" disabled={activar.isPending} onClick={() => activar.mutate()}>Activar avisos del sistema en este equipo</button></div>
      )}
      <MensajeError error={activar.error} />
    </div>
  );
}

export function FormularioCambioPassword({ alTerminar }: { alTerminar?: () => void }) {
  const { recargar } = useSesion();
  const [actual, setActual] = useState('');
  const [nueva, setNueva] = useState('');
  const [repetir, setRepetir] = useState('');
  const [ok, setOk] = useState(false);
  const cambiar = useMutation({
    mutationFn: () => {
      if (nueva !== repetir) throw new Error('Las contraseñas nuevas no coinciden');
      return api.post('/auth/cambiar-password', { actual, nueva });
    },
    onSuccess: async () => { setOk(true); setActual(''); setNueva(''); setRepetir(''); await recargar(); alTerminar?.(); },
  });
  const err = erroresDeCampo(cambiar.error);
  const enviar = (e: FormEvent) => { e.preventDefault(); setOk(false); cambiar.mutate(); };
  return (
    <form onSubmit={enviar}>
      {ok && <div className="alerta ok">Contraseña actualizada. Se cerraron sus otras sesiones.</div>}
      {cambiar.error && !err.nueva ? <MensajeError error={cambiar.error} /> : null}
      <div className="campo"><label htmlFor="p-act">Contraseña actual</label>
        <input id="p-act" type="password" autoComplete="current-password" required value={actual} onChange={(e) => setActual(e.target.value)} /></div>
      <div className="campo"><label htmlFor="p-new">Nueva contraseña</label>
        <input id="p-new" type="password" autoComplete="new-password" required value={nueva} onChange={(e) => setNueva(e.target.value)} />
        <small style={{ color: 'var(--gris-3)' }}>Mínimo 10 caracteres, con letras y números.</small>
        {err.nueva && <span className="error">{err.nueva}</span>}</div>
      <div className="campo"><label htmlFor="p-rep">Repetir nueva contraseña</label>
        <input id="p-rep" type="password" autoComplete="new-password" required value={repetir} onChange={(e) => setRepetir(e.target.value)} /></div>
      <button className="btn" type="submit" disabled={cambiar.isPending}>Cambiar contraseña</button>
    </form>
  );
}

interface SesionActiva { id: string; creada_en: string; ultima_actividad: string; ip: string | null; user_agent: string | null; actual: boolean }

export function MiCuenta() {
  const { yo } = useSesion();
  const qc = useQueryClient();
  const sesiones = useQuery({ queryKey: ['sesiones'], queryFn: () => api.get<SesionActiva[]>('/auth/sesiones') });
  const revocar = useMutation({ mutationFn: (id: string) => api.delete(`/auth/sesiones/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['sesiones'] }) });
  if (!yo) return null;
  return (
    <div>
      <h1>Mi cuenta</h1>
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Datos</h2>
          <p><b>{yo.nombres} {yo.apellidos}</b> ({yo.username})</p>
          <p>Perfiles: {yo.roles.map((r) => r.nombre).join(', ') || '—'}</p>
          <p>Puesto: {yo.puesto ?? '—'} · Especialidad: {yo.especialidad ?? '—'}</p>
          <p>Alcance: {yo.alcances.length ? yo.alcances.map((a) => [a.planta, a.nave, a.area, a.turno].filter(Boolean).join(' · ')).join(' | ') : 'sin alcance asignado'}</p>
        </div>
        <div className="tarjeta"><h2>Cambiar contraseña</h2><FormularioCambioPassword /></div>
      </div>
      <div className="rejilla">
        <div className="tarjeta"><h2>PIN de identificación</h2><FormularioPin /></div>
        <div className="tarjeta"><h2>Notificaciones push</h2><Push /></div>
      </div>
      <div className="tarjeta"><h2>Sonido de notificaciones</h2><SonidoYAvisos /></div>
      <AccesoMovil />
      <div className="tarjeta">
        <h2>Sesiones abiertas</h2>
        <MensajeError error={sesiones.error ?? revocar.error} />
        {sesiones.isLoading ? <Cargando /> : (
          <div className="tabla-caja"><table>
            <thead><tr><th>Inicio</th><th>Última actividad</th><th>IP</th><th>Dispositivo</th><th></th></tr></thead>
            <tbody>{sesiones.data!.map((s) => (
              <tr key={s.id}><td>{fechaHora(s.creada_en)}</td><td>{fechaHora(s.ultima_actividad)}</td><td className="mono">{s.ip ?? '—'}</td>
                <td style={{ maxWidth: 280, fontSize: '0.8rem' }}>{s.user_agent ?? '—'}</td>
                <td>{s.actual ? <span className="estado verde">Esta sesión</span>
                  : <button className="btn peligro chico" disabled={revocar.isPending} onClick={() => revocar.mutate(s.id)}>Cerrar</button>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
