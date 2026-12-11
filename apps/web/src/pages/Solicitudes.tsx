import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_ESTADO_REPORTE, NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';
import { duracion } from './Produccion';

/** Segundos de espera calculados por el servidor más lo transcurrido desde la consulta (no depende del reloj del equipo). */
function useEspera(actualizadoEn: number) {
  const [, setTic] = useState(0);
  useEffect(() => { const t = setInterval(() => setTic((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  return (segundosServidor: number) => segundosServidor + (Date.now() - actualizadoEn) / 1000;
}

interface Solicitud {
  id: string; codigo: string; prioridad: keyof typeof NOMBRES_PRIORIDAD; estado: string; estado_nombre: string; descripcion: string;
  creada_en: string; cerrada_en: string | null; maquina_id: string; maquina: string; maquina_codigo: string; area: string; ubicacion: string | null;
  tipo: string; falla_codigo: string; estado_maquina: keyof typeof NOMBRES_ESTADO_REPORTE; especialidades: string[];
  creada_por_nombres: string; creada_por_apellidos: string; segundos_desde_reporte: number;
}
const clasePrioridad = (p: string) => (p === 'CRITICA' || p === 'ALTA' ? 'rojo' : p === 'MEDIA' ? 'amarillo' : 'gris');

/** Solicitudes de mantenimiento ordenadas por prioridad y antigüedad (6.1). */
export function Solicitudes() {
  const [estado, setEstado] = useState<'abiertas' | 'cerradas' | 'todas'>('abiertas');
  const q = useQuery({ queryKey: ['solicitudes', estado], queryFn: () => api.get<Solicitud[]>(`/solicitudes?estado=${estado}`), refetchInterval: 15_000 });
  const espera = useEspera(q.dataUpdatedAt);
  return (
    <div>
      <h1>Solicitudes de mantenimiento</h1>
      <div className="alerta info">La atención de solicitudes por el técnico (aceptar, llegar, diagnosticar, reparar) y los avisos sonoros y push se habilitan en la etapa 3. Esta lista se actualiza cada 15 segundos.</div>
      <div className="pestanas">
        {(['abiertas', 'cerradas', 'todas'] as const).map((e) => <button key={e} className={estado === e ? 'activa' : ''} onClick={() => setEstado(e)}>{e[0]!.toUpperCase() + e.slice(1)}</button>)}
      </div>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : (
        <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
          <thead><tr><th>Solicitud</th><th>Prioridad</th><th>Máquina</th><th>Tipo</th><th>Descripción</th><th>Estado</th><th>Espera</th></tr></thead>
          <tbody>
            {q.data!.length === 0 && <tr><td colSpan={7} className="vacio">Sin solicitudes</td></tr>}
            {q.data!.map((s) => (
              <tr key={s.id}>
                <td><Link to={`/app/solicitudes/${s.id}`} className="mono">{s.codigo}</Link><div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{fechaHora(s.creada_en)}</div></td>
                <td><span className={`estado ${clasePrioridad(s.prioridad)}`}>{NOMBRES_PRIORIDAD[s.prioridad]}</span></td>
                <td>{s.maquina}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{s.area}{s.ubicacion ? ` · ${s.ubicacion}` : ''}</div></td>
                <td>{s.tipo}{s.especialidades.length > 0 && <div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{s.especialidades.join(', ')}</div>}</td>
                <td>{s.descripcion}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{NOMBRES_ESTADO_REPORTE[s.estado_maquina]}</div></td>
                <td>{s.estado_nombre}</td>
                <td className="mono">{s.cerrada_en ? '—' : duracion(espera(s.segundos_desde_reporte))}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

interface Detalle extends Omit<Solicitud, 'maquina'> {
  categoria: string; observaciones: string | null; foto_id: string | null; reportado_nombres: string; reportado_apellidos: string;
  detencion_codigo: string | null; detencion_inicio: string | null; detencion_fin: string | null;
  maquina: { nombre: string; codigo: string; planta: string; nave: string; area: string };
  eventos: { id: string; ocurrido_en: string; tipo: string; estado_anterior: string | null; estado_nuevo: string | null; observaciones: string | null; nombres: string | null; apellidos: string | null }[];
}

export function DetalleSolicitud() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['solicitud', id], queryFn: () => api.get<Detalle>(`/solicitudes/${id}`) });
  const espera = useEspera(q.dataUpdatedAt);
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const s = q.data!;
  return (
    <div>
      <div className="cabecera">
        <div><h1 style={{ marginBottom: 2 }}>Solicitud {s.codigo}</h1><span>{s.estado_nombre}</span></div>
        <span className={`estado ${clasePrioridad(s.prioridad)}`}>Prioridad {NOMBRES_PRIORIDAD[s.prioridad]}</span>
      </div>
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Falla {s.falla_codigo}</h2>
          <p><b>{s.tipo}</b> en <Link to={`/app/maquinas/${s.maquina_id}`}>{s.maquina.nombre}</Link> ({s.maquina.planta} · {s.maquina.nave} · {s.maquina.area})</p>
          <p>{s.descripcion}</p>
          {s.observaciones && <p style={{ color: 'var(--gris-3)' }}>{s.observaciones}</p>}
          <p>Estado de la máquina al reportar: {NOMBRES_ESTADO_REPORTE[s.estado_maquina]}</p>
          <p>Reportada por {s.reportado_nombres} {s.reportado_apellidos} el {fechaHora(s.creada_en)}</p>
          {s.foto_id && <img src={`/api/archivos/${s.foto_id}`} alt="Fotografía de la falla" style={{ maxWidth: '100%', borderRadius: 6 }} />}
        </div>
        <div className="tarjeta">
          <h2>Tiempos</h2>
          <p>Espera desde el reporte: <b className="mono">{s.cerrada_en ? '—' : duracion(espera(s.segundos_desde_reporte))}</b></p>
          {s.detencion_codigo && <p>Detención {s.detencion_codigo}: desde {fechaHora(s.detencion_inicio)}{s.detencion_fin ? ` hasta ${fechaHora(s.detencion_fin)}` : ' (en curso)'}</p>}
          <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Los tiempos de respuesta, llegada, diagnóstico y reparación se registran desde la etapa 3.</p>
        </div>
      </div>
      <div className="tarjeta">
        <h2>Línea de tiempo</h2>
        <table><thead><tr><th>Fecha y hora</th><th>Evento</th><th>Estado</th><th>Responsable</th><th>Observaciones</th></tr></thead>
          <tbody>{s.eventos.map((e) => (
            <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td>
              <td>{[e.estado_anterior, e.estado_nuevo].filter(Boolean).join(' → ') || '—'}</td>
              <td>{e.nombres ? `${e.nombres} ${e.apellidos}` : 'sistema'}</td><td>{e.observaciones ?? '—'}</td></tr>
          ))}</tbody></table>
      </div>
    </div>
  );
}
