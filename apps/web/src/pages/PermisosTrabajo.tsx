import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { CampoCredencial, type Credencial } from '../components/Credencial';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { subirDocumento } from './Preventivo';

export interface TipoPermiso { id: string; codigo: string; nombre: string; descripcion: string | null; exige_loto: boolean; requisitos: string[]; documentos: string[]; vigencia_horas: number; activo: boolean }
type EstadoPT = 'SOLICITADO' | 'CORRECCION' | 'AUTORIZADO' | 'RECHAZADO' | 'CERRADO' | 'ANULADO';
interface FilaPermiso {
  id: string; codigo: string; estado: EstadoPT; tipo: string; exige_loto: boolean; maquina: string | null; solicitud_id: string | null; solicitud_codigo: string | null;
  orden_id: string | null; orden_codigo: string | null; descripcion: string; ubicacion: string | null; inicio_previsto: string; fin_previsto: string;
  solicitante: string; solicitado_en: string; autorizado_por_nombre: string | null; autorizado_hasta: string | null; vencido: boolean;
}
interface DetallePermiso extends FilaPermiso {
  tipo_id: string; maquina_id: string | null; requisitos: { requisito: string; cumple: boolean }[]; documentos_exigidos: string[]; vigencia_horas: number;
  correccion_motivo: string | null; correccion_por_nombre: string | null; correccion_en: string | null; observaciones_prevencion: string | null; autorizado_en: string | null;
  rechazado_por_nombre: string | null; rechazado_en: string | null; motivo_rechazo: string | null; cerrado_por_nombre: string | null; cerrado_en: string | null; observaciones_cierre: string | null;
  archivos: { archivo_id: string; descripcion: string; nombre_original: string; agregado_por: string; agregado_en: string }[];
  trabajadores: { id: string; nombre: string }[]; eventos: { id: string; tipo: string; ocurrido_en: string; observaciones: string | null; usuario: string | null }[];
  loto: { id: string; codigo: string; firmado_en: string | null } | null;
  yo: { puede_corregir: boolean; puede_decidir: boolean; puede_cerrar: boolean; puede_anular: boolean };
}

const NOMBRE_ESTADO: Record<EstadoPT, string> = { SOLICITADO: 'Por autorizar', CORRECCION: 'Corrección pedida', AUTORIZADO: 'Autorizado', RECHAZADO: 'Rechazado', CERRADO: 'Cerrado', ANULADO: 'Anulado' };
const COLOR_ESTADO: Record<EstadoPT, string> = { SOLICITADO: 'amarillo', CORRECCION: 'rojo', AUTORIZADO: 'verde', RECHAZADO: 'gris', CERRADO: 'gris', ANULADO: 'gris' };
export function EstadoPermiso({ p }: { p: Pick<FilaPermiso, 'estado' | 'vencido'> }) {
  return p.vencido ? <span className="estado rojo">Vencido</span> : <span className={`estado ${COLOR_ESTADO[p.estado]}`}>{NOMBRE_ESTADO[p.estado]}</span>;
}
const aLocal = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Permisos de trabajo (9.3): bandeja y tipos configurables. Solo prevención autoriza (decisión 4 de la etapa 5). */
export function PermisosTrabajo() {
  const { puede } = useSesion();
  const [pestana, setPestana] = useState<'bandeja' | 'tipos'>('bandeja');
  return (
    <div>
      <h1>Permisos de trabajo</h1>
      <p style={{ color: 'var(--gris-3)' }}>Trabajo eléctrico, mecánico, en caliente, en altura, espacios confinados, excavaciones y otros. Los autoriza solo prevención, con su firma; un trabajo con un permiso pendiente no puede iniciar.</p>
      <div className="pestanas">
        <button className={pestana === 'bandeja' ? 'activa' : ''} onClick={() => setPestana('bandeja')}>Permisos</button>
        <button className={pestana === 'tipos' ? 'activa' : ''} onClick={() => setPestana('tipos')}>Tipos de permiso</button>
      </div>
      {pestana === 'bandeja' ? <Bandeja puedeSolicitar={puede('permiso_trabajo.solicitar')} /> : <Tipos editable={puede('permiso_trabajo.aprobar')} />}
    </div>
  );
}

function TablaPermisos({ filas, vacio }: { filas: FilaPermiso[]; vacio: string }) {
  return (
    <div className="tabla-caja"><table>
      <thead><tr><th>Permiso</th><th>Tipo</th><th>Trabajo</th><th>Máquina</th><th>Previsto</th><th>Solicitó</th><th>Estado</th></tr></thead>
      <tbody>
        {filas.length === 0 && <tr><td colSpan={7} className="vacio">{vacio}</td></tr>}
        {filas.map((p) => (
          <tr key={p.id}>
            <td><Link className="mono" to={`/app/permisos-trabajo/${p.id}`}>{p.codigo}</Link></td>
            <td>{p.tipo}{p.exige_loto ? ' · con LOTO' : ''}</td>
            <td>{p.descripcion}{p.solicitud_codigo ? ` · falla ${p.solicitud_codigo}` : ''}{p.orden_codigo ? ` · orden ${p.orden_codigo}` : ''}</td>
            <td>{p.maquina ?? '—'}</td>
            <td style={{ fontSize: '0.85rem' }}>{fechaHora(p.inicio_previsto)} a {fechaHora(p.fin_previsto)}</td>
            <td>{p.solicitante}</td>
            <td><EstadoPermiso p={p} />{p.estado === 'AUTORIZADO' && !p.vencido && p.autorizado_hasta && <div style={{ fontSize: '0.8rem' }}>hasta {fechaHora(p.autorizado_hasta)}</div>}</td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

function Bandeja({ puedeSolicitar }: { puedeSolicitar: boolean }) {
  const [todos, setTodos] = useState(false);
  const [nuevo, setNuevo] = useState(false);
  const q = useQuery({ queryKey: ['permisos-trabajo', todos], queryFn: () => api.get<FilaPermiso[]>(`/permisos-trabajo${todos ? '' : '?abiertos=true'}`), refetchInterval: 20_000 });
  return (
    <div>
      <div className="acciones" style={{ marginBottom: 12 }}>
        {puedeSolicitar && <button className="btn" onClick={() => setNuevo(true)}>Solicitar permiso de trabajo</button>}
        <label className="casilla"><input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} /> Incluir cerrados, rechazados y anulados</label>
      </div>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : <div className="tarjeta" style={{ padding: 0 }}><TablaPermisos filas={q.data ?? []} vacio="Sin permisos de trabajo abiertos." /></div>}
      {nuevo && <DialogoPermiso alCerrar={() => setNuevo(false)} />}
    </div>
  );
}

function Tipos({ editable }: { editable: boolean }) {
  const q = useQuery({ queryKey: ['tipos-permiso'], queryFn: () => api.get<TipoPermiso[]>('/permisos-trabajo/tipos') });
  const [edit, setEdit] = useState<TipoPermiso | 'nuevo' | null>(null);
  return (
    <div>
      {editable && <div className="acciones" style={{ marginBottom: 12 }}><button className="btn" onClick={() => setEdit('nuevo')}>Nuevo tipo de permiso</button></div>}
      <MensajeError error={q.error} />
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Tipo</th><th>LOTO</th><th>Requisitos que confirma el solicitante</th><th>Documentos</th><th>Vigencia máx.</th><th>Estado</th>{editable && <th />}</tr></thead>
        <tbody>{q.data?.map((t) => (
          <tr key={t.id}>
            <td><b>{t.nombre}</b> <span className="mono" style={{ fontSize: '0.8rem' }}>{t.codigo}</span>{t.descripcion && <div style={{ fontSize: '0.85rem' }}>{t.descripcion}</div>}</td>
            <td>{t.exige_loto ? 'Exige LOTO' : 'No'}</td>
            <td style={{ fontSize: '0.85rem' }}>{t.requisitos.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{t.requisitos.map((r) => <li key={r}>{r}</li>)}</ul> : '—'}</td>
            <td style={{ fontSize: '0.85rem' }}>{t.documentos.join(', ') || '—'}</td>
            <td>{t.vigencia_horas} h</td>
            <td>{t.activo ? <span className="estado verde">Activo</span> : <span className="estado gris">Inactivo</span>}</td>
            {editable && <td><button className="btn secundario chico" onClick={() => setEdit(t)}>Editar</button></td>}
          </tr>
        ))}</tbody>
      </table></div>
      {edit && <DialogoTipo t={edit === 'nuevo' ? null : edit} alCerrar={() => setEdit(null)} />}
    </div>
  );
}

function DialogoTipo({ t, alCerrar }: { t: TipoPermiso | null; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ codigo: t?.codigo ?? '', nombre: t?.nombre ?? '', descripcion: t?.descripcion ?? '', exige_loto: t?.exige_loto ?? false,
    requisitos: (t?.requisitos ?? []).join('\n'), documentos: (t?.documentos ?? []).join('\n'), vigencia_horas: String(t?.vigencia_horas ?? 12), activo: t?.activo ?? true });
  const lineas = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
  const m = useMutation({
    mutationFn: () => {
      const cuerpo = { ...d, descripcion: d.descripcion || null, requisitos: lineas(d.requisitos), documentos: lineas(d.documentos), vigencia_horas: Number(d.vigencia_horas) };
      return t ? api.put(`/permisos-trabajo/tipos/${t.id}`, cuerpo) : api.post('/permisos-trabajo/tipos', cuerpo);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['tipos-permiso'] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={t ? `Tipo de permiso · ${t.nombre}` : 'Nuevo tipo de permiso'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="tp-cod">Código *</label><input id="tp-cod" required value={d.codigo} onChange={(x) => setD({ ...d, codigo: x.target.value })} />{e.codigo && <span className="error">{e.codigo}</span>}</div>
        <div className="campo"><label htmlFor="tp-nom">Nombre *</label><input id="tp-nom" required value={d.nombre} onChange={(x) => setD({ ...d, nombre: x.target.value })} /></div>
        <div className="campo"><label htmlFor="tp-desc">Descripción</label><textarea id="tp-desc" value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} /></div>
        <label className="casilla"><input type="checkbox" checked={d.exige_loto} onChange={(x) => setD({ ...d, exige_loto: x.target.checked })} /> Exige LOTO (se asocia a una falla u orden y se autoriza con el bloqueo en curso)</label>
        <div className="campo"><label htmlFor="tp-req">Requisitos que confirma el solicitante (uno por línea)</label><textarea id="tp-req" rows={5} value={d.requisitos} onChange={(x) => setD({ ...d, requisitos: x.target.value })} /></div>
        <div className="campo"><label htmlFor="tp-doc">Documentos que se deben adjuntar (uno por línea)</label><textarea id="tp-doc" value={d.documentos} onChange={(x) => setD({ ...d, documentos: x.target.value })} /></div>
        <div className="campo"><label htmlFor="tp-vig">Vigencia máxima (horas) *</label><input id="tp-vig" type="number" min={1} max={168} required value={d.vigencia_horas} onChange={(x) => setD({ ...d, vigencia_horas: x.target.value })} />{e.vigencia_horas && <span className="error">{e.vigencia_horas}</span>}</div>
        <label className="casilla"><input type="checkbox" checked={d.activo} onChange={(x) => setD({ ...d, activo: x.target.checked })} /> Activo</label>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}

interface Persona { id: string; nombres: string; apellidos: string }

/** Solicitud (o corrección) de un permiso de trabajo; asociado a una falla u orden cuando se abre desde ella. */
export function DialogoPermiso({ solicitudId, ordenId, maquinaId, permiso, alCerrar }: {
  solicitudId?: string; ordenId?: string; maquinaId?: string; permiso?: DetallePermiso; alCerrar: () => void;
}) {
  const qc = useQueryClient();
  const tipos = useQuery({ queryKey: ['tipos-permiso'], queryFn: () => api.get<TipoPermiso[]>('/permisos-trabajo/tipos') });
  const maq = maquinaId ?? permiso?.maquina_id ?? null;
  const personas = useQuery({ queryKey: ['tecnicos-maquina', maq], queryFn: () => api.get<Persona[]>(`/maquinas/${maq}/tecnicos`), enabled: !!maq });
  const ahora = new Date();
  const [d, setD] = useState({
    tipo_id: permiso?.tipo_id ?? '', descripcion: permiso?.descripcion ?? '', ubicacion: permiso?.ubicacion ?? '',
    inicio: aLocal(permiso ? new Date(permiso.inicio_previsto) : ahora), fin: aLocal(permiso ? new Date(permiso.fin_previsto) : new Date(ahora.getTime() + 4 * 3600_000)),
  });
  const [cumple, setCumple] = useState<Record<string, boolean>>(Object.fromEntries((permiso?.requisitos ?? []).map((r) => [r.requisito, r.cumple])));
  const [equipo, setEquipo] = useState<string[]>([]);
  const [docs, setDocs] = useState<{ f: File; descripcion: string }[]>([]);
  const tipo = tipos.data?.find((t) => t.id === d.tipo_id);
  const m = useMutation({
    mutationFn: async () => {
      const archivos = [];
      for (const x of docs) archivos.push({ archivo_id: await subirDocumento(x.f), descripcion: x.descripcion });
      const cuerpo = { descripcion: d.descripcion, ubicacion: d.ubicacion || null, inicio_previsto: new Date(d.inicio).toISOString(), fin_previsto: new Date(d.fin).toISOString(),
        requisitos: (tipo?.requisitos ?? []).map((r) => ({ requisito: r, cumple: !!cumple[r] })), trabajadores_ids: equipo, archivos };
      return permiso ? api.put(`/permisos-trabajo/${permiso.id}`, cuerpo)
        : api.post('/permisos-trabajo', { ...cuerpo, tipo_id: d.tipo_id, solicitud_id: solicitudId ?? null, orden_id: ordenId ?? null, maquina_id: maquinaId ?? null });
    },
    onSuccess: () => { for (const k of ['permisos-trabajo', 'permiso-trabajo', 'permisos-del-trabajo', 'orden']) void qc.invalidateQueries({ queryKey: [k] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={permiso ? `Corregir ${permiso.codigo}` : 'Solicitar permiso de trabajo'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        {permiso?.correccion_motivo && permiso.estado === 'CORRECCION' && <div className="alerta aviso">Prevención pidió: {permiso.correccion_motivo}</div>}
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="pt-tipo">Tipo de permiso *</label>
          <select id="pt-tipo" required disabled={!!permiso} value={d.tipo_id} onChange={(x) => { setD({ ...d, tipo_id: x.target.value }); setCumple({}); }}>
            <option value="">Elija el tipo</option>{tipos.data?.filter((t) => t.activo || t.id === d.tipo_id).map((t) => <option key={t.id} value={t.id}>{t.nombre}{t.exige_loto ? ' (exige LOTO)' : ''}</option>)}
          </select>{e.tipo_id && <span className="error">{e.tipo_id}</span>}</div>
        {tipo?.exige_loto && !solicitudId && !ordenId && !permiso && <div className="alerta aviso">Este tipo exige LOTO: solicítelo desde la falla o la orden de trabajo.</div>}
        <div className="campo"><label htmlFor="pt-desc">Trabajo a realizar *</label><textarea id="pt-desc" required minLength={3} value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} />{e.descripcion && <span className="error">{e.descripcion}</span>}</div>
        <div className="campo"><label htmlFor="pt-ubi">Lugar exacto</label><input id="pt-ubi" value={d.ubicacion} onChange={(x) => setD({ ...d, ubicacion: x.target.value })} /></div>
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="pt-ini">Inicio previsto *</label><input id="pt-ini" type="datetime-local" required value={d.inicio} onChange={(x) => setD({ ...d, inicio: x.target.value })} /></div>
          <div className="campo"><label htmlFor="pt-fin">Término previsto *</label><input id="pt-fin" type="datetime-local" required value={d.fin} onChange={(x) => setD({ ...d, fin: x.target.value })} />{e.fin_previsto && <span className="error">{e.fin_previsto}</span>}</div>
        </div>
        {tipo && tipo.requisitos.length > 0 && (
          <fieldset className="campo"><legend>Requisitos del tipo (confirme los que se cumplen)</legend>
            {tipo.requisitos.map((r) => <label key={r} className="casilla"><input type="checkbox" checked={!!cumple[r]} onChange={(x) => setCumple({ ...cumple, [r]: x.target.checked })} /> {r}</label>)}
          </fieldset>
        )}
        {maq && (
          <fieldset className="campo"><legend>Personas que trabajan bajo el permiso{permiso?.trabajadores.length ? ` (ya: ${permiso.trabajadores.map((t) => t.nombre).join(', ')})` : ''}</legend>
            {personas.data?.filter((p) => !permiso?.trabajadores.some((t) => t.id === p.id)).map((p) => (
              <label key={p.id} className="casilla"><input type="checkbox" checked={equipo.includes(p.id)} onChange={(x) => setEquipo(x.target.checked ? [...equipo, p.id] : equipo.filter((k) => k !== p.id))} /> {p.nombres} {p.apellidos}</label>
            ))}
          </fieldset>
        )}
        <div className="campo"><label htmlFor="pt-doc">Documentos{tipo?.documentos.length ? ` (exigidos: ${tipo.documentos.join(', ')})` : ''}</label>
          {docs.map((x, i) => (
            <div key={i} className="acciones" style={{ marginBottom: 6 }}>
              <span style={{ flex: 1 }}>{x.f.name}</span>
              <input aria-label="Qué documento es" placeholder="Qué documento es" value={x.descripcion} required onChange={(v) => setDocs(docs.map((y, j) => (j === i ? { ...y, descripcion: v.target.value } : y)))} style={{ flex: 2 }} />
              <button type="button" className="btn secundario chico" onClick={() => setDocs(docs.filter((_y, j) => j !== i))}>Quitar</button>
            </div>
          ))}
          <input id="pt-doc" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(x) => { const f = x.target.files?.[0]; if (f) setDocs([...docs, { f, descripcion: '' }]); x.target.value = ''; }} />
        </div>
        <button className="btn" type="submit" disabled={m.isPending}>{permiso ? 'Enviar corrección' : 'Solicitar a prevención'}</button>
      </form>
    </Modal>
  );
}

/** Permisos de trabajo de una falla u orden, con el botón para solicitar uno nuevo. */
export function PermisosDelTrabajo({ solicitudId, ordenId, maquinaId }: { solicitudId?: string; ordenId?: string; maquinaId: string }) {
  const { puede } = useSesion();
  const [nuevo, setNuevo] = useState(false);
  const filtro = solicitudId ? `solicitud_id=${solicitudId}` : `orden_id=${ordenId}`;
  const q = useQuery({ queryKey: ['permisos-del-trabajo', filtro], queryFn: () => api.get<FilaPermiso[]>(`/permisos-trabajo?${filtro}`), refetchInterval: 20_000,
    enabled: puede('permiso_trabajo.solicitar') || puede('permiso_trabajo.aprobar') || puede('supervision.panel') });
  if (!q.data) return null;
  const pendiente = q.data.find((p) => ['SOLICITADO', 'CORRECCION'].includes(p.estado) || (p.estado === 'AUTORIZADO' && p.vencido));
  return (
    <div className="tarjeta">
      <h2>Permisos de trabajo</h2>
      {pendiente && <div className="alerta aviso">El trabajo no puede iniciar hasta que prevención autorice {pendiente.codigo} ({pendiente.tipo}).</div>}
      {q.data.length === 0 ? <p className="vacio">Sin permisos de trabajo. Solicite uno si el trabajo lo requiere (eléctrico, mecánico, en caliente, en altura, espacio confinado, excavación u otro).</p>
        : <TablaPermisos filas={q.data} vacio="" />}
      {puede('permiso_trabajo.solicitar') && <button className="btn secundario" onClick={() => setNuevo(true)}>Solicitar permiso de trabajo</button>}
      {nuevo && <DialogoPermiso solicitudId={solicitudId} ordenId={ordenId} maquinaId={maquinaId} alCerrar={() => setNuevo(false)} />}
    </div>
  );
}

type Dialogo = 'corregir' | 'autorizar' | 'correccion' | 'rechazar' | 'cerrar' | 'anular' | null;

/** Detalle del permiso: requisitos, documentos, personas, LOTO del trabajo, historial y acciones según el rol. */
export function DetallePermisoTrabajo() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['permiso-trabajo', id], queryFn: () => api.get<DetallePermiso>(`/permisos-trabajo/${id}`), refetchInterval: 20_000 });
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const listo = (t: string) => { setDialogo(null); setAviso(t); for (const k of ['permiso-trabajo', 'permisos-trabajo', 'permisos-del-trabajo']) void qc.invalidateQueries({ queryKey: [k] }); };
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const p = q.data!;
  const botones: ReactNode[] = [];
  if (p.yo.puede_decidir) {
    botones.push(<button key="a" className="btn exito" onClick={() => setDialogo('autorizar')}>Autorizar permiso</button>);
    botones.push(<button key="c" className="btn secundario" onClick={() => setDialogo('correccion')}>Pedir corrección</button>);
    botones.push(<button key="r" className="btn peligro" onClick={() => setDialogo('rechazar')}>Rechazar</button>);
  }
  if (p.yo.puede_corregir) botones.push(<button key="e" className="btn" onClick={() => setDialogo('corregir')}>{p.estado === 'CORRECCION' ? 'Corregir y reenviar' : 'Editar solicitud'}</button>);
  if (p.yo.puede_cerrar) botones.push(<button key="x" className="btn" onClick={() => setDialogo('cerrar')}>Cerrar permiso</button>);
  if (p.yo.puede_anular) botones.push(<button key="n" className="btn secundario" onClick={() => setDialogo('anular')}>Anular</button>);
  const faltan = p.requisitos.filter((r) => !r.cumple).length;
  return (
    <div>
      <div className="cabecera">
        <div><h1 style={{ marginBottom: 2 }}>Permiso {p.codigo}</h1><div>{p.tipo} · {p.descripcion}</div></div>
        <EstadoPermiso p={p} />
      </div>
      <div className="panel-accion">
        <h2 style={{ marginTop: 0 }}>Acciones</h2>
        {aviso && <div className="alerta ok">{aviso}</div>}
        {p.estado === 'CORRECCION' && <div className="alerta aviso">{p.correccion_por_nombre} pidió corregir ({fechaHora(p.correccion_en)}): {p.correccion_motivo}</div>}
        {p.estado === 'SOLICITADO' && faltan > 0 && <div className="alerta aviso">Hay {faltan} requisito(s) sin confirmar: no se puede autorizar sin corrección.</div>}
        {p.exige_loto && p.estado === 'SOLICITADO' && !p.loto && <div className="alerta aviso">Este tipo exige LOTO: se autoriza cuando el trabajo tenga sus bloqueos LOTO en curso.</div>}
        {botones.length ? <div className="acciones">{botones}</div> : <p style={{ color: 'var(--gris-3)', margin: 0 }}>No hay acciones disponibles para usted en este estado.</p>}
      </div>
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Trabajo</h2>
          <p><b>Tipo:</b> {p.tipo}{p.exige_loto ? ' (exige LOTO)' : ''}</p>
          {p.maquina && <p><b>Máquina:</b> {p.maquina_id ? <Link to={`/app/maquinas/${p.maquina_id}`}>{p.maquina}</Link> : p.maquina}</p>}
          {p.solicitud_id && <p><b>Falla:</b> <Link to={`/app/solicitudes/${p.solicitud_id}`}>{p.solicitud_codigo}</Link></p>}
          {p.orden_id && <p><b>Orden:</b> <Link to={`/app/ordenes/${p.orden_id}`}>{p.orden_codigo}</Link></p>}
          {p.ubicacion && <p><b>Lugar:</b> {p.ubicacion}</p>}
          <p><b>Previsto:</b> {fechaHora(p.inicio_previsto)} a {fechaHora(p.fin_previsto)}</p>
          <p><b>Solicitó:</b> {p.solicitante} · {fechaHora(p.solicitado_en)}</p>
          <p><b>Trabajan bajo el permiso:</b> {p.trabajadores.map((t) => t.nombre).join(', ') || '—'}</p>
          {p.loto && <p><b>LOTO del trabajo:</b> {p.loto.codigo} · {p.loto.firmado_en ? 'firmado' : 'en curso'}</p>}
        </div>
        <div className="tarjeta">
          <h2>Autorización</h2>
          {p.autorizado_en ? <p><b>Autorizó:</b> {p.autorizado_por_nombre} · {fechaHora(p.autorizado_en)}<br /><b>Vigente hasta:</b> {fechaHora(p.autorizado_hasta)}{p.vencido ? ' (vencido)' : ''}</p>
            : <p style={{ color: 'var(--gris-3)' }}>Pendiente de prevención (vigencia máxima del tipo: {p.vigencia_horas} h).</p>}
          {p.observaciones_prevencion && <p><b>Observaciones de prevención:</b> {p.observaciones_prevencion}</p>}
          {p.rechazado_en && <div className="alerta error">Rechazado por {p.rechazado_por_nombre} · {fechaHora(p.rechazado_en)}: {p.motivo_rechazo}</div>}
          {p.cerrado_en && <p><b>{p.estado === 'ANULADO' ? 'Anuló' : 'Cerró'}:</b> {p.cerrado_por_nombre} · {fechaHora(p.cerrado_en)}{p.observaciones_cierre ? ` · ${p.observaciones_cierre}` : ''}</p>}
        </div>
      </div>
      <div className="rejilla">
        <div className="tarjeta"><h2>Requisitos</h2>
          {p.requisitos.length === 0 ? <p className="vacio">El tipo no define requisitos.</p> : <ul className="lista-limpia">{p.requisitos.map((r) => (
            <li key={r.requisito}>{r.cumple ? <span className="estado verde">Cumple</span> : <span className="estado rojo">Sin confirmar</span>} {r.requisito}</li>
          ))}</ul>}
        </div>
        <div className="tarjeta"><h2>Documentos</h2>
          {p.documentos_exigidos.length > 0 && <p style={{ fontSize: '0.85rem' }}>Exigidos por el tipo: {p.documentos_exigidos.join(', ')}</p>}
          {p.archivos.length === 0 ? <p className="vacio">Sin documentos adjuntos.</p> : <ul>{p.archivos.map((a) => (
            <li key={a.archivo_id}><a href={`/api/archivos/${a.archivo_id}`} target="_blank" rel="noreferrer">{a.descripcion}</a> · {a.nombre_original} · {a.agregado_por}</li>
          ))}</ul>}
        </div>
      </div>
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Fecha y hora</th><th>Evento</th><th>Responsable</th><th>Observaciones</th></tr></thead>
        <tbody>{p.eventos.map((e) => <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td><td>{e.usuario ?? 'SIGI'}</td><td>{e.observaciones ?? '—'}</td></tr>)}</tbody>
      </table></div>

      {dialogo === 'corregir' && <DialogoPermiso permiso={p} alCerrar={() => { setDialogo(null); void q.refetch(); }} />}
      {dialogo === 'autorizar' && <DialogoFirma titulo={`Autorizar ${p.codigo}`} ruta={`/permisos-trabajo/${p.id}/autorizar`} boton="Autorizar" alListo={() => listo('Permiso autorizado: se avisó al solicitante y a quienes trabajan bajo él.')} alCerrar={() => setDialogo(null)}
        casilla={{ clave: 'revisado', texto: 'Revisé la documentación y las condiciones del trabajo en terreno' }} vigencia={p.vigencia_horas} />}
      {dialogo === 'cerrar' && <DialogoFirma titulo={`Cerrar ${p.codigo}`} ruta={`/permisos-trabajo/${p.id}/cerrar`} boton="Cerrar permiso" alListo={() => listo('Permiso cerrado.')} alCerrar={() => setDialogo(null)}
        casilla={{ clave: 'area_normalizada', texto: 'El trabajo terminó y el área quedó normalizada' }} />}
      {(dialogo === 'correccion' || dialogo === 'rechazar' || dialogo === 'anular') && (
        <DialogoMotivo titulo={dialogo === 'correccion' ? 'Pedir corrección' : dialogo === 'rechazar' ? 'Rechazar permiso' : 'Anular permiso'} ruta={`/permisos-trabajo/${p.id}/${dialogo}`}
          alListo={() => listo(dialogo === 'correccion' ? 'Corrección pedida al solicitante.' : dialogo === 'rechazar' ? 'Permiso rechazado.' : 'Permiso anulado.')} alCerrar={() => setDialogo(null)} />
      )}
    </div>
  );
}

function DialogoFirma({ titulo, ruta, boton, casilla, vigencia, alListo, alCerrar }: {
  titulo: string; ruta: string; boton: string; casilla: { clave: string; texto: string }; vigencia?: number; alListo: () => void; alCerrar: () => void;
}) {
  const [ok, setOk] = useState(false); const [obs, setObs] = useState(''); const [horas, setHoras] = useState(String(vigencia ?? '')); const [cred, setCred] = useState<Credencial>({});
  const m = useMutation({ mutationFn: () => api.post(ruta, { credencial: cred, [casilla.clave]: ok, observaciones: obs || null, ...(vigencia ? { vigencia_horas: Number(horas) } : {}) }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <label className="casilla"><input type="checkbox" required checked={ok} onChange={(x) => setOk(x.target.checked)} /> {casilla.texto}</label>
        {vigencia && <div className="campo"><label htmlFor="pf-hor">Vigencia (horas, máximo {vigencia})</label><input id="pf-hor" type="number" min={1} max={vigencia} value={horas} onChange={(x) => setHoras(x.target.value)} /></div>}
        <div className="campo"><label htmlFor="pf-obs">Observaciones</label><textarea id="pf-obs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>{boton}</button>
      </form>
    </Modal>
  );
}

function DialogoMotivo({ titulo, ruta, alListo, alCerrar }: { titulo: string; ruta: string; alListo: () => void; alCerrar: () => void }) {
  const [motivo, setMotivo] = useState('');
  const m = useMutation({ mutationFn: () => api.post(ruta, { motivo }), onSuccess: alListo });
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="pm-mot">Motivo *</label><textarea id="pm-mot" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} /></div>
        <button className="btn" type="submit" disabled={m.isPending}>Confirmar</button>
      </form>
    </Modal>
  );
}
