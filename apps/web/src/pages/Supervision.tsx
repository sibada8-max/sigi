import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Catalogo, Maquina } from '../lib/tipos';
import { Cargando, MensajeError } from '../components/ui';
import { duracion } from './Produccion';
import { useEspera } from './Solicitudes';
import { DialogoAsignarTecnico, DialogoPrioridad } from './Atencion';
import { ListaOrdenes } from './Preventivo';
import type { FilaOrden } from './Ordenes';

interface FilaSol {
  id: string; codigo: string; prioridad: keyof typeof NOMBRES_PRIORIDAD; estado: string; estado_nombre: string; descripcion: string; creada_en: string; maquina_id: string;
  maquina: string; area: string; nave: string; tipo: string; especialidades: string[]; responsable: string | null; asignada_por: string | null; llegada_en: string | null;
  segundos_desde_reporte: number; segundos_espera_tecnico: number; loto: string | null;
}
interface Tecnico { id: string; nombres: string; apellidos: string; especialidad: string | null; turnos: string | null; en_turno: boolean; disponible: boolean;
  trabajo: { solicitud_id: string; codigo: string; maquina: string; rol: string; llegada_en: string | null; estado: string }[] }
interface PanelSup {
  hora_servidor: string; turnos: { planta: string; turno: string; hora_inicio: string; hora_fin: string }[];
  maquinas: (Maquina & { segundos_detenida_hoy: number; produccion_abierta: { volumen: string | null; unidad: string; operador: string; desde: string } | null })[];
  tecnicos: Tecnico[]; detenciones: { id: string; codigo: string; categoria: string; inicio: string; maquina_id: string; maquina: string; tipo: string | null; descripcion: string | null; segundos: number }[];
  pendientes: FilaSol[]; asignadas: FilaSol[]; en_intervencion: FilaSol[];
  resumen: { maquinas: number; detenidas: number; fallas_activas: number; sin_asignar: number; tecnicos_disponibles: number; tecnicos_en_turno: number };
}
const clase = (p: string) => (p === 'CRITICA' || p === 'ALTA' ? 'rojo' : p === 'MEDIA' ? 'amarillo' : 'gris');
const hoyLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };

/** Supervisión de turno y de especialidad (secciones 7 y 8). */
export function Supervision() {
  const [pestana, setPestana] = useState<'panel' | 'indicadores'>('panel');
  return (
    <div>
      <h1>Supervisión</h1>
      <div className="pestanas">
        <button className={pestana === 'panel' ? 'activa' : ''} onClick={() => setPestana('panel')}>Panel de planta</button>
        <button className={pestana === 'indicadores' ? 'activa' : ''} onClick={() => setPestana('indicadores')}>Indicadores</button>
      </div>
      {pestana === 'panel' ? <PanelPlanta /> : <Indicadores />}
    </div>
  );
}

function PanelPlanta() {
  const { puede } = useSesion();
  const q = useQuery({ queryKey: ['panel-supervision'], queryFn: () => api.get<PanelSup>('/supervision/panel'), refetchInterval: 15_000 });
  const hoy = hoyLocal();
  const ordenes = useQuery({ queryKey: ['ordenes', 'hoy', hoy], queryFn: () => api.get<FilaOrden[]>(`/ordenes?desde=${hoy}&hasta=${hoy}&estado=PROGRAMADA,ESPERA_BLOQUEO,EN_EJECUCION`),
    enabled: puede('preventivo.gestionar', 'solicitud.atender', 'supervision.panel') });
  const espera = useEspera(q.dataUpdatedAt);
  const [asignar, setAsignar] = useState<FilaSol | null>(null);
  const [prioridad, setPrioridad] = useState<FilaSol | null>(null);
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const p = q.data!;
  const asigna = puede('solicitud.asignar');
  const tabla = (lista: FilaSol[], vacio: string, conAsignar: boolean) => lista.length === 0 ? <p className="vacio">{vacio}</p> : (
    <div className="tabla-caja"><table>
      <thead><tr><th>Solicitud</th><th>Máquina</th><th>Falla</th><th>Prioridad</th><th>Estado</th><th>Responsable</th><th>Espera de técnico</th><th></th></tr></thead>
      <tbody>{lista.map((s) => (
        <tr key={s.id}>
          <td><Link className="mono" to={`/app/solicitudes/${s.id}`}>{s.codigo}</Link></td>
          <td><b>{s.maquina}</b><div style={{ fontSize: '0.8rem' }}>{s.nave} · {s.area}</div></td>
          <td>{s.tipo}{s.especialidades.length ? ` · ${s.especialidades.join(', ')}` : ''}<div style={{ fontSize: '0.8rem' }}>{s.descripcion}</div></td>
          <td><span className={`estado ${clase(s.prioridad)}`}>{NOMBRES_PRIORIDAD[s.prioridad]}</span></td>
          <td>{s.estado_nombre}{s.loto ? <div style={{ fontSize: '0.8rem' }}>LOTO: {s.loto === 'FIRMADO' ? 'firmado' : s.loto === 'POR_FIRMAR' ? 'por firmar' : 'bloqueos en curso'}</div> : null}</td>
          <td>{s.responsable ?? '—'}{s.asignada_por ? <div style={{ fontSize: '0.8rem' }}>asignado por {s.asignada_por}</div> : null}</td>
          <td className="mono">{s.llegada_en ? duracion(s.segundos_espera_tecnico) : <b>{duracion(espera(s.segundos_espera_tecnico))}</b>}</td>
          <td>{asigna && <div className="acciones">
            {conAsignar && <button className="btn chico" onClick={() => setAsignar(s)}>{s.responsable ? 'Reasignar' : 'Asignar'}</button>}
            <button className="btn secundario chico" onClick={() => setPrioridad(s)}>Prioridad</button></div>}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
  const r = p.resumen;
  return (
    <div>
      <div className="indicadores">
        <div className="indicador"><span>Turno actual</span><b>{p.turnos.map((t) => t.turno).join(', ') || '—'}</b><small>{p.turnos.map((t) => `${t.hora_inicio}–${t.hora_fin}`).join(', ')}</small></div>
        <div className={`indicador ${r.detenidas ? 'rojo' : ''}`}><span>Máquinas detenidas</span><b>{r.detenidas} / {r.maquinas}</b></div>
        <div className={`indicador ${r.fallas_activas ? 'amarillo' : ''}`}><span>Fallas activas</span><b>{r.fallas_activas}</b></div>
        <div className={`indicador ${r.sin_asignar ? 'rojo' : ''}`}><span>Sin técnico</span><b>{r.sin_asignar}</b></div>
        <div className="indicador"><span>Técnicos disponibles</span><b>{r.tecnicos_disponibles} / {r.tecnicos_en_turno}</b><small>en turno</small></div>
      </div>

      <h2>Solicitudes pendientes de asignación ({p.pendientes.length})</h2>
      <div className="tarjeta" style={{ padding: 0 }}>{tabla(p.pendientes, 'No hay solicitudes esperando técnico.', true)}</div>
      <h2>Asignadas, técnico en camino ({p.asignadas.length})</h2>
      <div className="tarjeta" style={{ padding: 0 }}>{tabla(p.asignadas, 'Ninguna.', true)}</div>
      <h2>Intervenciones en ejecución ({p.en_intervencion.length})</h2>
      <div className="tarjeta" style={{ padding: 0 }}>{tabla(p.en_intervencion, 'Ninguna.', false)}</div>

      <div className="rejilla">
        <div className="tarjeta">
          <h2>Técnicos</h2>
          {p.tecnicos.length === 0 ? <p className="vacio">Sin técnicos con alcance en estas plantas.</p> : (
            <ul className="lista-limpia">{p.tecnicos.map((t) => (
              <li key={t.id}>
                <span className={`estado ${t.disponible ? 'verde' : t.en_turno ? 'amarillo' : 'gris'}`}>{t.disponible ? 'Disponible' : t.en_turno ? 'Ocupado' : 'Fuera de turno'}</span>{' '}
                <b>{t.nombres} {t.apellidos}</b> · {t.especialidad}{t.turnos ? ` · ${t.turnos}` : ''}
                {t.trabajo.map((w) => <div key={w.solicitud_id} style={{ fontSize: '0.8rem', marginLeft: 8 }}><Link to={`/app/solicitudes/${w.solicitud_id}`}>{w.codigo}</Link> · {w.maquina} · {w.estado}</div>)}
              </li>
            ))}</ul>
          )}
        </div>
        <div className="tarjeta">
          <h2>Detenciones activas</h2>
          {p.detenciones.length === 0 ? <p className="vacio">Ninguna máquina detenida.</p> : (
            <ul className="lista-limpia">{p.detenciones.map((d) => (
              <li key={d.id}><span className={`estado ${d.categoria === 'TECNICA' ? 'rojo' : 'amarillo'}`}>{d.categoria === 'TECNICA' ? 'Falla' : 'Operacional'}</span>{' '}
                <b>{d.maquina}</b> · {d.tipo ?? d.codigo} · <span className="mono">{duracion(espera(d.segundos))}</span> desde {fechaHora(d.inicio)}</li>
            ))}</ul>
          )}
          <h2 style={{ marginTop: 16 }}>Actividades programadas hoy</h2>
          {!ordenes.data?.length ? <p className="vacio">Sin órdenes para hoy.</p> : <ListaOrdenes ordenes={ordenes.data} />}
        </div>
      </div>

      <h2>Estado de máquinas</h2>
      <div className="tarjetas-maquina">
        {p.maquinas.map((m) => {
          const falla = !!m.solicitudes_abiertas || !!m.restringida;
          return (
            <Link key={m.id} to={`/app/maquinas/${m.id}`} className={`maquina ${m.detencion_categoria ? 'con-detencion' : falla ? 'con-falla' : ''}`} style={{ color: 'inherit', textDecoration: 'none' }}>
              <h3>{m.nombre}</h3>
              <div className="ubic">{m.nave} · {m.area}</div>
              <div style={{ fontSize: '0.85rem', marginTop: 6 }}>
                {m.detencion_categoria ? <span className="estado rojo">Detenida ({m.detencion_categoria === 'TECNICA' ? 'falla' : 'operacional'})</span>
                  : falla ? <span className="estado amarillo">{m.solicitud_estado ?? 'Con falla'}</span> : <span className="estado verde">Operando</span>}
              </div>
              <div style={{ fontSize: '0.8rem', marginTop: 4 }}>Detenida hoy: <span className="mono">{duracion(m.segundos_detenida_hoy)}</span></div>
              {m.produccion_abierta && <div style={{ fontSize: '0.8rem' }}>Producción: registro abierto por {m.produccion_abierta.operador} desde {fechaHora(m.produccion_abierta.desde)}</div>}
            </Link>
          );
        })}
      </div>
      {asignar && <DialogoAsignarTecnico id={asignar.id} reasignar={!!asignar.responsable} alListo={() => { setAsignar(null); void q.refetch(); }} alCerrar={() => setAsignar(null)} />}
      {prioridad && <DialogoPrioridad id={prioridad.id} actual={prioridad.prioridad} alListo={() => { setPrioridad(null); void q.refetch(); }} alCerrar={() => setPrioridad(null)} />}
    </div>
  );
}

interface Ind {
  desde: string; hasta: string;
  solicitudes: { creadas: number; terminadas: number; pendientes: number; asignadas: number; en_intervencion: number; respuesta_media_seg: number | null; reparacion_media_seg: number | null } | null;
  por_tecnico: { tecnico_id: string; tecnico: string; atendidas: number; finalizadas: number; respuesta_media_seg: number | null; reparacion_media_seg: number | null }[];
  por_maquina: { maquina_id: string; maquina: string; fallas: number; segundos_detenida: number }[];
  por_especialidad: { especialidad: string; fallas: number }[];
  preventivo: { programadas: number; ejecutadas: number; a_tiempo: number; incumplidas: number; atrasadas: number; pendientes: number; cumplimiento_pct: number | null } | null;
  preventivo_por_tecnico: { tecnico: string; asignadas: number; ejecutadas: number; incumplidas: number }[];
}
const d = (s: number | null) => (s == null ? '—' : duracion(s));
const restarDias = (f: string, n: number) => { const x = new Date(`${f}T12:00:00`); x.setDate(x.getDate() - n); return x.toISOString().slice(0, 10); };

function Indicadores() {
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const [f, setF] = useState({ desde: restarDias(hoyLocal(), 29), hasta: hoyLocal(), nave_id: '', especialidad_id: '' });
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
  const q = useQuery({ queryKey: ['indicadores', params.toString()], queryFn: () => api.get<Ind>(`/supervision/indicadores?${params}`) });
  const i = q.data;
  return (
    <div>
      <div className="barra-filtros">
        <div className="campo"><label htmlFor="i-d">Desde</label><input id="i-d" type="date" value={f.desde} onChange={(x) => setF({ ...f, desde: x.target.value })} /></div>
        <div className="campo"><label htmlFor="i-h">Hasta</label><input id="i-h" type="date" value={f.hasta} onChange={(x) => setF({ ...f, hasta: x.target.value })} /></div>
        <div className="campo"><label htmlFor="i-n">Nave</label><select id="i-n" value={f.nave_id} onChange={(x) => setF({ ...f, nave_id: x.target.value })}><option value="">Todas</option>{cat.data?.naves.map((n) => <option key={n.id} value={n.id}>{n.nombre}</option>)}</select></div>
        <div className="campo"><label htmlFor="i-e">Especialidad</label><select id="i-e" value={f.especialidad_id} onChange={(x) => setF({ ...f, especialidad_id: x.target.value })}><option value="">Todas</option>{cat.data?.especialidades.map((n) => <option key={n.id} value={n.id}>{n.nombre}</option>)}</select></div>
      </div>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : !i?.solicitudes ? <p className="vacio">Sin máquinas visibles con estos filtros.</p> : (
        <>
          <div className="indicadores">
            <div className="indicador"><span>Fallas reportadas</span><b>{i.solicitudes.creadas}</b></div>
            <div className="indicador"><span>Trabajos terminados</span><b>{i.solicitudes.terminadas}</b></div>
            <div className={`indicador ${i.solicitudes.pendientes ? 'rojo' : ''}`}><span>Pendientes (sin técnico)</span><b>{i.solicitudes.pendientes}</b><small>ahora</small></div>
            <div className="indicador"><span>Asignados / en intervención</span><b>{i.solicitudes.asignadas} / {i.solicitudes.en_intervencion}</b><small>ahora</small></div>
            <div className="indicador"><span>Tiempo medio de respuesta</span><b className="mono">{d(i.solicitudes.respuesta_media_seg)}</b><small>reporte → llegada</small></div>
            <div className="indicador"><span>Tiempo medio de reparación</span><b className="mono">{d(i.solicitudes.reparacion_media_seg)}</b><small>diagnóstico + reparación</small></div>
            <div className={`indicador ${i.preventivo && i.preventivo.cumplimiento_pct != null && i.preventivo.cumplimiento_pct < 90 ? 'amarillo' : ''}`}><span>Cumplimiento preventivo</span>
              <b>{i.preventivo?.cumplimiento_pct == null ? '—' : `${i.preventivo.cumplimiento_pct}%`}</b><small>{i.preventivo ? `${i.preventivo.ejecutadas} ejecutadas · ${i.preventivo.incumplidas} incumplidas · ${i.preventivo.atrasadas} atrasadas` : ''}</small></div>
          </div>
          <div className="rejilla">
            <div className="tarjeta tabla-caja"><h2>Desempeño por técnico</h2><table>
              <thead><tr><th>Técnico</th><th>Atendidas</th><th>Finalizadas</th><th>Respuesta media</th><th>Reparación media</th></tr></thead>
              <tbody>{i.por_tecnico.length === 0 ? <tr><td colSpan={5} className="vacio">Sin intervenciones</td></tr> : i.por_tecnico.map((t) => (
                <tr key={t.tecnico_id}><td>{t.tecnico}</td><td>{t.atendidas}</td><td>{t.finalizadas}</td><td className="mono">{d(t.respuesta_media_seg)}</td><td className="mono">{d(t.reparacion_media_seg)}</td></tr>))}</tbody></table></div>
            <div className="tarjeta tabla-caja"><h2>Fallas por máquina</h2><table>
              <thead><tr><th>Máquina</th><th>Fallas</th><th>Tiempo detenida</th></tr></thead>
              <tbody>{i.por_maquina.length === 0 ? <tr><td colSpan={3} className="vacio">Sin fallas</td></tr> : i.por_maquina.map((m) => (
                <tr key={m.maquina_id}><td>{m.maquina}</td><td>{m.fallas}</td><td className="mono">{duracion(m.segundos_detenida)}</td></tr>))}</tbody></table></div>
            <div className="tarjeta tabla-caja"><h2>Fallas por especialidad</h2><table>
              <thead><tr><th>Especialidad</th><th>Fallas</th></tr></thead>
              <tbody>{i.por_especialidad.map((e) => <tr key={e.especialidad}><td>{e.especialidad}</td><td>{e.fallas}</td></tr>)}</tbody></table></div>
            <div className="tarjeta tabla-caja"><h2>Cumplimiento de tareas por técnico</h2><table>
              <thead><tr><th>Responsable</th><th>Asignadas</th><th>Ejecutadas</th><th>Incumplidas</th></tr></thead>
              <tbody>{i.preventivo_por_tecnico.length === 0 ? <tr><td colSpan={4} className="vacio">Sin órdenes en el periodo</td></tr> : i.preventivo_por_tecnico.map((t) => (
                <tr key={t.tecnico}><td>{t.tecnico}</td><td>{t.asignadas}</td><td>{t.ejecutadas}</td><td>{t.incumplidas}</td></tr>))}</tbody></table></div>
          </div>
          <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>MTTR, MTBF, disponibilidad y exportación a Excel y PDF se agregan con el dashboard gerencial (etapa 7).</p>
        </>
      )}
    </div>
  );
}
