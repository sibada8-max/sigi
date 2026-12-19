import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Catalogo, Maquina } from '../lib/tipos';
import { Cargando, MensajeError } from '../components/ui';
import { duracion } from './Produccion';
import { BarrasDiaMes, GraficoColumnas, Leyenda, ParteDelMes, COLOR_DIA, COLOR_SERIE } from '../components/Graficos';
import { useEspera } from './Solicitudes';
import { DialogoAsignarTecnico, DialogoPrioridad } from './Atencion';
import { ListaOrdenes } from './Preventivo';
import type { FilaOrden } from './Ordenes';
import type { FilaRecurrente } from './FallasRecurrentes';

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
    enabled: puede('preventivo.gestionar', 'orden.ejecutar', 'supervision.panel') });
  const recurrentes = useQuery({ queryKey: ['fallas-recurrentes', 'vigentes'], queryFn: () => api.get<FilaRecurrente[]>('/fallas-recurrentes?estado=vigentes') });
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
      {(() => {
        const sinRevisar = (recurrentes.data ?? []).filter((x) => x.estado === 'ABIERTA');
        return sinRevisar.length > 0 && (
          <div className="alerta error"><b>Fallas recurrentes sin revisar ({sinRevisar.length}):</b>{' '}
            {sinRevisar.slice(0, 4).map((x) => `${x.nombre} en ${x.maquina} (${x.cantidad} veces)`).join(' · ')}.{' '}
            <Link to="/app/fallas-recurrentes">Revisar</Link></div>
        );
      })()}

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

/** Indicadores: vista del día con su peso en el mes (gráficos) y vista por periodo (tablas). */
function Indicadores() {
  const [vista, setVista] = useState<'dia' | 'periodo'>('dia');
  return (
    <div>
      <div className="acciones" style={{ marginBottom: 12 }}>
        <button className={`btn chico ${vista === 'dia' ? '' : 'secundario'}`} onClick={() => setVista('dia')}>Día y mes (gráficos)</button>
        <button className={`btn chico ${vista === 'periodo' ? '' : 'secundario'}`} onClick={() => setVista('periodo')}>Periodo (tablas)</button>
      </div>
      {vista === 'dia' ? <IndicadoresDia /> : <IndicadoresPeriodo />}
    </div>
  );
}

interface IndDia {
  sin_maquinas?: boolean; fecha: string; hoy: string; mes_desde: string; mes_hasta: string; mes_en_curso: boolean;
  dia: SerieDia; mes: Omit<SerieDia, 'fecha'>; serie: SerieDia[]; por_hora: { hora: number; fallas: number }[];
  por_maquina: { maquina_id: string; maquina: string; fallas_dia: number; fallas_mes: number; segundos_dia: number; segundos_mes: number }[];
  por_especialidad: { especialidad: string; fallas_dia: number; fallas_mes: number }[];
}
interface SerieDia { fecha: string; fallas: number; terminadas: number; segundos_detenida: number; ot_programadas: number; ot_ejecutadas: number }
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const fechaLarga = (f: string) => { const x = new Date(`${f}T12:00:00`); return `${DIAS[x.getDay()]} ${x.getDate()} de ${MESES[x.getMonth()]}`; };
/** Tiempo legible: "3 h 20 min", "45 min", "0 min". */
const horas = (seg: number) => { if (seg > 0 && seg < 60) return `${Math.round(seg)} s`; const m = Math.round(seg / 60); const h = Math.floor(m / 60); return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; };
const ejeHoras = (seg: number) => (seg >= 3600 ? `${(seg / 3600).toLocaleString('es-CL', { maximumFractionDigits: 1 })} h` : seg >= 60 ? `${Math.round(seg / 60)} min` : `${Math.round(seg)} s`);
const entero = (v: number) => (Number.isInteger(v) ? String(v) : v.toLocaleString('es-CL', { maximumFractionDigits: 1 }));

function IndicadoresDia() {
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const [f, setF] = useState({ fecha: hoyLocal(), nave_id: '', especialidad_id: '' });
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
  const q = useQuery({ queryKey: ['indicadores-dia', params.toString()], queryFn: () => api.get<IndDia>(`/supervision/indicadores/dia?${params}`), refetchInterval: 60_000 });
  const i = q.data;
  const elegir = (fecha: string) => setF({ ...f, fecha });
  const mesTexto = i ? `${MESES[Number(i.fecha.slice(5, 7)) - 1]} ${i.fecha.slice(0, 4)}` : '';
  return (
    <div>
      <div className="barra-filtros">
        <div className="campo"><label htmlFor="id-f">Día</label><input id="id-f" type="date" max={hoyLocal()} value={f.fecha} onChange={(x) => x.target.value && setF({ ...f, fecha: x.target.value })} /></div>
        <div className="campo"><label htmlFor="id-n">Nave</label><select id="id-n" value={f.nave_id} onChange={(x) => setF({ ...f, nave_id: x.target.value })}><option value="">Todas</option>{cat.data?.naves.map((n) => <option key={n.id} value={n.id}>{n.nombre}</option>)}</select></div>
        <div className="campo"><label htmlFor="id-e">Especialidad</label><select id="id-e" value={f.especialidad_id} onChange={(x) => setF({ ...f, especialidad_id: x.target.value })}><option value="">Todas</option>{cat.data?.especialidades.map((n) => <option key={n.id} value={n.id}>{n.nombre}</option>)}</select></div>
      </div>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : !i || i.sin_maquinas ? <p className="vacio">Sin máquinas visibles con estos filtros.</p> : (
        <>
          <h2 style={{ marginBottom: 4 }}>{fechaLarga(i.fecha)}{i.fecha === i.hoy ? ' (hoy)' : ''}</h2>
          <p style={{ marginTop: 0, color: 'var(--gris-3)', fontSize: '0.85rem' }}>
            Comparado con {mesTexto}{i.mes_en_curso ? ` hasta hoy (${Number(i.mes_hasta.slice(8))} días)` : ' completo'}. Los datos del día en curso se actualizan cada minuto.
          </p>
          <div className="indicadores">
            <ParteDelMes titulo="Fallas reportadas" dia={i.dia.fallas} mes={i.mes.fallas} formato={entero} />
            <ParteDelMes titulo="Tiempo de máquinas detenidas" dia={i.dia.segundos_detenida} mes={i.mes.segundos_detenida} formato={horas} nota="suma de todas las máquinas, todas las causas" />
            <ParteDelMes titulo="Trabajos de falla terminados" dia={i.dia.terminadas} mes={i.mes.terminadas} formato={entero} />
            <ParteDelMes titulo="Órdenes preventivas ejecutadas" dia={i.dia.ot_ejecutadas} mes={i.mes.ot_ejecutadas} formato={entero}
              nota={`programadas para el día: ${i.dia.ot_programadas} · en el mes: ${i.mes.ot_programadas}`} />
          </div>
          <div className="tarjeta">
            <h2>Fallas por día en {mesTexto}</h2>
            <Leyenda elementos={[{ color: COLOR_DIA, texto: 'Día seleccionado' }, { color: COLOR_SERIE, texto: 'Otros días del mes' }]} />
            <GraficoColumnas titulo={`Fallas por día en ${mesTexto}`} formato={entero} alElegir={elegir}
              datos={i.serie.map((x) => ({ clave: x.fecha, etiqueta: String(Number(x.fecha.slice(8))), valor: x.fallas, destacada: x.fecha === i.fecha,
                detalle: `${fechaLarga(x.fecha)}: ${x.fallas} falla${x.fallas === 1 ? '' : 's'} · ${x.terminadas} terminada${x.terminadas === 1 ? '' : 's'}` }))} />
          </div>
          <div className="tarjeta">
            <h2>Tiempo de máquinas detenidas por día en {mesTexto}</h2>
            <Leyenda elementos={[{ color: COLOR_DIA, texto: 'Día seleccionado' }, { color: COLOR_SERIE, texto: 'Otros días del mes' }]} />
            <GraficoColumnas titulo={`Tiempo detenido por día en ${mesTexto}`} formato={ejeHoras} alElegir={elegir}
              datos={i.serie.map((x) => ({ clave: x.fecha, etiqueta: String(Number(x.fecha.slice(8))), valor: x.segundos_detenida, destacada: x.fecha === i.fecha,
                detalle: `${fechaLarga(x.fecha)}: ${horas(x.segundos_detenida)} detenidas (suma de máquinas)` }))} />
          </div>
          <div className="rejilla-2">
            <div className="tarjeta">
              <h2>Tiempo detenido por máquina</h2>
              <p style={{ marginTop: 0, fontSize: '0.85rem', color: 'var(--gris-3)' }}>Barra completa: el mes. Parte naranja: el día seleccionado.</p>
              <BarrasDiaMes formato={horas} vacio="Sin detenciones en el mes."
                filas={i.por_maquina.filter((m) => m.segundos_mes > 0).map((m) => ({ clave: m.maquina_id, nombre: m.maquina, dia: m.segundos_dia, mes: m.segundos_mes }))} />
            </div>
            <div className="tarjeta">
              <h2>Fallas por máquina</h2>
              <p style={{ marginTop: 0, fontSize: '0.85rem', color: 'var(--gris-3)' }}>Barra completa: el mes. Parte naranja: el día seleccionado.</p>
              <BarrasDiaMes formato={entero} vacio="Sin fallas en el mes."
                filas={[...i.por_maquina].filter((m) => m.fallas_mes > 0).sort((a, b) => b.fallas_mes - a.fallas_mes)
                  .map((m) => ({ clave: m.maquina_id, nombre: m.maquina, dia: m.fallas_dia, mes: m.fallas_mes }))} />
            </div>
            <div className="tarjeta">
              <h2>Fallas por especialidad</h2>
              <BarrasDiaMes formato={entero} vacio="Sin fallas en el mes."
                filas={i.por_especialidad.map((e) => ({ clave: e.especialidad, nombre: e.especialidad, dia: e.fallas_dia, mes: e.fallas_mes }))} />
            </div>
            <div className="tarjeta">
              <h2>Fallas por hora del día seleccionado</h2>
              <GraficoColumnas titulo="Fallas por hora del día" formato={entero} alto={200} ancho={440}
                datos={i.por_hora.map((h) => ({ clave: String(h.hora), etiqueta: String(h.hora), valor: h.fallas,
                  detalle: `${String(h.hora).padStart(2, '0')}:00 a ${String(h.hora).padStart(2, '0')}:59: ${h.fallas} falla${h.fallas === 1 ? '' : 's'}` }))} />
            </div>
          </div>
          <details className="tarjeta">
            <summary>Ver los datos del mes en tabla</summary>
            <div className="tabla-caja"><table>
              <thead><tr><th>Día</th><th>Fallas</th><th>Terminadas</th><th>Tiempo detenido</th><th>OT programadas</th><th>OT ejecutadas</th></tr></thead>
              <tbody>{i.serie.map((x) => (
                <tr key={x.fecha} style={x.fecha === i.fecha ? { fontWeight: 700 } : undefined}>
                  <td><button className="enlace" onClick={() => elegir(x.fecha)}>{fechaLarga(x.fecha)}</button></td><td>{x.fallas}</td><td>{x.terminadas}</td>
                  <td>{horas(x.segundos_detenida)}</td><td>{x.ot_programadas}</td><td>{x.ot_ejecutadas}</td></tr>))}
                <tr style={{ fontWeight: 700 }}><td>Total del mes</td><td>{i.mes.fallas}</td><td>{i.mes.terminadas}</td><td>{horas(i.mes.segundos_detenida)}</td><td>{i.mes.ot_programadas}</td><td>{i.mes.ot_ejecutadas}</td></tr>
              </tbody>
            </table></div>
          </details>
        </>
      )}
    </div>
  );
}

function IndicadoresPeriodo() {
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
