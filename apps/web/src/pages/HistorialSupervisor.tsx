import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_ESTADO_FINAL } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';
import { EstadoOrden } from './Ordenes';
import { NOMBRE_ESTADO_TC } from './TrabajosContratistas';

const hoyLocal = (dias = 0) => { const d = new Date(Date.now() + dias * 86400000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const horas = (seg: number) => { const m = Math.round(seg / 60); return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
const TIPO_ORDEN: Record<string, string> = { PREVENTIVA: 'Preventiva', PROGRAMADA: 'Programada', CONTRATISTA: 'Contratista' };

function Rango({ f, setF, children }: { f: { desde: string; hasta: string }; setF: (x: { desde: string; hasta: string }) => void; children?: React.ReactNode }) {
  return (
    <div className="barra-filtros">
      <div className="campo"><label htmlFor="hs-desde">Desde</label>
        <input id="hs-desde" type="date" value={f.desde} max={f.hasta} onChange={(e) => e.target.value && setF({ ...f, desde: e.target.value })} /></div>
      <div className="campo"><label htmlFor="hs-hasta">Hasta</label>
        <input id="hs-hasta" type="date" value={f.hasta} min={f.desde} onChange={(e) => e.target.value && setF({ ...f, hasta: e.target.value })} /></div>
      {children}
    </div>
  );
}

interface Trabajo {
  id: string; codigo: string; tipo: string; titulo: string; estado: string; fecha_programada: string; dias: number; terminado_en: string | null;
  trabajo_realizado: string | null; motivo_cierre: string | null; maquina: string; especialidad: string | null;
  trabajo_contratista_id: string | null; codigo_contratista: string | null; estado_contratista: keyof typeof NOMBRE_ESTADO_TC | null;
  empresa: string | null; responsable_contratista: string | null; responsable: string | null; ejecutada_por: string | null; ejecutores: string | null; a_mi_nombre: boolean;
}

/** Trabajos a cargo del supervisor: órdenes de su especialidad hechas por contratistas o por personal de planta. */
export function TrabajosACargo() {
  const [f, setF] = useState({ desde: hoyLocal(-29), hasta: hoyLocal(), origen: 'todos', estado: 'todos' });
  const q = useQuery({
    queryKey: ['historial-supervisor-trabajos', f],
    queryFn: () => api.get<{ especialidad: string | null; trabajos: Trabajo[] }>(`/mantenimiento/supervisor/trabajos?${new URLSearchParams(f)}`),
  });
  const t = q.data?.trabajos ?? [];
  const contratistas = t.filter((x) => x.tipo === 'CONTRATISTA').length;
  return (
    <div>
      <p style={{ color: 'var(--gris-3)' }}>
        {q.data?.especialidad ? <>Órdenes de su especialidad (<b>{q.data.especialidad}</b>) y las que usted programó o tiene a su cargo, </> : <>Órdenes que usted programó o tiene a su cargo, </>}
        hechas por contratistas o por personal de planta.
      </p>
      <Rango f={f} setF={(x) => setF({ ...f, ...x })}>
        <div className="campo"><label htmlFor="hs-origen">Quién lo hizo</label>
          <select id="hs-origen" value={f.origen} onChange={(e) => setF({ ...f, origen: e.target.value })}>
            <option value="todos">Todos</option><option value="planta">Personal de planta</option><option value="contratista">Contratistas</option>
          </select></div>
        <div className="campo"><label htmlFor="hs-estado">Estado</label>
          <select id="hs-estado" value={f.estado} onChange={(e) => setF({ ...f, estado: e.target.value })}>
            <option value="todos">Todos</option><option value="terminados">Terminados</option><option value="pendientes">Pendientes</option>
          </select></div>
      </Rango>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : (
        <>
          <p><b>{t.length}</b> trabajo(s): {t.length - contratistas} de personal de planta y {contratistas} de contratistas.</p>
          <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
            <thead><tr><th>Orden</th><th>Fecha</th><th>Máquina</th><th>Trabajo</th><th>Hecho por</th><th>Estado</th><th>Terminado</th><th>Trabajo realizado</th></tr></thead>
            <tbody>
              {t.length === 0 && <tr><td colSpan={8} className="vacio">Sin trabajos en el rango elegido</td></tr>}
              {t.map((o) => (
                <tr key={o.id}>
                  <td>{o.trabajo_contratista_id
                    ? <Link to={`/app/contratistas/trabajos/${o.trabajo_contratista_id}`} className="mono">{o.codigo_contratista}</Link>
                    : <Link to={`/app/ordenes/${o.id}`} className="mono">{o.codigo}</Link>}
                    <div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{TIPO_ORDEN[o.tipo] ?? o.tipo}{o.especialidad ? ` · ${o.especialidad}` : ''}{o.a_mi_nombre ? ' · a su nombre' : ''}</div></td>
                  <td>{o.fecha_programada}</td>
                  <td>{o.maquina}</td>
                  <td>{o.titulo}</td>
                  <td>{o.tipo === 'CONTRATISTA'
                    ? <>{o.empresa ?? 'Contratista'}{o.responsable_contratista ? <div style={{ fontSize: '0.8rem' }}>Resp.: {o.responsable_contratista}</div> : null}</>
                    : o.ejecutada_por ?? o.ejecutores ?? o.responsable ?? 'Sin asignar'}</td>
                  <td>{o.estado_contratista
                    ? <span className="estado gris">{NOMBRE_ESTADO_TC[o.estado_contratista] ?? o.estado_contratista}</span>
                    : <EstadoOrden o={o} />}</td>
                  <td>{fechaHora(o.terminado_en)}</td>
                  <td>{o.trabajo_realizado ?? o.motivo_cierre ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}
    </div>
  );
}

interface Intervencion {
  id: string; solicitud_id: string; codigo: string; maquina: string; tipo: string; descripcion: string; rol: string; llegada_en: string | null; finalizada_en: string;
  estado_final: string | null; causa: string | null; trabajo_realizado: string | null; tecnico_id: string; tecnico: string; turno: string | null; segundos_trabajo: number | null;
}
interface RespTurno {
  especialidad: string | null;
  tecnicos: { id: string; nombre: string; turno: string | null }[];
  intervenciones: Intervencion[];
  resumen: { tecnico_id: string; tecnico: string; turno: string | null; intervenciones: number; como_responsable: number; provisorias: number; segundos_trabajo: number }[];
}

/** Trabajos por fallas que realizaron los técnicos de turno de la especialidad del supervisor. */
export function TecnicosDeTurno() {
  const [f, setF] = useState({ desde: hoyLocal(-6), hasta: hoyLocal(), tecnico_id: '' });
  const q = useQuery({
    queryKey: ['historial-supervisor-turno', f],
    queryFn: () => api.get<RespTurno>(`/mantenimiento/supervisor/tecnicos-turno?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`),
  });
  const d = q.data;
  return (
    <div>
      <p style={{ color: 'var(--gris-3)' }}>
        Fallas atendidas y cerradas por los técnicos de turno{d?.especialidad ? <> de <b>{d.especialidad}</b></> : null}.
      </p>
      <Rango f={f} setF={(x) => setF({ ...f, ...x })}>
        <div className="campo"><label htmlFor="hs-tec">Técnico</label>
          <select id="hs-tec" value={f.tecnico_id} onChange={(e) => setF({ ...f, tecnico_id: e.target.value })}>
            <option value="">Todos</option>
            {d?.tecnicos.map((t) => <option key={t.id} value={t.id}>{t.turno ? `Turno ${t.turno} · ` : ''}{t.nombre}</option>)}
          </select></div>
      </Rango>
      <MensajeError error={q.error} />
      {q.isLoading || !d ? (q.isLoading ? <Cargando /> : null) : (
        <>
          <div className="tarjeta tabla-caja" style={{ padding: 0, marginBottom: 16 }}><table>
            <thead><tr><th>Turno</th><th>Técnico</th><th>Intervenciones</th><th>Como responsable</th><th>Provisorias</th><th>Tiempo en máquina</th></tr></thead>
            <tbody>
              {d.resumen.length === 0 && <tr><td colSpan={6} className="vacio">No hay técnicos de turno registrados para su especialidad</td></tr>}
              {d.resumen.map((r) => (
                <tr key={r.tecnico_id}><td>{r.turno ?? '—'}</td><td>{r.tecnico}</td><td>{r.intervenciones}</td><td>{r.como_responsable}</td>
                  <td>{r.provisorias}</td><td>{horas(r.segundos_trabajo)}</td></tr>
              ))}
            </tbody>
          </table></div>
          <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
            <thead><tr><th>Solicitud</th><th>Finalizada</th><th>Turno</th><th>Técnico</th><th>Máquina</th><th>Falla</th><th>Causa</th><th>Trabajo realizado</th><th>Estado final</th><th>Tiempo</th></tr></thead>
            <tbody>
              {d.intervenciones.length === 0 && <tr><td colSpan={10} className="vacio">Sin intervenciones en el rango elegido</td></tr>}
              {d.intervenciones.map((i) => (
                <tr key={i.id}>
                  <td><Link to={`/app/solicitudes/${i.solicitud_id}`} className="mono">{i.codigo}</Link></td>
                  <td>{fechaHora(i.finalizada_en)}</td><td>{i.turno ?? '—'}</td>
                  <td>{i.tecnico}{i.rol === 'APOYO' ? <div style={{ fontSize: '0.8rem' }}>Apoyo</div> : null}</td>
                  <td>{i.maquina}</td><td><b>{i.tipo}</b>: {i.descripcion}</td><td>{i.causa ?? '—'}</td><td>{i.trabajo_realizado ?? '—'}</td>
                  <td>{i.estado_final ? NOMBRES_ESTADO_FINAL[i.estado_final as 'REPARADA'] ?? i.estado_final : '—'}</td>
                  <td>{i.segundos_trabajo != null ? horas(i.segundos_trabajo) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}
    </div>
  );
}
