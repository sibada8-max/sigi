import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';
import type { ListaNotificaciones, Notificacion } from '../components/Alertas';

const MOTIVOS: Record<string, string> = {
  ESPECIALIDAD: 'Su especialidad', RESPONSABLE: 'Responsable', ESCALAMIENTO: 'Escalamiento', PARTICIPANTE: 'Participa', SOLICITANTE: 'Usted la reportó', PREVENCION: 'Prevención',
};

/** Vistos estilo WhatsApp: ✓ reconocida (o vista, si es informativa); ✓✓ lista, el trabajo ya terminó. */
function Vistos({ n }: { n: Notificacion }) {
  const pendiente = n.alerta_activa || (n.requiere_reconocimiento && !n.reconocida_en && !n.lista);
  if (pendiente) return null;
  return n.lista
    ? <span className="vistos dobles" title="Lista: el trabajo ya terminó">✓✓</span>
    : <span className="vistos" title="Reconocida: el trabajo sigue en curso">✓</span>;
}

/** Historial de notificaciones del usuario: envío, vista, reconocimiento, repeticiones y push. */
export function Notificaciones() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notificaciones', 'todas'], queryFn: () => api.get<ListaNotificaciones>('/notificaciones') });
  const vistas = useMutation({ mutationFn: () => api.post('/notificaciones/vistas'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notificaciones'] }) });
  const reconocer = useMutation({ mutationFn: (id: string) => api.post(`/notificaciones/${id}/reconocer`), onSettled: () => qc.invalidateQueries({ queryKey: ['notificaciones'] }) });
  const noVistas = q.data?.no_vistas ?? 0;
  // Abrir esta pantalla marca como vistas las notificaciones (no las reconoce: reconocer es una acción explícita).
  useEffect(() => { if (noVistas > 0 && !vistas.isPending) vistas.mutate(); }, [noVistas]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isLoading) return <Cargando />;
  return (
    <div>
      <h1>Notificaciones</h1>
      <p style={{ fontSize: '0.85rem', marginTop: 0 }}>Arriba lo que falta reconocer. Abajo: <span className="vistos">✓</span> reconocida, trabajo en curso · <span className="vistos dobles">✓✓</span> lista, el trabajo terminó.</p>
      <MensajeError error={q.error ?? reconocer.error} />
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Fecha</th><th>Aviso</th><th>Motivo</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          {q.data?.notificaciones.length === 0 && <tr><td colSpan={5} className="vacio">Sin notificaciones</td></tr>}
          {q.data?.notificaciones.map((n) => (
            <tr key={n.id} className={n.alerta_activa || (n.requiere_reconocimiento && !n.reconocida_en && !n.lista) ? undefined : 'notif-atendida'}>
              <td style={{ whiteSpace: 'nowrap' }}>{fechaHora(n.creada_en)} <Vistos n={n} /></td>
              <td><b>{n.titulo}</b><div style={{ fontSize: '0.85rem' }}>{n.cuerpo}</div>
                {n.solicitud_id && <Link to={`/app/solicitudes/${n.solicitud_id}`} style={{ fontSize: '0.85rem' }}>Ver solicitud</Link>}
                {n.orden_id && <Link to={`/app/ordenes/${n.orden_id}`} style={{ fontSize: '0.85rem' }}>Ver orden</Link>}
                {n.permiso_trabajo_id && <> <Link to={`/app/permisos-trabajo/${n.permiso_trabajo_id}`} style={{ fontSize: '0.85rem' }}>Ver permiso de trabajo</Link></>}</td>
              <td>{MOTIVOS[n.motivo] ?? n.motivo}</td>
              <td style={{ fontSize: '0.85rem' }}>
                {n.reconocida_en ? <span className="estado verde">Reconocida {fechaHora(n.reconocida_en)}</span>
                  : n.alerta_activa ? <span className="estado rojo">Alerta activa</span> : n.requiere_reconocimiento ? <span className="estado amarillo">Sin reconocer</span> : <span className="estado gris">Informativa</span>}
                {n.repeticiones > 0 && <div>Repetida {n.repeticiones} vez/veces</div>}
                <div>Push: {n.push_enviado_en ? `enviado ${fechaHora(n.push_enviado_en)}` : 'no enviado'}</div>
              </td>
              <td>{!n.reconocida_en && n.requiere_reconocimiento && (!n.lista || n.alerta_activa) && (
                n.solicitud_id ? <Link className="btn chico" to={`/app/solicitudes/${n.solicitud_id}`}>Atender</Link>
                  : n.orden_id ? <Link className="btn chico" to={`/app/ordenes/${n.orden_id}`}>Atender</Link>
                  : <button className="btn chico" disabled={reconocer.isPending} onClick={() => reconocer.mutate(n.id)}>Reconocer</button>
              )}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </div>
  );
}
