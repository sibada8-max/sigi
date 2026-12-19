import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FRECUENCIAS, NOMBRES_FRECUENCIA, esPorContador } from '@sigi/shared';
import { api, ErrorApi, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Catalogo, Maquina } from '../lib/tipos';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { CampoTareaTipo, ResumenTareaTipo, type TareaTipo } from '../components/TareaTipo';
import { EstadoOrden, SelectorTecnico, textoFrecuencia, type FilaOrden } from './Ordenes';

interface Plan {
  id: string; codigo: string; maquina_id: string; maquina: string; titulo: string; descripcion: string | null; especialidad_id: string | null; especialidad: string | null;
  responsable_id: string | null; responsable: string | null; frecuencia: string; intervalo: number; duracion_estimada_min: number; requiere_loto: boolean;
  proxima_fecha: string | null; contador_base: string | null; aviso_dias: number; procedimiento_id: string | null; procedimiento_nombre: string | null; activo: boolean;
  lectura_actual: string | null; orden_abierta: { id: string; codigo: string; fecha_programada: string; estado: string } | null;
}
interface Programa { id: string; codigo: string; titulo: string; fecha: string; descripcion: string | null; requisitos_produccion: string[]; archivo_id: string | null; archivo_nombre: string | null; ordenes: number; ejecutadas: number; creado_por: string }

const hoyLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const sumar = (f: string, dias: number) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + dias); return d.toISOString().slice(0, 10); };
const lunes = (f: string) => { const d = new Date(`${f}T12:00:00`); const w = (d.getDay() + 6) % 7; return sumar(f, -w); };
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

/** Sube un documento (PDF o Excel) y devuelve su identificador. */
export async function subirDocumento(f: File): Promise<string> {
  const fd = new FormData(); fd.append('archivo', f);
  const r = await fetch('/api/archivos', { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'X-SIGI': '1' } });
  const j = await r.json();
  if (!r.ok) throw new ErrorApi(r.status, j.error?.codigo ?? 'ERROR', j.error?.mensaje ?? 'No se pudo subir el archivo');
  return j.id;
}

/** Mantenimiento preventivo y planificado (sección 13) y agenda por técnico, turno y especialidad (sección 8). */
export function Preventivo() {
  const { puede } = useSesion();
  const [pestana, setPestana] = useState<'agenda' | 'planes' | 'programas' | 'lecturas'>('agenda');
  return (
    <div>
      <h1>Preventivo y órdenes de trabajo</h1>
      <div className="pestanas">
        <button className={pestana === 'agenda' ? 'activa' : ''} onClick={() => setPestana('agenda')}>Agenda</button>
        <button className={pestana === 'planes' ? 'activa' : ''} onClick={() => setPestana('planes')}>Planes preventivos</button>
        <button className={pestana === 'programas' ? 'activa' : ''} onClick={() => setPestana('programas')}>Programas de mantención</button>
        {puede('preventivo.gestionar', 'orden.ejecutar', 'produccion.registrar') && <button className={pestana === 'lecturas' ? 'activa' : ''} onClick={() => setPestana('lecturas')}>Horómetros y ciclos</button>}
      </div>
      {pestana === 'agenda' && <Agenda />}
      {pestana === 'planes' && <Planes />}
      {pestana === 'programas' && <Programas />}
      {pestana === 'lecturas' && <Lecturas />}
    </div>
  );
}

function Agenda() {
  const { puede, yo } = useSesion();
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const [desde, setDesde] = useState(() => lunes(hoyLocal()));
  const [f, setF] = useState({ especialidad_id: '', turno_id: '', mias: !puede('preventivo.gestionar') && puede('orden.ejecutar') });
  const hasta = sumar(desde, 6);
  const params = new URLSearchParams({ desde, hasta, ...(f.especialidad_id ? { especialidad_id: f.especialidad_id } : {}), ...(f.turno_id ? { turno_id: f.turno_id } : {}), ...(f.mias ? { mias: 'true' } : {}) });
  const q = useQuery({ queryKey: ['ordenes', params.toString()], queryFn: () => api.get<FilaOrden[]>(`/ordenes?${params}`) });
  const [nueva, setNueva] = useState(false);
  const porDia = useMemo(() => {
    const m = new Map<string, FilaOrden[]>();
    for (let i = 0; i < 7; i++) m.set(sumar(desde, i), []);
    for (const o of q.data ?? []) {
      const k = o.fecha_programada < desde ? 'atrasadas' : o.fecha_programada;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(o);
    }
    return m;
  }, [q.data, desde]);
  const atrasadas = porDia.get('atrasadas') ?? [];
  return (
    <div>
      <div className="barra-filtros">
        <button className="btn secundario chico" onClick={() => setDesde(sumar(desde, -7))}>‹ Semana anterior</button>
        <b>Semana del {desde} al {hasta}</b>
        <button className="btn secundario chico" onClick={() => setDesde(sumar(desde, 7))}>Semana siguiente ›</button>
        <button className="btn secundario chico" onClick={() => setDesde(lunes(hoyLocal()))}>Hoy</button>
        <div className="campo"><label htmlFor="ag-esp">Especialidad</label>
          <select id="ag-esp" value={f.especialidad_id} onChange={(x) => setF({ ...f, especialidad_id: x.target.value })}><option value="">Todas</option>{cat.data?.especialidades.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}</select></div>
        <div className="campo"><label htmlFor="ag-tur">Turno del responsable</label>
          <select id="ag-tur" value={f.turno_id} onChange={(x) => setF({ ...f, turno_id: x.target.value })}><option value="">Todos</option>{cat.data?.turnos.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}</select></div>
        {puede('orden.ejecutar') && <label className="casilla"><input type="checkbox" checked={f.mias} onChange={(x) => setF({ ...f, mias: x.target.checked })} /> Solo mis órdenes{yo ? '' : ''}</label>}
        {puede('preventivo.gestionar') && <button className="btn" onClick={() => setNueva(true)}>Nueva orden programada</button>}
      </div>
      <MensajeError error={q.error} />
      {atrasadas.length > 0 && <div className="tarjeta" style={{ borderLeft: '4px solid var(--rojo)' }}><h2>Atrasadas ({atrasadas.length})</h2><ListaOrdenes ordenes={atrasadas} /></div>}
      <div className="agenda">
        {[...porDia.entries()].filter(([k]) => k !== 'atrasadas').map(([dia, lista], i) => (
          <div key={dia} className={`agenda-dia ${dia === hoyLocal() ? 'hoy' : ''}`}>
            <div className="agenda-titulo">{DIAS[i]} {dia.slice(8, 10)}/{dia.slice(5, 7)}</div>
            {lista.length === 0 ? <div className="vacio" style={{ padding: 8 }}>—</div> : lista.map((o) => (
              <Link key={o.id} to={`/app/ordenes/${o.id}`} className="agenda-orden">
                <b>{o.maquina}</b> · {o.titulo}
                <div style={{ fontSize: '0.8rem' }}>{o.responsable ?? 'Sin responsable'}{o.especialidad ? ` · ${o.especialidad}` : ''}{o.requiere_loto ? ' · LOTO' : ''}</div>
                <EstadoOrden o={o} />
              </Link>
            ))}
          </div>
        ))}
      </div>
      {nueva && <DialogoOrden alCerrar={() => setNueva(false)} />}
    </div>
  );
}

export function ListaOrdenes({ ordenes }: { ordenes: FilaOrden[] }) {
  return (
    <div className="tabla-caja"><table>
      <thead><tr><th>Orden</th><th>Fecha</th><th>Máquina</th><th>Trabajo</th><th>Responsable</th><th>LOTO</th><th>Estado</th></tr></thead>
      <tbody>{ordenes.map((o) => (
        <tr key={o.id}><td><Link className="mono" to={`/app/ordenes/${o.id}`}>{o.codigo}</Link></td><td>{o.fecha_programada}{o.hora_inicio ? ` ${o.hora_inicio}` : ''}</td>
          <td>{o.maquina}{o.equipo ? ` · ${o.equipo}` : ''}</td><td>{o.titulo}</td><td>{o.responsable ?? o.ejecutores ?? '—'}</td><td>{o.requiere_loto ? (o.loto ?? 'Requerido') : 'No'}</td><td><EstadoOrden o={o} /></td></tr>
      ))}</tbody>
    </table></div>
  );
}

function SelectorMaquina({ valor, alCambiar, id }: { valor: string; alCambiar: (v: string) => void; id: string }) {
  const q = useQuery({ queryKey: ['maquinas'], queryFn: () => api.get<Maquina[]>('/maquinas') });
  return (
    <select id={id} required value={valor} onChange={(x) => alCambiar(x.target.value)}>
      <option value="">Elija una máquina</option>
      {q.data?.map((m) => <option key={m.id} value={m.id}>{m.nombre} · {m.nave} · {m.area}</option>)}
    </select>
  );
}

/**
 * Nueva orden programada. Desde una falla recurrente (v0.14.0) viene prellenada y el supervisor elige en qué programa
 * de mantención (carta Gantt) la incluye.
 */
export function DialogoOrden({ programa: fijo, alCerrar, inicial, fallaRecurrenteId }: {
  programa?: Programa; alCerrar: () => void; fallaRecurrenteId?: string;
  inicial?: { maquina_id?: string; titulo?: string; descripcion?: string; especialidad_id?: string };
}) {
  const qc = useQueryClient();
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const hoy = hoyLocal();
  const programas = useQuery({ queryKey: ['programas'], queryFn: () => api.get<Programa[]>('/programas'), enabled: !!fallaRecurrenteId });
  const [programaId, setProgramaId] = useState('');
  const programa = fijo ?? programas.data?.find((p) => p.id === programaId);
  const [d, setD] = useState({ maquina_id: '', titulo: '', descripcion: '', especialidad_id: '', responsable_id: '', fecha_programada: fijo?.fecha ?? hoy,
    duracion_estimada_min: '60', requiere_loto: true, equipo: '', ejecutores: '', hora_inicio: '', hora_fin: '', ...inicial });
  const [tarea, setTarea] = useState<TareaTipo | null>(null);
  const m = useMutation({
    mutationFn: () => api.post('/ordenes', { ...d, requiere_loto: d.requiere_loto || !!tarea?.exige_loto,
      procedimiento_familia_id: tarea?.familia_id ?? null, matriz_familia_id: tarea?.matriz_familia_id ?? null, descripcion: d.descripcion || null, especialidad_id: d.especialidad_id || null, responsable_id: d.responsable_id || null,
      programa_id: programa?.id ?? null, equipo: d.equipo || null, ejecutores: d.ejecutores || null, hora_inicio: d.hora_inicio || null, hora_fin: d.hora_fin || null,
      fecha_programada: programa?.fecha ?? d.fecha_programada, falla_recurrente_id: fallaRecurrenteId ?? null }),
    onSuccess: () => { for (const k of ['ordenes', 'programa', 'programas', 'fallas-recurrentes']) void qc.invalidateQueries({ queryKey: [k] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={fallaRecurrenteId ? 'Incluir la falla recurrente en la carta Gantt' : programa ? `Agregar trabajo a ${programa.codigo}` : 'Nueva orden programada'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        {fallaRecurrenteId && (
          <div className="campo"><label htmlFor="o-prg">Programa de mantención (carta Gantt)</label>
            <select id="o-prg" value={programaId} onChange={(x) => setProgramaId(x.target.value)}>
              <option value="">Sin programa: orden programada para la fecha que elija</option>
              {programas.data?.filter((p) => p.fecha >= hoy).map((p) => <option key={p.id} value={p.id}>{p.fecha} · {p.codigo} · {p.titulo}</option>)}
            </select>
            <span style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>Si la carta Gantt de la próxima detención aún no está en SIGI, créela en Preventivo → Programas de mantención o deje la orden sin programa.</span></div>
        )}
        <div className="rejilla">
          <div className="campo"><label htmlFor="o-maq">Máquina *</label><SelectorMaquina id="o-maq" valor={d.maquina_id} alCambiar={(v) => { setD({ ...d, maquina_id: v, responsable_id: '' }); setTarea(null); }} /></div>
          {programa && <div className="campo"><label htmlFor="o-eq">Equipo o sección</label><input id="o-eq" value={d.equipo} placeholder="Stacker H2" onChange={(x) => setD({ ...d, equipo: x.target.value })} /></div>}
        </div>
        <CampoTareaTipo id="o-tit" maquinaId={d.maquina_id} titulo={d.titulo} tarea={tarea} error={e.titulo}
          alCambiarTitulo={(t) => setD((v) => ({ ...v, titulo: t }))} alElegir={setTarea} />
        {tarea && <ResumenTareaTipo t={tarea} />}
        <div className="campo"><label htmlFor="o-desc">Descripción</label><textarea id="o-desc" value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} /></div>
        <div className="rejilla">
          <div className="campo"><label htmlFor="o-fec">Fecha *</label><input id="o-fec" type="date" required disabled={!!programa} value={programa?.fecha ?? d.fecha_programada} onChange={(x) => setD({ ...d, fecha_programada: x.target.value })} />{e.fecha_programada && <span className="error">{e.fecha_programada}</span>}</div>
          {programa && <>
            <div className="campo"><label htmlFor="o-hi">Desde</label><input id="o-hi" type="time" value={d.hora_inicio} onChange={(x) => setD({ ...d, hora_inicio: x.target.value })} /></div>
            <div className="campo"><label htmlFor="o-hf">Hasta</label><input id="o-hf" type="time" value={d.hora_fin} onChange={(x) => setD({ ...d, hora_fin: x.target.value })} />{e.hora_fin && <span className="error">{e.hora_fin}</span>}</div>
          </>}
          <div className="campo"><label htmlFor="o-dur">Duración estimada (min) *</label><input id="o-dur" type="number" min={1} required value={d.duracion_estimada_min} onChange={(x) => setD({ ...d, duracion_estimada_min: x.target.value })} /></div>
          <div className="campo"><label htmlFor="o-esp">Especialidad</label>
            <select id="o-esp" value={d.especialidad_id} onChange={(x) => setD({ ...d, especialidad_id: x.target.value })}><option value="">Sin especialidad</option>{cat.data?.especialidades.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select></div>
          <div className="campo"><label htmlFor="o-resp">Responsable</label>{d.maquina_id ? <SelectorTecnico id="o-resp" maquinaId={d.maquina_id} valor={d.responsable_id} alCambiar={(v) => setD({ ...d, responsable_id: v })} /> : <select id="o-resp" disabled><option>Elija la máquina</option></select>}</div>
        </div>
        {programa && <div className="campo"><label htmlFor="o-ejec">Ejecutores según el programa</label><input id="o-ejec" value={d.ejecutores} placeholder="E. Fuentes + L. Boscán" onChange={(x) => setD({ ...d, ejecutores: x.target.value })} /></div>}
        {tarea?.exige_loto ? <div className="alerta aviso">Prevención exige bloqueo LOTO completo con firma de prevención para esta tarea.</div>
          : <label className="casilla"><input type="checkbox" checked={d.requiere_loto} onChange={(x) => setD({ ...d, requiere_loto: x.target.checked })} /> Interviene el equipo: exige el procedimiento LOTO completo con firma de prevención</label>}
        {tarea && tarea.tipos_permiso.length > 0 && <p style={{ fontSize: '0.9rem' }}>La orden no podrá iniciar hasta que prevención autorice: {tarea.tipos_permiso.map((t) => t.nombre).join(', ')}.</p>}
        <button className="btn" type="submit" disabled={m.isPending}>Crear orden</button>
      </form>
    </Modal>
  );
}

function Planes() {
  const { puede } = useSesion();
  const q = useQuery({ queryKey: ['planes'], queryFn: () => api.get<Plan[]>('/preventivo/planes') });
  const [editar, setEditar] = useState<Plan | 'nuevo' | null>(null);
  if (q.isLoading) return <Cargando />;
  return (
    <div>
      <MensajeError error={q.error} />
      {puede('preventivo.gestionar') && <div className="acciones" style={{ marginBottom: 12 }}><button className="btn" onClick={() => setEditar('nuevo')}>Nuevo plan preventivo</button></div>}
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Plan</th><th>Máquina</th><th>Tarea</th><th>Frecuencia</th><th>Próxima</th><th>Responsable</th><th>LOTO</th><th>Orden abierta</th><th></th></tr></thead>
        <tbody>
          {q.data?.length === 0 && <tr><td colSpan={9} className="vacio">Sin planes preventivos. Cree el primero con "Nuevo plan preventivo".</td></tr>}
          {q.data?.map((p) => (
            <tr key={p.id} className={p.activo ? '' : 'inactivo'}>
              <td className="mono">{p.codigo}</td><td>{p.maquina}</td><td>{p.titulo}{p.procedimiento_id && <> · <a href={`/api/archivos/${p.procedimiento_id}`} target="_blank" rel="noreferrer">procedimiento</a></>}</td>
              <td>{textoFrecuencia(p.frecuencia, p.intervalo)}</td>
              <td>{esPorContador(p.frecuencia) ? `A las ${Number(p.contador_base) + p.intervalo} (actual ${p.lectura_actual ?? 'sin lectura'})` : p.proxima_fecha}</td>
              <td>{p.responsable ?? (p.especialidad ? `Técnicos ${p.especialidad}` : '—')}</td><td>{p.requiere_loto ? 'Sí' : 'No'}</td>
              <td>{p.orden_abierta ? <Link to={`/app/ordenes/${p.orden_abierta.id}`}>{p.orden_abierta.codigo} ({p.orden_abierta.fecha_programada})</Link> : '—'}</td>
              <td>{puede('preventivo.gestionar') && <button className="btn secundario chico" onClick={() => setEditar(p)}>Editar</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {editar && <DialogoPlan plan={editar === 'nuevo' ? null : editar} alCerrar={() => setEditar(null)} />}
    </div>
  );
}

function DialogoPlan({ plan, alCerrar }: { plan: Plan | null; alCerrar: () => void }) {
  const qc = useQueryClient();
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const [d, setD] = useState({
    maquina_id: plan?.maquina_id ?? '', titulo: plan?.titulo ?? '', descripcion: plan?.descripcion ?? '', especialidad_id: plan?.especialidad_id ?? '', responsable_id: plan?.responsable_id ?? '',
    frecuencia: plan?.frecuencia ?? 'MENSUAL', intervalo: String(plan?.intervalo ?? 1), duracion_estimada_min: String(plan?.duracion_estimada_min ?? 60), requiere_loto: plan?.requiere_loto ?? true,
    proxima_fecha: plan?.proxima_fecha ?? hoyLocal(), contador_base: plan?.contador_base ?? '', aviso_dias: String(plan?.aviso_dias ?? 3), activo: plan?.activo ?? true,
  });
  const [archivo, setArchivo] = useState<File | null>(null);
  const contador = esPorContador(d.frecuencia);
  const m = useMutation({
    mutationFn: async () => {
      const procedimiento_id = archivo ? await subirDocumento(archivo) : plan?.procedimiento_id ?? null;
      const cuerpo = { ...d, descripcion: d.descripcion || null, especialidad_id: d.especialidad_id || null, responsable_id: d.responsable_id || null,
        proxima_fecha: contador ? null : d.proxima_fecha, contador_base: contador && d.contador_base !== '' ? Number(d.contador_base) : null, procedimiento_id };
      return plan ? api.put(`/preventivo/planes/${plan.id}`, cuerpo) : api.post('/preventivo/planes', cuerpo);
    },
    onSuccess: () => { for (const k of ['planes', 'ordenes']) void qc.invalidateQueries({ queryKey: [k] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={plan ? `Editar plan ${plan.codigo}` : 'Nuevo plan preventivo'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="p-maq">Máquina *</label>{plan ? <input id="p-maq" disabled value={plan.maquina} /> : <SelectorMaquina id="p-maq" valor={d.maquina_id} alCambiar={(v) => setD({ ...d, maquina_id: v, responsable_id: '' })} />}</div>
        <div className="campo"><label htmlFor="p-tit">Tarea *</label><input id="p-tit" required minLength={3} value={d.titulo} onChange={(x) => setD({ ...d, titulo: x.target.value })} />{e.titulo && <span className="error">{e.titulo}</span>}</div>
        <div className="campo"><label htmlFor="p-desc">Instrucciones</label><textarea id="p-desc" value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} /></div>
        <div className="rejilla">
          <div className="campo"><label htmlFor="p-frec">Frecuencia *</label>
            <select id="p-frec" value={d.frecuencia} onChange={(x) => setD({ ...d, frecuencia: x.target.value })}>{FRECUENCIAS.map((f) => <option key={f} value={f}>{NOMBRES_FRECUENCIA[f]}</option>)}</select></div>
          <div className="campo"><label htmlFor="p-int">{contador ? (d.frecuencia === 'HORAS' ? 'Cada cuántas horas *' : 'Cada cuántos ciclos *') : 'Cada cuántos periodos *'}</label>
            <input id="p-int" type="number" min={1} required value={d.intervalo} onChange={(x) => setD({ ...d, intervalo: x.target.value })} /></div>
          {contador
            ? <div className="campo"><label htmlFor="p-base">Lectura base (vacío: la última registrada)</label><input id="p-base" type="number" min={0} step="any" value={d.contador_base} onChange={(x) => setD({ ...d, contador_base: x.target.value })} /></div>
            : <div className="campo"><label htmlFor="p-fec">{plan ? 'Próxima fecha *' : 'Primera ejecución *'}</label><input id="p-fec" type="date" required value={d.proxima_fecha} onChange={(x) => setD({ ...d, proxima_fecha: x.target.value })} />{e.proxima_fecha && <span className="error">{e.proxima_fecha}</span>}</div>}
          <div className="campo"><label htmlFor="p-dur">Duración estimada (min) *</label><input id="p-dur" type="number" min={1} required value={d.duracion_estimada_min} onChange={(x) => setD({ ...d, duracion_estimada_min: x.target.value })} /></div>
          <div className="campo"><label htmlFor="p-av">Avisar con (días)</label><input id="p-av" type="number" min={0} max={60} value={d.aviso_dias} onChange={(x) => setD({ ...d, aviso_dias: x.target.value })} /></div>
          <div className="campo"><label htmlFor="p-esp">Especialidad</label>
            <select id="p-esp" value={d.especialidad_id} onChange={(x) => setD({ ...d, especialidad_id: x.target.value })}><option value="">Sin especialidad</option>{cat.data?.especialidades.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select></div>
          <div className="campo"><label htmlFor="p-resp">Responsable</label>{d.maquina_id ? <SelectorTecnico id="p-resp" maquinaId={d.maquina_id} valor={d.responsable_id} alCambiar={(v) => setD({ ...d, responsable_id: v })} /> : <select id="p-resp" disabled><option>Elija la máquina</option></select>}</div>
        </div>
        <div className="campo"><label htmlFor="p-proc">Procedimiento (PDF o Excel){plan?.procedimiento_nombre ? ` · actual: ${plan.procedimiento_nombre}` : ''}</label>
          <input id="p-proc" type="file" accept="application/pdf,.xlsx,.xls" onChange={(x) => setArchivo(x.target.files?.[0] ?? null)} /></div>
        <label className="casilla"><input type="checkbox" checked={d.requiere_loto} onChange={(x) => setD({ ...d, requiere_loto: x.target.checked })} /> Interviene el equipo: exige el procedimiento LOTO completo con firma de prevención</label>
        {plan && <label className="casilla"><input type="checkbox" checked={d.activo} onChange={(x) => setD({ ...d, activo: x.target.checked })} /> Plan activo</label>}
        <button className="btn" type="submit" disabled={m.isPending}>{m.isPending ? 'Guardando…' : 'Guardar plan'}</button>
      </form>
    </Modal>
  );
}

function Programas() {
  const { puede } = useSesion();
  const q = useQuery({ queryKey: ['programas'], queryFn: () => api.get<Programa[]>('/programas') });
  const [nuevo, setNuevo] = useState(false);
  return (
    <div>
      <p>Un programa de mantención reúne los trabajos de una detención programada (la carta Gantt de los supervisores): cada línea es una orden con su equipo, ejecutores, horario y LOTO.</p>
      <MensajeError error={q.error} />
      {puede('preventivo.gestionar') && <div className="acciones" style={{ marginBottom: 12 }}>
        <Link className="btn" to="/app/programas/importar">Importar carta Gantt (PDF)</Link>
        <Link className="btn secundario" to="/app/programas/aprendido">Lo que SIGI aprendió de las cartas</Link>
        <button className="btn secundario" onClick={() => setNuevo(true)}>Nuevo programa manual</button></div>}
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Programa</th><th>Fecha</th><th>Título</th><th>Trabajos</th><th>Carta Gantt</th><th>Creado por</th></tr></thead>
        <tbody>
          {q.data?.length === 0 && <tr><td colSpan={6} className="vacio">Sin programas registrados.</td></tr>}
          {q.data?.map((p) => (
            <tr key={p.id}><td><Link className="mono" to={`/app/programas/${p.id}`}>{p.codigo}</Link></td><td>{p.fecha}</td><td>{p.titulo}</td><td>{p.ejecutadas}/{p.ordenes} ejecutados</td>
              <td>{p.archivo_id ? <a href={`/api/archivos/${p.archivo_id}`} target="_blank" rel="noreferrer">{p.archivo_nombre}</a> : '—'}</td><td>{p.creado_por}</td></tr>
          ))}
        </tbody>
      </table></div>
      {nuevo && <DialogoPrograma alCerrar={() => setNuevo(false)} />}
    </div>
  );
}

function DialogoPrograma({ alCerrar }: { alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ titulo: '', fecha: hoyLocal(), descripcion: '', requisitos: '' });
  const [archivo, setArchivo] = useState<File | null>(null);
  const m = useMutation({
    mutationFn: async () => api.post('/programas', { titulo: d.titulo, fecha: d.fecha, descripcion: d.descripcion || null,
      requisitos_produccion: d.requisitos.split('\n').map((x) => x.trim()).filter(Boolean), archivo_id: archivo ? await subirDocumento(archivo) : null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['programas'] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Nuevo programa de mantención" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="pr-tit">Título *</label><input id="pr-tit" required minLength={3} placeholder="Detención H2/H3" value={d.titulo} onChange={(x) => setD({ ...d, titulo: x.target.value })} />{e.titulo && <span className="error">{e.titulo}</span>}</div>
        <div className="campo"><label htmlFor="pr-fec">Fecha *</label><input id="pr-fec" type="date" required value={d.fecha} onChange={(x) => setD({ ...d, fecha: x.target.value })} /></div>
        <div className="campo"><label htmlFor="pr-desc">Descripción</label><textarea id="pr-desc" value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} /></div>
        <div className="campo"><label htmlFor="pr-req">Solicitar a producción (uno por línea)</label><textarea id="pr-req" placeholder={'Moldeadora limpia\nTurbo separador limpio'} value={d.requisitos} onChange={(x) => setD({ ...d, requisitos: x.target.value })} /></div>
        <div className="campo"><label htmlFor="pr-arch">Carta Gantt (PDF o Excel)</label><input id="pr-arch" type="file" accept="application/pdf,.xlsx,.xls" onChange={(x) => setArchivo(x.target.files?.[0] ?? null)} /></div>
        <button className="btn" type="submit" disabled={m.isPending}>Crear programa</button>
      </form>
    </Modal>
  );
}

/** Detalle de un programa de mantención: sus trabajos por hora y equipo, y lo que se pide a producción. */
export function DetallePrograma() {
  const { id } = useParams();
  const { puede } = useSesion();
  const q = useQuery({ queryKey: ['programa', id], queryFn: () => api.get<Programa & { ordenes: FilaOrden[]; bloqueos: BloqueoGrupal[] }>(`/programas/${id}`), refetchInterval: 20_000 });
  const [agregar, setAgregar] = useState(false);
  const [grupal, setGrupal] = useState(false);
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const p = q.data!;
  return (
    <div>
      <div className="cabecera"><div><h1 style={{ marginBottom: 2 }}>Programa {p.codigo}</h1><div>{p.titulo} · {p.fecha}</div></div>
        {p.archivo_id && <a className="btn secundario" href={`/api/archivos/${p.archivo_id}`} target="_blank" rel="noreferrer">Ver carta Gantt</a>}</div>
      {p.descripcion && <p>{p.descripcion}</p>}
      {p.requisitos_produccion.length > 0 && <div className="alerta info"><b>Solicitar a producción:</b><ul style={{ margin: '4px 0 0' }}>{p.requisitos_produccion.map((r) => <li key={r}>{r}</li>)}</ul></div>}
      {(puede('preventivo.gestionar') || puede('loto.ejecutar')) && (
        <div className="acciones" style={{ marginBottom: 12 }}>
          {puede('preventivo.gestionar') && <button className="btn" onClick={() => setAgregar(true)}>Agregar trabajo</button>}
          {elegiblesGrupal(p.ordenes).length > 0 && <button className="btn peligro" onClick={() => setGrupal(true)}>Bloqueo grupal LOTO</button>}
        </div>
      )}
      <div className="tarjeta" style={{ padding: 0 }}>{p.ordenes.length ? <ListaOrdenes ordenes={p.ordenes} /> : <p className="vacio">Sin trabajos. Agregue las líneas de la carta Gantt.</p>}</div>
      {p.bloqueos.length > 0 && (
        <div className="tarjeta"><h2>Bloqueos grupales</h2>
          <ul className="lista-limpia">{p.bloqueos.map((l) => (
            <li key={l.id} data-bloqueo={l.codigo}><b>{l.codigo}</b> · {l.maquina} · pedido por {l.pedido_por} · {fechaHora(l.iniciado_en)} · cubre {l.ordenes.join(', ')}{' '}
              <span className={`estado ${l.retiro_declarado_en ? 'gris' : l.firmado_en ? 'verde' : 'amarillo'}`}>{l.retiro_declarado_en ? 'Cerrado' : l.firmado_en ? 'Firmado: trabajos en ejecución' : l.terminado_en ? 'Esperando candados y firma' : 'Técnicos de turno bloqueando'}</span></li>
          ))}</ul>
          <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Cada trabajo muestra el permiso en su orden: allí cada ejecutor pone y retira su candado personal.</p>
        </div>
      )}
      <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Creado {fechaHora((p as unknown as { creado_en: string }).creado_en)}.</p>
      {agregar && <DialogoOrden programa={p} alCerrar={() => setAgregar(false)} />}
      {grupal && <DialogoBloqueoGrupal programaId={p.id} ordenes={elegiblesGrupal(p.ordenes)} alCerrar={() => setGrupal(false)} />}
    </div>
  );
}

interface BloqueoGrupal { id: string; codigo: string; maquina_id: string; maquina: string; iniciado_en: string; terminado_en: string | null; firmado_en: string | null;
  retiro_declarado_en: string | null; pedido_por: string; ordenes: string[] }

/** Trabajos que pueden ir en un bloqueo grupal: intervienen el equipo, no han comenzado y no tienen permiso LOTO vigente. */
const elegiblesGrupal = (ordenes: FilaOrden[]) => ordenes.filter((o) => o.requiere_loto && o.estado === 'PROGRAMADA' && !o.loto);

/**
 * Bloqueo grupal (decisión 1 de la etapa 5): un solo bloqueo de los técnicos de turno para varios trabajos de la misma máquina.
 * Cada ejecutor pone su candado personal; prevención firma una vez.
 */
function DialogoBloqueoGrupal({ programaId, ordenes, alCerrar }: { programaId: string; ordenes: FilaOrden[]; alCerrar: () => void }) {
  const qc = useQueryClient();
  const maquinas = [...new Map(ordenes.map((o) => [o.maquina_id, o.maquina])).entries()];
  const [maq, setMaq] = useState(maquinas[0]?.[0] ?? '');
  const [sel, setSel] = useState<string[]>([]);
  const [obs, setObs] = useState('');
  const [hecho, setHecho] = useState<string | null>(null);
  const deMaq = ordenes.filter((o) => o.maquina_id === maq);
  const m = useMutation({
    mutationFn: () => api.post<{ codigo: string; ordenes: string[]; tecnicos_turno_notificados: number }>(`/programas/${programaId}/bloqueos`, { maquina_id: maq, ordenes_ids: sel, observaciones: obs || null }),
    onSuccess: (r) => {
      setHecho(`Permiso ${r.codigo} creado para ${r.ordenes.join(', ')}. Se avisó a ${r.tecnicos_turno_notificados} técnico(s) de turno, a prevención y a los ejecutores.`);
      for (const k of ['programa', 'ordenes', 'loto-pendientes']) void qc.invalidateQueries({ queryKey: [k] });
    },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Bloqueo grupal LOTO" alCerrar={alCerrar}>
      {hecho ? <><div className="alerta ok">{hecho}</div><button className="btn" onClick={alCerrar}>Cerrar</button></> : (
        <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
          <p style={{ fontSize: '0.9rem' }}>Un solo bloqueo de la máquina para varios trabajos. Lo realizan el eléctrico y el mecánico de turno según la energía de cada punto; cada ejecutor pone su candado personal en la caja, el supervisor pone el suyo y prevención firma una vez. El permiso se cierra cuando todos los trabajos terminan y no queda ningún candado.</p>
          <MensajeError error={m.error} />
          <div className="campo"><label htmlFor="bg-maq">Máquina *</label>
            <select id="bg-maq" value={maq} onChange={(x) => { setMaq(x.target.value); setSel([]); }}>{maquinas.map(([mid, nom]) => <option key={mid} value={mid}>{nom}</option>)}</select></div>
          <fieldset className="campo"><legend>Trabajos que cubre *</legend>
            {deMaq.map((o) => (
              <label key={o.id} className="casilla"><input type="checkbox" checked={sel.includes(o.id)} onChange={(x) => setSel(x.target.checked ? [...sel, o.id] : sel.filter((k) => k !== o.id))} />
                {' '}{o.codigo} · {o.titulo}{o.responsable ? ` · ${o.responsable}` : ''}</label>
            ))}
            {e.ordenes_ids && <span className="error">{e.ordenes_ids}</span>}
          </fieldset>
          <div className="campo"><label htmlFor="bg-obs">Equipos a bloquear u observaciones</label><textarea id="bg-obs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
          <button className="btn peligro" type="submit" disabled={m.isPending || sel.length === 0}>Pedir bloqueo grupal</button>
        </form>
      )}
    </Modal>
  );
}

function Lecturas() {
  const qc = useQueryClient();
  const [d, setD] = useState({ maquina_id: '', tipo: 'HORAS', valor: '', observaciones: '' });
  const [ok, setOk] = useState<string | null>(null);
  const hist = useQuery({ queryKey: ['lecturas', d.maquina_id], queryFn: () => api.get<{ id: string; tipo: string; valor: string; registrada_en: string; registrada_por: string; observaciones: string | null }[]>(`/maquinas/${d.maquina_id}/lecturas`), enabled: !!d.maquina_id });
  const m = useMutation({
    mutationFn: () => api.post<{ ordenes_generadas: number }>('/preventivo/lecturas', { ...d, valor: Number(d.valor), observaciones: d.observaciones || null }),
    onSuccess: (r) => { setOk(`Lectura registrada.${r.ordenes_generadas ? ` Se generaron ${r.ordenes_generadas} orden(es) preventiva(s).` : ''}`); setD({ ...d, valor: '', observaciones: '' });
      for (const k of ['lecturas', 'planes', 'ordenes']) void qc.invalidateQueries({ queryKey: [k] }); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <div className="rejilla">
      <div className="tarjeta">
        <h2>Registrar lectura</h2>
        <p style={{ fontSize: '0.9rem' }}>Los planes por horas de funcionamiento o por ciclos generan su orden cuando la lectura alcanza el intervalo. Mientras no exista conexión con el PLC (etapa 8) la lectura se registra aquí.</p>
        {ok && <div className="alerta ok">{ok}</div>}
        <MensajeError error={m.error} />
        <form onSubmit={(x) => { x.preventDefault(); setOk(null); m.mutate(); }}>
          <div className="campo"><label htmlFor="l-maq">Máquina *</label><SelectorMaquina id="l-maq" valor={d.maquina_id} alCambiar={(v) => setD({ ...d, maquina_id: v })} /></div>
          <div className="campo"><label htmlFor="l-tipo">Contador *</label><select id="l-tipo" value={d.tipo} onChange={(x) => setD({ ...d, tipo: x.target.value })}><option value="HORAS">Horómetro (horas)</option><option value="CICLOS">Ciclos</option></select></div>
          <div className="campo"><label htmlFor="l-val">Lectura *</label><input id="l-val" type="number" min={0} step="any" required value={d.valor} onChange={(x) => setD({ ...d, valor: x.target.value })} />{e.valor && <span className="error">{e.valor}</span>}</div>
          <div className="campo"><label htmlFor="l-obs">Observaciones</label><input id="l-obs" value={d.observaciones} onChange={(x) => setD({ ...d, observaciones: x.target.value })} /></div>
          <button className="btn" type="submit" disabled={m.isPending}>Registrar</button>
        </form>
      </div>
      <div className="tarjeta"><h2>Últimas lecturas</h2>
        {!d.maquina_id ? <p className="vacio">Elija una máquina.</p> : <ul>{hist.data?.map((l) => <li key={l.id}>{fechaHora(l.registrada_en)} · {l.tipo === 'HORAS' ? 'Horómetro' : 'Ciclos'}: <b>{Number(l.valor)}</b> · {l.registrada_por}{l.observaciones ? ` · ${l.observaciones}` : ''}</li>)}</ul>}
      </div>
    </div>
  );
}
