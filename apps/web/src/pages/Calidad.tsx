import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Catalogo } from '../lib/tipos';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';

interface FilaCalidad {
  id: string; maquina_id: string; maquina: string; nave: string; turno: string | null; operador: string; hora_inicio: string; hora_fin: string | null;
  unidad: string; por_gpm: boolean; producido: string | null; piezas_rechazadas: string | null; causa_rechazo: string | null;
  rechazo_registrado_por: string | null; rechazo_registrado_en: string | null;
}
const hoyLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const miles = (v: string | number | null) => (v == null ? '—' : Math.round(Number(v)).toLocaleString('es-CL'));
const pct = (r: FilaCalidad) => {
  if (r.piezas_rechazadas == null || !Number(r.producido)) return '—';
  return `${((1 - Number(r.piezas_rechazadas) / Number(r.producido)) * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 })}%`;
};

/**
 * Control de calidad (v0.13.0): solo calidad registra el rechazo de cada registro de producción (máquina y turno).
 * Ese rechazo es la calidad del OEE en Supervisión → Indicadores.
 */
export function Calidad() {
  const { puede } = useSesion();
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const [f, setF] = useState({ fecha: hoyLocal(), nave_id: '' });
  const [editando, setEditando] = useState<FilaCalidad | null>(null);
  const [mensaje, setMensaje] = useState('');
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
  const q = useQuery({ queryKey: ['calidad', params.toString()], queryFn: () => api.get<FilaCalidad[]>(`/calidad/registros?${params}`), refetchInterval: 60_000 });
  const registra = puede('calidad.rechazo.registrar');
  return (
    <div>
      <h1>Control de calidad</h1>
      <div className="alerta info">Registre el rechazo de cada máquina y turno cuando el operador cierre su registro. Ese rechazo es la calidad del OEE (bandejas buenas / brutas). Solo control de calidad lo registra.</div>
      {mensaje && <div className="alerta ok">{mensaje}</div>}
      <div className="barra-filtros">
        <div className="campo"><label htmlFor="cal-f">Día del turno</label><input id="cal-f" type="date" max={hoyLocal()} value={f.fecha} onChange={(x) => x.target.value && setF({ ...f, fecha: x.target.value })} /></div>
        <div className="campo"><label htmlFor="cal-n">Nave</label><select id="cal-n" value={f.nave_id} onChange={(x) => setF({ ...f, nave_id: x.target.value })}><option value="">Todas</option>{cat.data?.naves.map((n) => <option key={n.id} value={n.id}>{n.nombre}</option>)}</select></div>
      </div>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : !q.data?.length ? <p className="vacio">Sin registros de producción ese día.</p> : (
        <div className="tarjeta tabla-caja"><table>
          <thead><tr><th>Máquina</th><th>Turno</th><th>Operador</th><th>Horario</th><th>Producido</th><th>Rechazo</th><th>Calidad</th><th>Causa</th><th>Registrado por</th><th></th></tr></thead>
          <tbody>{q.data.map((r) => (
            <tr key={r.id}>
              <td><b>{r.maquina}</b><small style={{ display: 'block', color: 'var(--gris-3)' }}>{r.nave}</small></td>
              <td>{r.turno ?? '—'}</td><td>{r.operador}</td>
              <td className="mono">{fechaHora(r.hora_inicio)}<br />{r.hora_fin ? fechaHora(r.hora_fin) : 'abierto'}</td>
              <td>{r.hora_fin ? `${miles(r.producido)} ${r.unidad}` : 'en curso'}</td>
              <td>{r.piezas_rechazadas == null ? <span className="estado amarillo">Pendiente</span> : miles(r.piezas_rechazadas)}</td>
              <td>{pct(r)}</td><td>{r.causa_rechazo ?? '—'}</td>
              <td>{r.rechazo_registrado_por ? <>{r.rechazo_registrado_por}<small style={{ display: 'block', color: 'var(--gris-3)' }}>{fechaHora(r.rechazo_registrado_en)}</small></> : '—'}</td>
              <td>{registra && r.hora_fin && <button className="btn chico" onClick={() => { setMensaje(''); setEditando(r); }}>{r.piezas_rechazadas == null ? 'Registrar' : 'Corregir'}</button>}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {editando && <DialogoRechazo fila={editando} alCerrar={() => setEditando(null)} alGuardar={(m) => { setEditando(null); setMensaje(m); }} />}
    </div>
  );
}

function DialogoRechazo({ fila, alCerrar, alGuardar }: { fila: FilaCalidad; alCerrar: () => void; alGuardar: (m: string) => void }) {
  const qc = useQueryClient();
  const [rechazo, setRechazo] = useState(fila.piezas_rechazadas == null ? '' : String(Number(fila.piezas_rechazadas)));
  const [causa, setCausa] = useState(fila.causa_rechazo ?? '');
  const guardar = useMutation({
    mutationFn: () => api.post(`/calidad/registros/${fila.id}/rechazo`, { piezas_rechazadas: rechazo, causa_rechazo: causa }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['calidad'] }); alGuardar(`Rechazo de ${fila.maquina}${fila.turno ? ` (${fila.turno})` : ''} registrado: ${miles(rechazo)} ${fila.unidad}.`); },
  });
  const err = erroresDeCampo(guardar.error);
  return (
    <Modal titulo={`Rechazo · ${fila.maquina}${fila.turno ? ` · ${fila.turno}` : ''}`} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); guardar.mutate(); }}>
        {guardar.error && !Object.keys(err).length ? <MensajeError error={guardar.error} /> : null}
        <p>Producido: <b>{miles(fila.producido)} {fila.unidad}</b>{fila.por_gpm ? ' (producción bruta por GPM)' : ''}.</p>
        <div className="campo"><label htmlFor="rc-n">Rechazo ({fila.unidad}) *</label>
          <input id="rc-n" type="number" min="0" step="any" inputMode="decimal" required value={rechazo} onChange={(e) => setRechazo(e.target.value)} />
          {err.piezas_rechazadas && <span className="error">{err.piezas_rechazadas}</span>}</div>
        {rechazo !== '' && Number(rechazo) > 0 && (
          <div className="campo"><label htmlFor="rc-c">Causa del rechazo</label>
            <input id="rc-c" maxLength={300} value={causa} onChange={(e) => setCausa(e.target.value)} placeholder="Ej.: bandejas deformes, humedad, peso fuera de rango" /></div>
        )}
        {fila.piezas_rechazadas != null && <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>La corrección queda registrada con el valor anterior en la auditoría.</p>}
        <div className="acciones">
          <button className="btn" type="submit" disabled={guardar.isPending || rechazo === ''}>Guardar</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}
