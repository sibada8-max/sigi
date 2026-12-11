import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, erroresDeCampo } from '../components/ui';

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
