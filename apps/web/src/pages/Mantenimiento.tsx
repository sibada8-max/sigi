import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_ESTADO_FINAL, NOMBRES_ESTADO_REPORTE, NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';
import { duracion } from './Produccion';
import { useEspera } from './Solicitudes';
import { EstadoOrden } from './Ordenes';
import { useSesion } from '../lib/sesion';
import { TecnicosDeTurno, TrabajosACargo } from './HistorialSupervisor';

interface FilaPanel {
  id: string; codigo: string; prioridad: keyof typeof NOMBRES_PRIORIDAD; estado: string; estado_nombre: string; descripcion: string; creada_en: string;
  maquina_id: string; maquina: string; ubicacion: string | null; area: string; tipo: string; estado_maquina: keyof typeof NOMBRES_ESTADO_REPORTE;
  segundos_desde_reporte: number; alerta_pendiente: boolean; pide_apoyo: boolean; rol?: 'PRINCIPAL' | 'APOYO'; llegada_en?: string | null; finalizada_en?: string | null;
}
interface Panel {
  hora_servidor: string; pendientes: FilaPanel[]; mias: FilaPanel[]; apoyo: FilaPanel[];
  historial: { id: string; codigo: string; maquina: string; rol: string; finalizada_en: string; estado_final: string | null; trabajo_realizado: string | null; cerrada_en: string | null }[];
  loto: { id: string; codigo: string; solicitud_id: string; maquina: string; iniciado_en: string; terminado_en: string | null; firmado_en: string | null; rechazado_en: string | null; motivo_rechazo: string | null }[];
  programadas: { id: string; codigo: string; titulo: string; estado: string; fecha_programada: string; requiere_loto: boolean; responsable_id: string | null; maquina: string; dias: number }[];
}

const clase = (p: string) => (p === 'CRITICA' || p === 'ALTA' ? 'rojo' : p === 'MEDIA' ? 'amarillo' : 'gris');

/** Panel principal del técnico (6.1): pendientes de su especialidad, sus intervenciones, pedidos de apoyo, LOTO e historial. */
export function Mantenimiento() {
  const q = useQuery({ queryKey: ['panel-tecnico'], queryFn: () => api.get<Panel>('/mantenimiento/panel'), refetchInterval: 30_000 });
  const espera = useEspera(q.dataUpdatedAt);
  const { puede } = useSesion();
  const supervisor = puede('supervision.panel');
  const [pestana, setPestana] = useState<'trabajo' | 'historial' | 'a-cargo' | 'turno'>('trabajo');
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const p = q.data!;
  const tarjeta = (s: FilaPanel, extra?: string) => (
    <Link key={s.id} to={`/app/solicitudes/${s.id}`} className={`tarjeta tarjeta-maquina ${s.alerta_pendiente ? 'pulso' : ''}`} style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
      <div className="cabecera" style={{ marginBottom: 4 }}>
        <b>{s.maquina}</b><span className={`estado ${clase(s.prioridad)}`}>{NOMBRES_PRIORIDAD[s.prioridad]}</span>
      </div>
      <div style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>{s.area}{s.ubicacion ? ` · ${s.ubicacion}` : ''} · {s.codigo}</div>
      <div><b>{s.tipo}</b>: {s.descripcion}</div>
      <div style={{ fontSize: '0.85rem' }}>{NOMBRES_ESTADO_REPORTE[s.estado_maquina]} · {s.estado_nombre}{extra ? ` · ${extra}` : ''}</div>
      <div style={{ fontSize: '0.85rem' }}>Espera desde el reporte: <b className="mono">{duracion(espera(s.segundos_desde_reporte))}</b> ({fechaHora(s.creada_en)})</div>
      {s.alerta_pendiente && <div className="estado rojo" style={{ marginTop: 6 }}>Alerta sin reconocer</div>}
      <div style={{ marginTop: 8 }}><span className="btn chico">Abrir y atender</span></div>
    </Link>
  );
  return (
    <div>
      <h1>Mantenimiento</h1>
      <div className="pestanas">
        <button className={pestana === 'trabajo' ? 'activa' : ''} onClick={() => setPestana('trabajo')}>Trabajo actual</button>
        <button className={pestana === 'historial' ? 'activa' : ''} onClick={() => setPestana('historial')}>Mi historial</button>
        {supervisor && <button className={pestana === 'a-cargo' ? 'activa' : ''} onClick={() => setPestana('a-cargo')}>Trabajos a mi cargo</button>}
        {supervisor && <button className={pestana === 'turno' ? 'activa' : ''} onClick={() => setPestana('turno')}>Técnicos de turno</button>}
      </div>
      {pestana === 'a-cargo' ? <TrabajosACargo /> : pestana === 'turno' ? <TecnicosDeTurno /> : pestana === 'trabajo' ? (
        <>
          <h2>Mis intervenciones ({p.mias.length})</h2>
          {p.mias.length === 0 ? <p className="vacio">No tiene intervenciones abiertas.</p>
            : <div className="rejilla-maquinas">{p.mias.map((s) => tarjeta(s, s.rol === 'APOYO' ? 'Usted es apoyo' : 'Usted es responsable'))}</div>}
          {p.loto.length > 0 && (
            <>
              <h2>Permisos LOTO de mis trabajos</h2>
              <ul>{p.loto.map((l) => (
                <li key={l.id}><Link to={`/app/solicitudes/${l.solicitud_id}`}>{l.codigo}</Link> · {l.maquina} ·{' '}
                  {l.firmado_en ? `firmado ${fechaHora(l.firmado_en)} (falta declarar retiro al finalizar)` : l.terminado_en ? 'bloqueos terminados, esperando firma de prevención'
                    : l.rechazado_en ? `corrección pedida: ${l.motivo_rechazo}` : 'bloqueos en curso'}</li>
              ))}</ul>
            </>
          )}
          <h2>Pendientes de mi especialidad ({p.pendientes.length})</h2>
          {p.pendientes.length === 0 ? <p className="vacio">No hay solicitudes pendientes.</p> : <div className="rejilla-maquinas">{p.pendientes.map((s) => tarjeta(s))}</div>}
          {p.apoyo.length > 0 && <>
            <h2>Piden apoyo ({p.apoyo.length})</h2>
            <div className="rejilla-maquinas">{p.apoyo.map((s) => tarjeta(s, 'Se pidió apoyo'))}</div>
          </>}
          <h2>Tareas programadas ({p.programadas.length})</h2>
          {p.programadas.length === 0 ? <p className="vacio">Sin órdenes preventivas o programadas para los próximos 7 días.</p> : (
            <div className="rejilla-maquinas">{p.programadas.map((o) => (
              <Link key={o.id} to={`/app/ordenes/${o.id}`} className="tarjeta tarjeta-maquina" style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
                <div className="cabecera" style={{ marginBottom: 4 }}><b>{o.maquina}</b><EstadoOrden o={o} /></div>
                <div>{o.titulo}</div>
                <div style={{ fontSize: '0.85rem' }}>{o.codigo} · {o.fecha_programada}{o.requiere_loto ? ' · Requiere LOTO' : ''}{o.responsable_id ? '' : ' · Sin responsable'}</div>
                <div style={{ marginTop: 8 }}><span className="btn chico">Abrir orden</span></div>
              </Link>
            ))}</div>
          )}
        </>
      ) : (
        <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
          <thead><tr><th>Solicitud</th><th>Máquina</th><th>Rol</th><th>Finalizada</th><th>Estado final</th><th>Trabajo realizado</th><th>Cerrada</th></tr></thead>
          <tbody>
            {p.historial.length === 0 && <tr><td colSpan={7} className="vacio">Sin intervenciones finalizadas</td></tr>}
            {p.historial.map((h) => (
              <tr key={`${h.id}-${h.finalizada_en}`}><td><Link to={`/app/solicitudes/${h.id}`} className="mono">{h.codigo}</Link></td><td>{h.maquina}</td>
                <td>{h.rol === 'PRINCIPAL' ? 'Responsable' : 'Apoyo'}</td><td>{fechaHora(h.finalizada_en)}</td>
                <td>{h.estado_final ? NOMBRES_ESTADO_FINAL[h.estado_final as 'REPARADA'] ?? h.estado_final : '—'}</td><td>{h.trabajo_realizado ?? '—'}</td><td>{fechaHora(h.cerrada_en)}</td></tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
