import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';

interface Pendiente {
  id: string; codigo: string; solicitud_id: string; solicitud_codigo: string; prioridad: keyof typeof NOMBRES_PRIORIDAD; maquina: string; ubicacion: string | null;
  iniciado_en: string; terminado_en: string | null; candados: string | null; en_camino_en: string | null; firmado_en: string | null;
  rechazado_en: string | null; motivo_rechazo: string | null; tecnico: string; en_camino: string | null;
}

/** Bandeja del prevencionista: bloqueos en curso, listos para firmar y trabajos con permiso vigente. */
export function Loto() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['loto-pendientes'], queryFn: () => api.get<Pendiente[]>('/loto/pendientes'), refetchInterval: 30_000 });
  const enCamino = useMutation({
    mutationFn: (solicitudId: string) => api.post(`/solicitudes/${solicitudId}/loto/en-camino`),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['loto-pendientes'] }); void qc.invalidateQueries({ queryKey: ['notificaciones'] }); },
  });
  if (q.isLoading) return <Cargando />;
  const lista = q.data ?? [];
  const porFirmar = lista.filter((p) => !p.firmado_en);
  const vigentes = lista.filter((p) => p.firmado_en);
  return (
    <div>
      <h1>Permisos LOTO</h1>
      <p style={{ color: 'var(--gris-3)' }}>Cada trabajo exige su permiso LOTO. Recibe el aviso cuando el técnico comienza los bloqueos; revise en terreno y firme desde la solicitud.</p>
      <MensajeError error={q.error ?? enCamino.error} />
      <h2>Por revisar y firmar ({porFirmar.length})</h2>
      {porFirmar.length === 0 && <p className="vacio">No hay bloqueos pendientes.</p>}
      <div className="rejilla-maquinas">
        {porFirmar.map((p) => (
          <div key={p.id} className={`tarjeta ${p.terminado_en ? 'pulso' : ''}`}>
            <div className="cabecera" style={{ marginBottom: 4 }}><b>{p.maquina}</b><span className="mono">{p.codigo}</span></div>
            <div style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>{p.ubicacion ?? ''} · Solicitud {p.solicitud_codigo} · prioridad {NOMBRES_PRIORIDAD[p.prioridad].toLowerCase()}</div>
            <div>Técnico: {p.tecnico} · inició {fechaHora(p.iniciado_en)}</div>
            <div>{p.terminado_en ? <span className="estado rojo">Bloqueos terminados: listo para firmar</span> : <span className="estado amarillo">Bloqueos en curso</span>}</div>
            {p.candados && <div>Candados: {p.candados}</div>}
            {p.rechazado_en && !p.terminado_en && <div style={{ fontSize: '0.85rem' }}>Corrección pedida: {p.motivo_rechazo}</div>}
            <div style={{ fontSize: '0.85rem' }}>{p.en_camino_en ? `En camino: ${p.en_camino} (${fechaHora(p.en_camino_en)})` : 'Nadie de prevención confirmó que va en camino'}</div>
            <div className="acciones" style={{ marginTop: 8 }}>
              {!p.en_camino_en && <button className="btn" disabled={enCamino.isPending} onClick={() => enCamino.mutate(p.solicitud_id)}>Voy en camino</button>}
              <Link className="btn secundario" to={`/app/solicitudes/${p.solicitud_id}`}>{p.terminado_en ? 'Revisar y firmar' : 'Ver solicitud'}</Link>
            </div>
          </div>
        ))}
      </div>
      <h2>Trabajos con permiso firmado ({vigentes.length})</h2>
      {vigentes.length === 0 ? <p className="vacio">Ninguno en curso.</p> : (
        <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
          <thead><tr><th>Permiso</th><th>Máquina</th><th>Técnico</th><th>Candados</th><th>Firmado</th></tr></thead>
          <tbody>{vigentes.map((p) => (
            <tr key={p.id}><td><Link to={`/app/solicitudes/${p.solicitud_id}`} className="mono">{p.codigo}</Link></td><td>{p.maquina}</td><td>{p.tecnico}</td><td>{p.candados}</td><td>{fechaHora(p.firmado_en)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}
