import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_ESTADO_FINAL, NOMBRES_ESTADO_REPORTE, NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';
import { duracion } from './Produccion';
import { AccionesSolicitud, PasosLoto, type DatosAtencion } from './Atencion';
import { PermisosDelTrabajo } from './PermisosTrabajo';

/** Segundos de espera calculados por el servidor más lo transcurrido desde la consulta (no depende del reloj del equipo). */
export function useEspera(actualizadoEn: number) {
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
      <p style={{ color: 'var(--gris-3)' }}>Ordenadas por prioridad y antigüedad. Se actualiza en tiempo real.</p>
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

interface Detalle extends Omit<Solicitud, 'maquina'>, Omit<DatosAtencion, 'maquina' | 'codigo' | 'estado' | 'maquina_id' | 'cerrada_en' | 'id' | 'prioridad'> {
  categoria: string; observaciones: string | null; foto_id: string | null; reportado_nombres: string; reportado_apellidos: string;
  detencion_codigo: string | null; detencion_inicio: string | null; detencion_fin: string | null;
  maquina: { nombre: string; codigo: string; planta: string; nave: string; area: string; ubicacion: string | null };
  eventos: { id: string; ocurrido_en: string; tipo: string; estado_anterior: string | null; estado_nuevo: string | null; observaciones: string | null; nombres: string | null; apellidos: string | null }[];
  repuestos: { id: string; descripcion: string; cantidad: string; unidad: string; registrado_en: string; nombres: string; apellidos: string }[];
  tiempos: Record<string, number> & { total_solicitud: number; detencion_total: number | null };
  tramos: { id: string; estado: string; nombre: string; fase: string | null; inicio: string; fin: string | null; motivo: string | null; nombres: string | null; apellidos: string | null; segundos: number }[];
  fotos: { archivo_id: string; tecnico_id: string }[];
}

const FASES: [string, string][] = [['NOTIFICACION', 'Notificación'], ['RECONOCIMIENTO', 'Reconocimiento'], ['ASIGNACION', 'Asignación'], ['LLEGADA', 'Llegada'],
  ['DIAGNOSTICO', 'Diagnóstico'], ['REPARACION', 'Reparación'], ['ESPERA', 'Esperas'], ['PUESTA_EN_MARCHA', 'Puesta en marcha']];

export function DetalleSolicitud() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['solicitud', id], queryFn: () => api.get<Detalle>(`/solicitudes/${id}`), refetchInterval: 30_000 });
  const espera = useEspera(q.dataUpdatedAt);
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const s = q.data!;
  const abierto = (seg: number, fin: string | null) => (fin || s.cerrada_en ? seg : espera(seg));
  return (
    <div>
      <div className="cabecera">
        <div><h1 style={{ marginBottom: 2 }}>Solicitud {s.codigo}</h1><span>{s.estado_nombre}</span></div>
        <span className={`estado ${clasePrioridad(s.prioridad)}`}>Prioridad {NOMBRES_PRIORIDAD[s.prioridad]}</span>
      </div>
      <AccionesSolicitud s={s} />
      <PermisosDelTrabajo solicitudId={s.id} maquinaId={s.maquina_id} />
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Falla {s.falla_codigo}</h2>
          <p><b>{s.tipo}</b> en <Link to={`/app/maquinas/${s.maquina_id}`}>{s.maquina.nombre}</Link> ({s.maquina.planta} · {s.maquina.nave} · {s.maquina.area}{s.maquina.ubicacion ? ` · ${s.maquina.ubicacion}` : ''})</p>
          <p>{s.descripcion}</p>
          {s.observaciones && <p style={{ color: 'var(--gris-3)' }}>{s.observaciones}</p>}
          <p>Estado de la máquina al reportar: {NOMBRES_ESTADO_REPORTE[s.estado_maquina]}</p>
          <p>Reportada por {s.reportado_nombres} {s.reportado_apellidos} el {fechaHora(s.creada_en)}</p>
          {s.foto_id && <img src={`/api/archivos/${s.foto_id}`} alt="Fotografía de la falla" style={{ maxWidth: '100%', borderRadius: 6 }} />}
        </div>
        <div className="tarjeta">
          <h2>Tiempos</h2>
          <p>Desde el reporte: <b className="mono">{duracion(abierto(s.segundos_desde_reporte, null))}</b>{s.cerrada_en && <> (cerrada {fechaHora(s.cerrada_en)})</>}</p>
          {s.detencion_codigo && <p>Detención {s.detencion_codigo}: desde {fechaHora(s.detencion_inicio)}{s.detencion_fin ? ` hasta ${fechaHora(s.detencion_fin)}` : ' (en curso)'}</p>}
          <div className="fases">
            {FASES.map(([k, n]) => <div key={k}><span>{n}</span><b className="mono">{duracion(s.tiempos[k] ?? 0)}</b></div>)}
          </div>
          <p style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>Cada tramo se mide con la hora del servidor; las esperas se separan del tiempo de reparación. Se actualiza al recargar.</p>
        </div>
      </div>
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Técnicos</h2>
          {s.intervenciones.length === 0 && <p className="vacio">Aún sin técnico asignado</p>}
          {s.intervenciones.map((i) => (
            <div key={i.id} style={{ marginBottom: 10 }}>
              <b style={i.reemplazada_en ? { textDecoration: 'line-through' } : undefined}>{i.nombres} {i.apellidos}</b> · {i.rol === 'PRINCIPAL' ? 'Responsable' : 'Apoyo'}{i.especialidad ? ` · ${i.especialidad}` : ''}
              {i.reemplazada_en
                ? <div style={{ fontSize: '0.85rem' }}>Aceptó {fechaHora(i.aceptada_en)} · Reemplazado {fechaHora(i.reemplazada_en)} sin llegar a la máquina. Motivo: {i.motivo_reemplazo}</div>
                : <div style={{ fontSize: '0.85rem' }}>Aceptó {fechaHora(i.aceptada_en)} · Llegó {fechaHora(i.llegada_en)} · Finalizó {fechaHora(i.finalizada_en)}</div>}
              {i.finalizada_en && (
                <div style={{ fontSize: '0.85rem' }}>
                  <div><b>Diagnóstico:</b> {i.diagnostico}</div><div><b>Causa:</b> {i.causa}</div><div><b>Trabajo:</b> {i.trabajo_realizado}</div>
                  {i.estado_final && <div><b>Estado final:</b> {NOMBRES_ESTADO_FINAL[i.estado_final as 'REPARADA'] ?? i.estado_final}</div>}
                  {i.observaciones && <div><b>Observaciones:</b> {i.observaciones}</div>}
                </div>
              )}
            </div>
          ))}
          {s.acciones.length > 0 && <>
            <h3>Rechazos, apoyos y derivaciones</h3>
            {s.acciones.map((a) => <div key={a.id} style={{ fontSize: '0.85rem' }}>{fechaHora(a.ocurrido_en)} · {a.tipo === 'RECHAZO' ? 'Rechazo' : a.tipo === 'APOYO' ? 'Pide apoyo' : 'Derivación'} de {a.nombres} {a.apellidos}{a.especialidad ? ` (${a.especialidad})` : ''}: {a.motivo}</div>)}
          </>}
        </div>
        <div className="tarjeta">
          <h2>Permiso LOTO</h2>
          {s.loto.length === 0 ? <p className="vacio">Sin permiso LOTO todavía. Es obligatorio antes de iniciar el trabajo.</p> : s.loto.map((p) => <PasosLoto key={p.id} p={p} />)}
          {s.repuestos.length > 0 && <>
            <h3>Repuestos utilizados</h3>
            <ul>{s.repuestos.map((r) => <li key={r.id}>{Number(r.cantidad)} {r.unidad} · {r.descripcion} ({r.nombres} {r.apellidos})</li>)}</ul>
          </>}
          {s.fotos.length > 0 && <>
            <h3>Fotografías de la intervención</h3>
            <div className="acciones">{s.fotos.map((f) => <a key={f.archivo_id} href={`/api/archivos/${f.archivo_id}`} target="_blank" rel="noreferrer"><img src={`/api/archivos/${f.archivo_id}`} alt="Fotografía de la intervención" style={{ width: 120, borderRadius: 6 }} /></a>)}</div>
          </>}
        </div>
      </div>
      <div className="tarjeta">
        <h2>Tramos de estado</h2>
        <div className="tabla-caja"><table><thead><tr><th>Estado</th><th>Desde</th><th>Hasta</th><th>Duración</th><th>Registró</th><th>Motivo</th></tr></thead>
          <tbody>{s.tramos.map((t) => (
            <tr key={t.id}><td>{t.nombre}</td><td>{fechaHora(t.inicio)}</td><td>{t.fin ? fechaHora(t.fin) : 'en curso'}</td>
              <td className="mono">{duracion(abierto(t.segundos, t.fin))}</td><td>{t.nombres ? `${t.nombres} ${t.apellidos}` : 'sistema'}</td><td>{t.motivo ?? '—'}</td></tr>
          ))}</tbody></table></div>
      </div>
      <div className="tarjeta">
        <h2>Línea de tiempo</h2>
        <div className="tabla-caja"><table><thead><tr><th>Fecha y hora</th><th>Evento</th><th>Estado</th><th>Responsable</th><th>Observaciones</th></tr></thead>
          <tbody>{s.eventos.map((e) => (
            <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td>
              <td>{[e.estado_anterior, e.estado_nuevo].filter(Boolean).join(' → ') || '—'}</td>
              <td>{e.nombres ? `${e.nombres} ${e.apellidos}` : 'sistema'}</td><td>{e.observaciones ?? '—'}</td></tr>
          ))}</tbody></table></div>
      </div>
    </div>
  );
}
