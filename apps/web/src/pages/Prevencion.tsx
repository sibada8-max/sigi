import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_ENERGIA, NOMBRES_ESTADO_DOCUMENTO, TIPOS_ENERGIA } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Maquina } from '../lib/tipos';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { NivelRiesgo, TablaPeligros, type PeligroMatriz } from './Ordenes';
import { subirDocumento } from './Preventivo';

type Estado = keyof typeof NOMBRES_ESTADO_DOCUMENTO;
interface Version { id: string; version: number; estado: Estado; aprobada_en: string | null; obsoleta_en: string | null; motivo_cambio: string | null; aprobada_por: string | null }
interface FilaMatriz { id: string; familia_id: string; version: number; codigo: string; titulo: string; actividad: string | null; estado: Estado; peligros: number; nivel_maximo: number; maquinas: string | null; aprobada_en: string | null }
interface FilaProcedimiento { id: string; familia_id: string; version: number; codigo: string; nombre_actividad: string; estado: Estado; pasos: number; archivo_id: string | null; archivo_nombre: string | null; maquinas: string | null; aprobada_en: string | null }
interface Matriz {
  id: string; familia_id: string; version: number; codigo: string; titulo: string; actividad: string | null; descripcion: string | null; estado: Estado;
  creada_por_nombre: string | null; aprobada_por_nombre: string | null; aprobada_en: string | null; motivo_cambio: string | null;
  peligros: PeligroMatriz[]; maquinas: { id: string; nombre: string; codigo: string }[]; versiones: Version[];
}
interface Procedimiento {
  id: string; familia_id: string; version: number; codigo: string; nombre_actividad: string; descripcion: string | null; equipos: string | null; herramientas: string | null;
  riesgos: string | null; epp: string | null; secuencia: string[]; medidas_preventivas: string | null; condiciones_seguridad: string | null; responsables: string | null;
  archivo_id: string | null; archivo_nombre: string | null; matriz_familia_id: string | null; matriz_vigente_id: string | null; matriz_nombre: string | null; estado: Estado;
  creada_por_nombre: string | null; aprobada_por_nombre: string | null; aprobada_en: string | null; motivo_cambio: string | null;
  maquinas: { id: string; nombre: string; codigo: string }[]; versiones: Version[];
  // Tarea tipo (v0.9.0): lo que prevención manda bloquear y los permisos que exige.
  energias: string[]; exige_loto: boolean;
  tipos_permiso: { id: string; codigo: string; nombre: string; exige_loto: boolean }[];
  puntos: { id: string; maquina_id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string }[];
}
interface Bloqueos { energias: string[]; puntos: string[]; tipos_permiso: string[] }

/** Lo que el procedimiento manda bloquear y los permisos de trabajo que exige (se carga solo al programar el trabajo). */
function EditorTareaTipo({ maquinas, v, alCambiar }: { maquinas: string[]; v: Bloqueos; alCambiar: (b: Bloqueos) => void }) {
  const tipos = useQuery({ queryKey: ['tipos-permiso'], queryFn: () => api.get<{ id: string; nombre: string; exige_loto: boolean; activo: boolean }[]>('/permisos-trabajo/tipos') });
  const fichas = useQueries({ queries: maquinas.map((m) => ({ queryKey: ['seguridad-maquina', m],
    queryFn: () => api.get<{ maquina: { id: string; nombre: string }; puntos: { id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; activo: boolean }[] }>(`/maquinas/${m}/seguridad`) })) });
  const alternar = (lista: string[], x: string, si: boolean) => (si ? [...lista, x] : lista.filter((y) => y !== x));
  const { puede } = useSesion();
  const qc = useQueryClient();
  const [nuevo, setNuevo] = useState<string | null>(null);
  return (
    <div className="tarjeta bloque-seguridad" style={{ margin: '12px 0' }}>
      <h2 style={{ marginTop: 0 }}>Bloqueos y permisos de esta tarea</h2>
      <p style={{ marginTop: 0, fontSize: '0.9rem', color: 'var(--gris-3)' }}>Cuando un supervisor escriba este trabajo, SIGI cargará solo lo que marque aquí y quien ejecute lo verá en su orden. Cada equipo marcado lleva su candado al bloquear.</p>
      <fieldset className="campo"><legend>Permisos de trabajo que exige</legend>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
          {tipos.data?.filter((t) => t.activo || v.tipos_permiso.includes(t.id)).map((t) => <label key={t.id} className="casilla" style={{ margin: 0 }}>
            <input type="checkbox" checked={v.tipos_permiso.includes(t.id)} onChange={(x) => alCambiar({ ...v, tipos_permiso: alternar(v.tipos_permiso, t.id, x.target.checked) })} /> {t.nombre}{t.exige_loto ? ' (LOTO)' : ''}</label>)}
        </div>
      </fieldset>
      <fieldset className="campo"><legend>Energías a bloquear</legend>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
          {TIPOS_ENERGIA.map((en) => <label key={en} className="casilla" style={{ margin: 0 }}>
            <input type="checkbox" checked={v.energias.includes(en)} onChange={(x) => alCambiar({ ...v, energias: alternar(v.energias, en, x.target.checked) })} /> {NOMBRES_ENERGIA[en]}</label>)}
        </div>
      </fieldset>
      <fieldset className="campo"><legend>Equipos a bloquear (bombas, válvulas, interruptores): un candado por cada uno</legend>
        <p style={{ margin: '0 0 6px', fontSize: '0.9rem' }}>El técnico de turno anotará un número de candado por cada equipo marcado. Si falta un equipo, agréguelo aquí.</p>
        {maquinas.length === 0 && <p style={{ margin: 0 }}>Asocie máquinas al procedimiento para elegir sus equipos.</p>}
        {fichas.map((f, i) => f.data && (
          <div key={maquinas[i]} style={{ marginBottom: 8 }}><b>{f.data.maquina.nombre}</b>{' '}
            <span style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>({v.puntos.filter((x) => f.data!.puntos.some((pt) => pt.id === x)).length} candado(s))</span>
            {f.data.puntos.filter((pt) => pt.activo).length === 0 ? <div style={{ fontSize: '0.9rem' }}>Sin equipos registrados en su ficha de energías.</div>
              : f.data.puntos.filter((pt) => pt.activo).map((pt) => <label key={pt.id} className="casilla">
                <input type="checkbox" checked={v.puntos.includes(pt.id)} onChange={(x) => alCambiar({ ...v, puntos: alternar(v.puntos, pt.id, x.target.checked) })} />
                {' '}<span className="mono">{pt.codigo}</span> · {NOMBRES_ENERGIA[pt.tipo_energia as keyof typeof NOMBRES_ENERGIA] ?? pt.tipo_energia} · {pt.descripcion} ({pt.ubicacion})</label>)}
            {puede('loto.puntos.gestionar') && <button type="button" className="btn secundario" style={{ marginTop: 4 }} onClick={() => setNuevo(maquinas[i]!)}>Agregar equipo a bloquear</button>}
          </div>
        ))}
      </fieldset>
      {nuevo && <DialogoNuevoEquipo maquinaId={nuevo} alListo={(id) => { setNuevo(null); void qc.invalidateQueries({ queryKey: ['seguridad-maquina', nuevo] }); alCambiar({ ...v, puntos: [...v.puntos, id] }); }} alCerrar={() => setNuevo(null)} />}
    </div>
  );
}

/** Equipo a bloquear nuevo (queda en la ficha de energías de la máquina y marcado en la tarea). */
function DialogoNuevoEquipo({ maquinaId, alListo, alCerrar }: { maquinaId: string; alListo: (id: string) => void; alCerrar: () => void }) {
  const [d, setD] = useState({ codigo: '', descripcion: '', tipo_energia: 'ELECTRICA', ubicacion: '', dispositivo: 'Candado y tarjeta', instrucciones: '', metodo_verificacion: '' });
  const m = useMutation({ mutationFn: () => api.post<{ id: string }>(`/maquinas/${maquinaId}/seguridad/puntos`, d), onSuccess: (r) => alListo(r.id) });
  const e = erroresDeCampo(m.error);
  const campo = (k: keyof typeof d, etiqueta: string, ayuda?: string) => (
    <div className="campo"><label htmlFor={`ne-${k}`}>{etiqueta} *</label><input id={`ne-${k}`} required placeholder={ayuda} value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} />{e[k] && <span className="error">{e[k]}</span>}</div>);
  // Se abre dentro del formulario del procedimiento: va en un portal para no enviar ese formulario.
  return createPortal(
    <Modal titulo="Agregar equipo a bloquear" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); x.stopPropagation(); m.mutate(); }}>
        <MensajeError error={m.error} />
        {campo('codigo', 'Identificador (TAG)', 'Ej.: B-101, V-12, TG-2/Q3')}
        {campo('descripcion', 'Equipo', 'Ej.: Bomba de pasta, válvula de vapor')}
        <div className="campo"><label htmlFor="ne-en">Energía *</label><select id="ne-en" value={d.tipo_energia} onChange={(x) => setD({ ...d, tipo_energia: x.target.value })}>
          {TIPOS_ENERGIA.map((en) => <option key={en} value={en}>{NOMBRES_ENERGIA[en]}{en === 'ELECTRICA' ? ' (técnico eléctrico)' : ' (técnico mecánico)'}</option>)}</select></div>
        {campo('ubicacion', 'Dónde está', 'Ej.: Sala eléctrica, tablero TG-2')}
        {campo('dispositivo', 'Dispositivo de bloqueo')}
        {campo('instrucciones', 'Cómo aislar', 'Ej.: Bajar interruptor Q3 y poner candado')}
        {campo('metodo_verificacion', 'Cómo verificar energía cero', 'Ej.: Intento de partida desde el panel')}
        <button className="btn" type="submit" disabled={m.isPending}>Agregar y marcar</button>
      </form>
    </Modal>, document.body);
}

const claseEstado = (e: Estado) => (e === 'VIGENTE' ? 'verde' : e === 'BORRADOR' ? 'amarillo' : 'gris');
export const EstadoDocumento = ({ e }: { e: Estado }) => <span className={`estado ${claseEstado(e)}`}>{NOMBRES_ESTADO_DOCUMENTO[e]}</span>;

/** Prevención de riesgos (sección 9): matrices de riesgo y procedimientos de trabajo, con versiones. */
export function Prevencion() {
  const [pestana, setPestana] = useState<'matrices' | 'procedimientos'>('matrices');
  return (
    <div>
      <h1>Prevención de riesgos</h1>
      <p style={{ color: 'var(--gris-3)' }}>Matrices de riesgo y procedimientos de trabajo publicados por prevención. Cada orden de trabajo muestra a sus ejecutores la versión vigente.</p>
      <div className="pestanas">
        <button className={pestana === 'matrices' ? 'activa' : ''} onClick={() => setPestana('matrices')}>Matrices de riesgo</button>
        <button className={pestana === 'procedimientos' ? 'activa' : ''} onClick={() => setPestana('procedimientos')}>Procedimientos de trabajo</button>
      </div>
      {pestana === 'matrices' ? <ListaMatrices /> : <ListaProcedimientos />}
    </div>
  );
}

function ListaMatrices() {
  const { puede } = useSesion();
  const navegar = useNavigate();
  const [obsoletas, setObsoletas] = useState(false);
  const q = useQuery({ queryKey: ['matrices', obsoletas], queryFn: () => api.get<FilaMatriz[]>(`/matrices${obsoletas ? '?obsoletas=true' : ''}`) });
  const crear = useMutation({ mutationFn: () => api.post<{ id: string }>('/matrices', { titulo: 'Nueva matriz de riesgo', peligros: [], maquinas: [] }), onSuccess: (r) => navegar(`/app/prevencion/matrices/${r.id}`) });
  return (
    <div>
      <div className="acciones" style={{ marginBottom: 12 }}>
        {puede('prevencion.matrices.gestionar') && <button className="btn" onClick={() => crear.mutate()} disabled={crear.isPending}>Nueva matriz de riesgo</button>}
        <label className="casilla"><input type="checkbox" checked={obsoletas} onChange={(e) => setObsoletas(e.target.checked)} /> Mostrar versiones obsoletas</label>
      </div>
      <MensajeError error={q.error ?? crear.error} />
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Código</th><th>Versión</th><th>Título</th><th>Actividad</th><th>Máquinas</th><th>Peligros</th><th>Riesgo máximo</th><th>Estado</th></tr></thead>
        <tbody>
          {q.data?.length === 0 && <tr><td colSpan={8} className="vacio">Sin matrices de riesgo.</td></tr>}
          {q.data?.map((m) => (
            <tr key={m.id}><td><Link className="mono" to={`/app/prevencion/matrices/${m.id}`}>{m.codigo}</Link></td><td>v{m.version}</td><td>{m.titulo}</td><td>{m.actividad ?? '—'}</td>
              <td>{m.maquinas ?? 'General'}</td><td>{m.peligros}</td><td>{m.peligros ? <NivelRiesgo nivel={m.nivel_maximo} /> : '—'}</td><td><EstadoDocumento e={m.estado} /></td></tr>
          ))}
        </tbody>
      </table></div>
    </div>
  );
}

function ListaProcedimientos() {
  const { puede } = useSesion();
  const navegar = useNavigate();
  const [obsoletas, setObsoletas] = useState(false);
  const q = useQuery({ queryKey: ['procedimientos', obsoletas], queryFn: () => api.get<FilaProcedimiento[]>(`/procedimientos${obsoletas ? '?obsoletas=true' : ''}`) });
  const crear = useMutation({ mutationFn: () => api.post<{ id: string }>('/procedimientos', { nombre_actividad: 'Nuevo procedimiento de trabajo', maquinas: [] }), onSuccess: (r) => navegar(`/app/prevencion/procedimientos/${r.id}`) });
  return (
    <div>
      <div className="acciones" style={{ marginBottom: 12 }}>
        {puede('prevencion.procedimientos.gestionar') && <button className="btn" onClick={() => crear.mutate()} disabled={crear.isPending}>Nuevo procedimiento</button>}
        <label className="casilla"><input type="checkbox" checked={obsoletas} onChange={(e) => setObsoletas(e.target.checked)} /> Mostrar versiones obsoletas</label>
      </div>
      <MensajeError error={q.error ?? crear.error} />
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Código</th><th>Versión</th><th>Actividad</th><th>Máquinas</th><th>Pasos</th><th>PDF</th><th>Estado</th></tr></thead>
        <tbody>
          {q.data?.length === 0 && <tr><td colSpan={7} className="vacio">Sin procedimientos.</td></tr>}
          {q.data?.map((p) => (
            <tr key={p.id}><td><Link className="mono" to={`/app/prevencion/procedimientos/${p.id}`}>{p.codigo}</Link></td><td>v{p.version}</td><td>{p.nombre_actividad}</td>
              <td>{p.maquinas ?? 'General'}</td><td>{p.pasos || '—'}</td>
              <td>{p.archivo_id ? <a href={`/api/archivos/${p.archivo_id}`} target="_blank" rel="noreferrer">{p.archivo_nombre}</a> : '—'}</td><td><EstadoDocumento e={p.estado} /></td></tr>
          ))}
        </tbody>
      </table></div>
    </div>
  );
}

function Versiones({ versiones, actual, ruta }: { versiones: Version[]; actual: string; ruta: string }) {
  return (
    <div className="tarjeta"><h2>Versiones</h2>
      <ul className="lista-limpia">{versiones.map((v) => (
        <li key={v.id}>{v.id === actual ? <b>v{v.version}</b> : <Link to={`${ruta}/${v.id}`}>v{v.version}</Link>} · <EstadoDocumento e={v.estado} />
          {v.aprobada_en ? ` · publicada ${fechaHora(v.aprobada_en)}${v.aprobada_por ? ` por ${v.aprobada_por}` : ''}` : ''}
          {v.obsoleta_en ? ` · obsoleta desde ${fechaHora(v.obsoleta_en)}` : ''}{v.motivo_cambio ? ` · ${v.motivo_cambio}` : ''}</li>
      ))}</ul>
    </div>
  );
}

function SelectorMaquinas({ valor, alCambiar }: { valor: string[]; alCambiar: (v: string[]) => void }) {
  const q = useQuery({ queryKey: ['maquinas'], queryFn: () => api.get<Maquina[]>('/maquinas') });
  return (
    <div className="campo"><label>Máquinas asociadas (vacío: aplica en general)</label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
        {q.data?.map((m) => <label key={m.id} className="casilla" style={{ margin: 0 }}><input type="checkbox" checked={valor.includes(m.id)}
          onChange={(e) => alCambiar(e.target.checked ? [...valor, m.id] : valor.filter((x) => x !== m.id))} /> {m.nombre}</label>)}
      </div>
    </div>
  );
}

function DialogoPublicar({ ruta, version, alListo, alCerrar }: { ruta: string; version: number; alListo: () => void; alCerrar: () => void }) {
  const [motivo, setMotivo] = useState('');
  const m = useMutation({ mutationFn: () => api.post(ruta, { motivo_cambio: motivo || null }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Publicar versión" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <p>Al publicar, esta versión queda vigente y no se puede modificar.{version > 1 ? ' La versión vigente anterior queda obsoleta.' : ''} Los trabajos ya iniciados conservan la versión que se les aplicó.</p>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="pub-mot">Motivo del cambio{version > 1 ? ' *' : ' (opcional)'}</label>
          <textarea id="pub-mot" required={version > 1} value={motivo} onChange={(x) => setMotivo(x.target.value)} />{e.motivo_cambio && <span className="error">{e.motivo_cambio}</span>}</div>
        <button className="btn exito" type="submit" disabled={m.isPending}>Publicar</button>
      </form>
    </Modal>
  );
}

const peligroVacio = { peligro: '', riesgo: '', probabilidad: 3, consecuencia: 3, controles: '', medidas_preventivas: '', responsable: '' };

/** Detalle de una matriz de riesgo: el borrador se edita; las versiones publicadas solo se consultan. */
export function DetalleMatriz() {
  const { id } = useParams();
  const { puede } = useSesion();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const q = useQuery({ queryKey: ['matriz', id], queryFn: () => api.get<Matriz>(`/matrices/${id}`) });
  const [d, setD] = useState({ titulo: '', actividad: '', descripcion: '', maquinas: [] as string[], peligros: [] as (typeof peligroVacio)[] });
  const [publicar, setPublicar] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => {
    if (q.data) setD({ titulo: q.data.titulo, actividad: q.data.actividad ?? '', descripcion: q.data.descripcion ?? '', maquinas: q.data.maquinas.map((m) => m.id),
      peligros: q.data.peligros.map((p) => ({ peligro: p.peligro, riesgo: p.riesgo, probabilidad: p.probabilidad, consecuencia: p.consecuencia, controles: p.controles,
        medidas_preventivas: p.medidas_preventivas ?? '', responsable: p.responsable ?? '' })) });
  }, [q.data]);
  const guardar = useMutation({ mutationFn: () => api.put(`/matrices/${id}`, d), onSuccess: () => { setOk('Borrador guardado.'); void qc.invalidateQueries({ queryKey: ['matriz', id] }); void qc.invalidateQueries({ queryKey: ['matrices'] }); } });
  const nueva = useMutation({ mutationFn: () => api.post<{ id: string }>(`/matrices/${id}/nueva-version`), onSuccess: (r) => navegar(`/app/prevencion/matrices/${r.id}`) });
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const m = q.data!;
  const editable = m.estado === 'BORRADOR' && puede('prevencion.matrices.gestionar');
  const e = erroresDeCampo(guardar.error);
  const cambiarP = (i: number, c: Partial<typeof peligroVacio>) => setD({ ...d, peligros: d.peligros.map((p, j) => (j === i ? { ...p, ...c } : p)) });
  return (
    <div>
      <p><Link to="/app/prevencion">← Prevención de riesgos</Link></p>
      <div className="cabecera"><div><h1 style={{ marginBottom: 2 }}>Matriz {m.codigo} · v{m.version}</h1><div>{m.titulo}</div></div><EstadoDocumento e={m.estado} /></div>
      {ok && <div className="alerta ok">{ok}</div>}
      <MensajeError error={nueva.error} />
      {m.estado === 'VIGENTE' && puede('prevencion.matrices.gestionar') && <div className="acciones" style={{ marginBottom: 12 }}><button className="btn" onClick={() => nueva.mutate()}>Crear nueva versión</button></div>}
      {editable ? (
        <form className="tarjeta" onSubmit={(x) => { x.preventDefault(); setOk(null); guardar.mutate(); }}>
          <MensajeError error={guardar.error} />
          <div className="rejilla">
            <div className="campo"><label htmlFor="mr-tit">Título *</label><input id="mr-tit" required minLength={3} value={d.titulo} onChange={(x) => setD({ ...d, titulo: x.target.value })} />{e.titulo && <span className="error">{e.titulo}</span>}</div>
            <div className="campo"><label htmlFor="mr-act">Actividad</label><input id="mr-act" value={d.actividad} onChange={(x) => setD({ ...d, actividad: x.target.value })} /></div>
          </div>
          <div className="campo"><label htmlFor="mr-desc">Descripción</label><textarea id="mr-desc" value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} /></div>
          <SelectorMaquinas valor={d.maquinas} alCambiar={(v) => setD({ ...d, maquinas: v })} />
          <h2>Peligros, riesgos y controles</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Nivel = probabilidad × consecuencia (1 a 5 cada una). 15 o más: crítico; 10 a 14: alto; 5 a 9: medio; menos de 5: bajo.</p>
          {d.peligros.map((p, i) => (
            <div key={i} className="tarjeta" style={{ background: 'var(--gris-0, #f7f8fa)' }} data-peligro={i + 1}>
              <div className="rejilla">
                <div className="campo"><label htmlFor={`pe-${i}`}>Peligro *</label><input id={`pe-${i}`} required value={p.peligro} onChange={(x) => cambiarP(i, { peligro: x.target.value })} /></div>
                <div className="campo"><label htmlFor={`ri-${i}`}>Riesgo *</label><input id={`ri-${i}`} required value={p.riesgo} onChange={(x) => cambiarP(i, { riesgo: x.target.value })} /></div>
                <div className="campo"><label htmlFor={`pr-${i}`}>Probabilidad</label><select id={`pr-${i}`} value={p.probabilidad} onChange={(x) => cambiarP(i, { probabilidad: Number(x.target.value) })}>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select></div>
                <div className="campo"><label htmlFor={`co-${i}`}>Consecuencia</label><select id={`co-${i}`} value={p.consecuencia} onChange={(x) => cambiarP(i, { consecuencia: Number(x.target.value) })}>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select></div>
              </div>
              <p style={{ margin: '0 0 6px' }}>Nivel: <NivelRiesgo nivel={p.probabilidad * p.consecuencia} /></p>
              <div className="campo"><label htmlFor={`ct-${i}`}>Controles *</label><textarea id={`ct-${i}`} required value={p.controles} onChange={(x) => cambiarP(i, { controles: x.target.value })} /></div>
              <div className="rejilla">
                <div className="campo"><label htmlFor={`mp-${i}`}>Medidas preventivas</label><input id={`mp-${i}`} value={p.medidas_preventivas} onChange={(x) => cambiarP(i, { medidas_preventivas: x.target.value })} /></div>
                <div className="campo"><label htmlFor={`rs-${i}`}>Responsable</label><input id={`rs-${i}`} value={p.responsable} onChange={(x) => cambiarP(i, { responsable: x.target.value })} /></div>
              </div>
              <button type="button" className="btn secundario chico" onClick={() => setD({ ...d, peligros: d.peligros.filter((_p, j) => j !== i) })}>Quitar peligro</button>
            </div>
          ))}
          <div className="acciones">
            <button type="button" className="btn secundario" onClick={() => setD({ ...d, peligros: [...d.peligros, { ...peligroVacio }] })}>Agregar peligro</button>
            <button className="btn" type="submit" disabled={guardar.isPending}>Guardar borrador</button>
            <button type="button" className="btn exito" disabled={guardar.isPending} onClick={async () => { setOk(null); await guardar.mutateAsync(); setPublicar(true); }}>Guardar y publicar</button>
          </div>
        </form>
      ) : (
        <div className="tarjeta">
          {m.actividad && <p><b>Actividad:</b> {m.actividad}</p>}
          {m.descripcion && <p>{m.descripcion}</p>}
          <p><b>Máquinas:</b> {m.maquinas.length ? m.maquinas.map((x) => x.nombre).join(', ') : 'General'}</p>
          {m.aprobada_en && <p><b>Publicada:</b> {fechaHora(m.aprobada_en)} por {m.aprobada_por_nombre}</p>}
          <TablaPeligros peligros={m.peligros} />
        </div>
      )}
      <Versiones versiones={m.versiones} actual={m.id} ruta="/app/prevencion/matrices" />
      {publicar && <DialogoPublicar ruta={`/matrices/${id}/publicar`} version={m.version} alCerrar={() => setPublicar(false)}
        alListo={() => { setPublicar(false); setOk('Versión publicada: ahora es la vigente.'); void qc.invalidateQueries({ queryKey: ['matriz', id] }); void qc.invalidateQueries({ queryKey: ['matrices'] }); }} />}
    </div>
  );
}

/** Detalle de un procedimiento de trabajo (9.2), con PDF adjunto y versiones. */
export function DetalleProcedimiento() {
  const { id } = useParams();
  const { puede } = useSesion();
  const qc = useQueryClient();
  const navegar = useNavigate();
  const q = useQuery({ queryKey: ['procedimiento', id], queryFn: () => api.get<Procedimiento>(`/procedimientos/${id}`) });
  const mats = useQuery({ queryKey: ['matrices', false], queryFn: () => api.get<FilaMatriz[]>('/matrices') });
  const vacio = { nombre_actividad: '', descripcion: '', equipos: '', herramientas: '', riesgos: '', epp: '', secuencia: '', medidas_preventivas: '', condiciones_seguridad: '', responsables: '', matriz_familia_id: '' };
  const [d, setD] = useState(vacio);
  const [maquinas, setMaquinas] = useState<string[]>([]);
  const [bloqueos, setBloqueos] = useState<Bloqueos>({ energias: [], puntos: [], tipos_permiso: [] });
  const [archivoId, setArchivoId] = useState<string | null>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [publicar, setPublicar] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  // El formulario se carga una vez por versión (y de nuevo al guardar): una actualización en segundo plano, por ejemplo al
  // agregar un equipo a la ficha, no debe borrar lo que se está editando.
  const cargado = useRef<string | null>(null);
  useEffect(() => {
    const p = q.data; if (!p || cargado.current === p.id) return;
    cargado.current = p.id;
    setD({ nombre_actividad: p.nombre_actividad, descripcion: p.descripcion ?? '', equipos: p.equipos ?? '', herramientas: p.herramientas ?? '', riesgos: p.riesgos ?? '', epp: p.epp ?? '',
      secuencia: p.secuencia.join('\n'), medidas_preventivas: p.medidas_preventivas ?? '', condiciones_seguridad: p.condiciones_seguridad ?? '', responsables: p.responsables ?? '',
      matriz_familia_id: p.matriz_familia_id ?? '' });
    setMaquinas(p.maquinas.map((m) => m.id)); setArchivoId(p.archivo_id);
    setBloqueos({ energias: p.energias, puntos: p.puntos.map((x) => x.id), tipos_permiso: p.tipos_permiso.map((x) => x.id) });
  }, [q.data]);
  const guardar = useMutation({
    mutationFn: async () => {
      const archivo_id = archivo ? await subirDocumento(archivo) : archivoId;
      await api.put(`/procedimientos/${id}`, { ...d, secuencia: d.secuencia.split('\n').map((x) => x.trim()).filter(Boolean), matriz_familia_id: d.matriz_familia_id || null, archivo_id, maquinas,
        ...bloqueos, puntos: bloqueos.puntos.filter((x) => q.data?.puntos.some((y) => y.id === x && maquinas.includes(y.maquina_id)) || !q.data?.puntos.some((y) => y.id === x)) });
      setArchivo(null);
    },
    onSuccess: () => { setOk('Borrador guardado.'); cargado.current = null; void qc.invalidateQueries({ queryKey: ['procedimiento', id] }); void qc.invalidateQueries({ queryKey: ['procedimientos'] }); },
  });
  const nueva = useMutation({ mutationFn: () => api.post<{ id: string }>(`/procedimientos/${id}/nueva-version`), onSuccess: (r) => navegar(`/app/prevencion/procedimientos/${r.id}`) });
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const p = q.data!;
  const editable = p.estado === 'BORRADOR' && puede('prevencion.procedimientos.gestionar');
  const e = erroresDeCampo(guardar.error);
  const campo = (k: keyof typeof vacio, etiqueta: string, area = true) => (
    <div className="campo"><label htmlFor={`pt-${k}`}>{etiqueta}</label>
      {area ? <textarea id={`pt-${k}`} value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} /> : <input id={`pt-${k}`} value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} />}
      {e[k] && <span className="error">{e[k]}</span>}</div>
  );
  const texto = (t: string, v: string | null) => v ? <p><b>{t}:</b> {v}</p> : null;
  return (
    <div>
      <p><Link to="/app/prevencion">← Prevención de riesgos</Link></p>
      <div className="cabecera"><div><h1 style={{ marginBottom: 2 }}>Procedimiento {p.codigo} · v{p.version}</h1><div>{p.nombre_actividad}</div></div><EstadoDocumento e={p.estado} /></div>
      {ok && <div className="alerta ok">{ok}</div>}
      <MensajeError error={nueva.error} />
      {p.estado === 'VIGENTE' && puede('prevencion.procedimientos.gestionar') && <div className="acciones" style={{ marginBottom: 12 }}><button className="btn" onClick={() => nueva.mutate()}>Crear nueva versión</button></div>}
      {editable ? (
        <form className="tarjeta" onSubmit={(x) => { x.preventDefault(); setOk(null); guardar.mutate(); }}>
          <MensajeError error={guardar.error} />
          {campo('nombre_actividad', 'Nombre de la actividad *', false)}
          {campo('descripcion', 'Descripción')}
          <div className="rejilla">{campo('equipos', 'Equipos involucrados')}{campo('herramientas', 'Herramientas')}</div>
          <div className="rejilla">{campo('riesgos', 'Riesgos asociados')}{campo('epp', 'Elementos de protección personal')}</div>
          {campo('secuencia', 'Secuencia de trabajo (un paso por línea)')}
          <div className="rejilla">{campo('medidas_preventivas', 'Medidas preventivas')}{campo('condiciones_seguridad', 'Condiciones de seguridad')}</div>
          {campo('responsables', 'Responsables', false)}
          <div className="campo"><label htmlFor="pt-matriz">Matriz de riesgo asociada</label>
            <select id="pt-matriz" value={d.matriz_familia_id} onChange={(x) => setD({ ...d, matriz_familia_id: x.target.value })}>
              <option value="">Sin matriz</option>{mats.data?.filter((m) => m.estado === 'VIGENTE').map((m) => <option key={m.id} value={m.familia_id}>{m.codigo} · {m.titulo}</option>)}
            </select></div>
          <SelectorMaquinas valor={maquinas} alCambiar={setMaquinas} />
          <EditorTareaTipo maquinas={maquinas} v={bloqueos} alCambiar={setBloqueos} />
          <div className="campo"><label htmlFor="pt-pdf">Procedimiento en PDF{archivoId && !archivo ? ' · actual: ' : ''}{archivoId && !archivo && <a href={`/api/archivos/${archivoId}`} target="_blank" rel="noreferrer">{p.archivo_nombre}</a>}</label>
            <input id="pt-pdf" type="file" accept="application/pdf" onChange={(x) => setArchivo(x.target.files?.[0] ?? null)} />
            {archivoId && <button type="button" className="enlace" onClick={() => { setArchivoId(null); setArchivo(null); }}>Quitar PDF</button>}</div>
          <div className="acciones">
            <button className="btn" type="submit" disabled={guardar.isPending}>Guardar borrador</button>
            <button type="button" className="btn exito" disabled={guardar.isPending} onClick={async () => { setOk(null); await guardar.mutateAsync(); setPublicar(true); }}>Guardar y publicar</button>
          </div>
        </form>
      ) : (
        <div className="tarjeta">
          {texto('Descripción', p.descripcion)}{texto('Equipos involucrados', p.equipos)}{texto('Herramientas', p.herramientas)}{texto('Riesgos asociados', p.riesgos)}
          {texto('Elementos de protección personal', p.epp)}
          {p.secuencia.length > 0 && <><b>Secuencia de trabajo</b><ol>{p.secuencia.map((s, i) => <li key={i}>{s}</li>)}</ol></>}
          {texto('Medidas preventivas', p.medidas_preventivas)}{texto('Condiciones de seguridad', p.condiciones_seguridad)}{texto('Responsables', p.responsables)}
          {p.matriz_nombre && <p><b>Matriz de riesgo:</b> {p.matriz_vigente_id ? <Link to={`/app/prevencion/matrices/${p.matriz_vigente_id}`}>{p.matriz_nombre}</Link> : p.matriz_nombre}</p>}
          <p><b>Máquinas:</b> {p.maquinas.length ? p.maquinas.map((x) => x.nombre).join(', ') : 'General'}</p>
          <p><b>Permisos de trabajo que exige:</b> {p.tipos_permiso.length ? p.tipos_permiso.map((x) => x.nombre).join(', ') : 'ninguno'}</p>
          {p.energias.length > 0 && <p><b>Energías a bloquear:</b> {p.energias.map((x) => NOMBRES_ENERGIA[x as keyof typeof NOMBRES_ENERGIA] ?? x).join(', ')}</p>}
          {p.puntos.length > 0 && <><b>Puntos a bloquear</b><ul>{p.puntos.map((x) => <li key={x.id}><span className="mono">{x.codigo}</span> · {x.descripcion} ({x.ubicacion})</li>)}</ul></>}
          {p.archivo_id && <p><a className="btn secundario" href={`/api/archivos/${p.archivo_id}`} target="_blank" rel="noreferrer">Ver procedimiento en PDF</a></p>}
          {p.aprobada_en && <p><b>Publicado:</b> {fechaHora(p.aprobada_en)} por {p.aprobada_por_nombre}</p>}
        </div>
      )}
      <Versiones versiones={p.versiones} actual={p.id} ruta="/app/prevencion/procedimientos" />
      {publicar && <DialogoPublicar ruta={`/procedimientos/${id}/publicar`} version={p.version} alCerrar={() => setPublicar(false)}
        alListo={() => { setPublicar(false); setOk('Versión publicada: ahora es la vigente.'); void qc.invalidateQueries({ queryKey: ['procedimiento', id] }); void qc.invalidateQueries({ queryKey: ['procedimientos'] }); }} />}
    </div>
  );
}
