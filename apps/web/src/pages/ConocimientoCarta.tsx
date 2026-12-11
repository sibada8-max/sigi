import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';

interface Dato {
  id: string; tipo: 'TAREA' | 'EQUIPO' | 'PERSONA'; contexto: string; clave: string; veces: number; maquina: string | null; usuario: string | null;
  aprendido_por: string; aprendido_en: string; actualizado_en: string;
}
const TIPO = { TAREA: 'Tarea', EQUIPO: 'Equipo', PERSONA: 'Nombre en la carta' } as const;

/**
 * Lo que SIGI aprendió de las cartas Gantt confirmadas: qué máquina corresponde a tareas y equipos que la carta no indica,
 * y a qué usuario corresponde cada nombre. Si algo quedó mal, se olvida (no se borra: queda en la auditoría).
 */
export function ConocimientoCarta() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['carta-conocimiento'], queryFn: () => api.get<Dato[]>('/programas/conocimiento') });
  const olvidar = useMutation({
    mutationFn: (id: string) => api.post(`/programas/conocimiento/${id}/olvidar`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['carta-conocimiento'] }),
  });
  return (
    <div>
      <p><Link to="/app/programas/importar">← Importar carta Gantt</Link></p>
      <h1>Lo que SIGI aprendió de las cartas Gantt</h1>
      <p style={{ color: 'var(--gris-3)' }}>Cuando la carta no dice en qué máquina va un trabajo, o escribe un nombre que SIGI no reconoce, el supervisor lo elige una vez al confirmar
        y SIGI lo recuerda para las cartas siguientes de las mismas máquinas. Las sugerencias por <b>equipo</b> siempre quedan marcadas para revisión.
        Si algo está mal, use "Olvidar".</p>
      <MensajeError error={q.error ?? olvidar.error} />
      {q.isLoading ? <Cargando /> : (
        <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
          <thead><tr><th>Tipo</th><th>En la carta</th><th>Cartas de</th><th>SIGI usa</th><th>Veces</th><th>Enseñado por</th><th /></tr></thead>
          <tbody>
            {q.data?.length === 0 && <tr><td colSpan={7} className="vacio">Todavía no hay nada aprendido. Se aprende al confirmar una carta Gantt.</td></tr>}
            {q.data?.map((d) => (
              <tr key={d.id}>
                <td>{TIPO[d.tipo]}</td>
                <td>{d.tipo === 'TAREA' ? <>{d.clave.split('|')[1]}<div style={{ fontSize: '0.75rem', color: 'var(--gris-3)' }}>{d.clave.split('|')[0] || 'sin equipo'}</div></> : d.clave}</td>
                <td>{d.contexto || '—'}</td>
                <td><b>{d.maquina ?? d.usuario}</b></td>
                <td>{d.veces}</td>
                <td>{d.aprendido_por}<div style={{ fontSize: '0.75rem', color: 'var(--gris-3)' }}>{new Date(d.actualizado_en).toLocaleString('es-CL')}</div></td>
                <td><button className="btn secundario" disabled={olvidar.isPending} onClick={() => olvidar.mutate(d.id)}>Olvidar</button></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
