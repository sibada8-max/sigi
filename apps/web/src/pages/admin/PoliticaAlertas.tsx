import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../../lib/api';
import { Cargando, MensajeError } from '../../components/ui';
import { ConfiguracionLoto } from '../Loto';

interface Politica { prioridad: keyof typeof NOMBRES_PRIORIDAD; repetir_seg: number; escalar_seg: number; max_repeticiones: number; actualizado_en: string }

/** Política de alertas (6.2 y 14): cada cuánto se repite una alerta no reconocida y cuándo se escala al supervisor. */
export function PoliticaAlertas() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['politica-alertas'], queryFn: () => api.get<Politica[]>('/admin/politica-alertas') });
  const [filas, setFilas] = useState<Politica[]>([]);
  const [ok, setOk] = useState(false);
  useEffect(() => { if (q.data) setFilas(q.data); }, [q.data]);
  const guardar = useMutation({
    mutationFn: () => api.put('/admin/politica-alertas', { politicas: filas.map(({ prioridad, repetir_seg, escalar_seg, max_repeticiones }) => ({ prioridad, repetir_seg, escalar_seg, max_repeticiones })) }),
    onSuccess: () => { setOk(true); void qc.invalidateQueries({ queryKey: ['politica-alertas'] }); },
  });
  if (q.isLoading) return <Cargando />;
  const cambiar = (i: number, k: 'repetir_seg' | 'escalar_seg' | 'max_repeticiones', v: string) => { setOk(false); setFilas(filas.map((f, j) => (j === i ? { ...f, [k]: Number(v) } : f))); };
  return (
    <div>
      <h1>Política de alertas</h1>
      <p>Una alerta de falla suena y se repite hasta que un técnico la reconoce. Si nadie la reconoce en el tiempo indicado, se escala al supervisor y queda registrado.</p>
      <MensajeError error={q.error ?? guardar.error} />
      {ok && <div className="alerta ok">Política guardada.</div>}
      <form className="tarjeta tabla-caja" onSubmit={(e) => { e.preventDefault(); guardar.mutate(); }}>
        <table>
          <thead><tr><th>Prioridad</th><th>Repetir cada (segundos)</th><th>Escalar al supervisor tras (segundos)</th><th>Máximo de repeticiones</th><th>Última modificación</th></tr></thead>
          <tbody>{filas.map((f, i) => (
            <tr key={f.prioridad}>
              <td><b>{NOMBRES_PRIORIDAD[f.prioridad]}</b></td>
              <td><input type="number" min={10} max={3600} required aria-label={`Repetir ${f.prioridad}`} value={f.repetir_seg} onChange={(e) => cambiar(i, 'repetir_seg', e.target.value)} /></td>
              <td><input type="number" min={30} max={86400} required aria-label={`Escalar ${f.prioridad}`} value={f.escalar_seg} onChange={(e) => cambiar(i, 'escalar_seg', e.target.value)} />
                <small style={{ color: 'var(--gris-3)' }}> {Math.round(f.escalar_seg / 60 * 10) / 10} min</small></td>
              <td><input type="number" min={1} max={200} required aria-label={`Máximo ${f.prioridad}`} value={f.max_repeticiones} onChange={(e) => cambiar(i, 'max_repeticiones', e.target.value)} /></td>
              <td style={{ fontSize: '0.85rem' }}>{fechaHora(f.actualizado_en)}</td>
            </tr>
          ))}</tbody>
        </table>
        <button className="btn" type="submit" disabled={guardar.isPending} style={{ marginTop: 12 }}>Guardar política</button>
      </form>
      <ConfiguracionLoto />
    </div>
  );
}
