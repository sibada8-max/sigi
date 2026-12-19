import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Maquina } from '../lib/tipos';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import type { TipoPermiso } from './PermisosTrabajo';
import { EstadoPermiso } from './PermisosTrabajo';
import { rutConPuntos } from '../lib/rut';
import { CampoTareaTipo, ResumenTareaTipo, type TareaTipo } from '../components/TareaTipo';

type EstadoTC = 'PROGRAMADO' | 'ENVIADO' | 'EN_EJECUCION' | 'FINALIZADO' | 'CERRADO' | 'ANULADO';
export interface FilaTrabajoContratista {
  id: string; codigo: string; estado: EstadoTC; empresa_id: string; responsable_id: string; empresa: string; empresa_rut: string; responsable: string; responsable_rut: string; titulo: string; descripcion: string | null;
  maquina: string; maquina_id: string; orden_id: string; orden_codigo: string; orden_estado: string; requiere_loto: boolean; tipo_permiso: string; exige_loto: boolean;
  ubicacion: string | null; inicio_previsto: string; fin_previsto: string; acceso_vence_en: string; acceso_generado_en: string; enviado_en: string | null;
  observaciones_contratista: string | null; permiso_trabajo_id: string | null; permiso_codigo: string | null; permiso_estado: string | null;
  correccion_motivo: string | null; motivo_rechazo: string | null; autorizado_hasta: string | null; motivo_anulacion: string | null; programado_por: string;
}
interface Seguridad {
  matrices: { id: string; codigo: string; version: number; titulo: string; actividad: string | null; descripcion: string | null;
    peligros: { id: string; orden: number; peligro: string; riesgo: string; nivel: number; controles: string; medidas_preventivas: string | null }[] }[];
  procedimientos: { id: string; codigo: string; version: number; nombre_actividad: string; descripcion: string | null; riesgos: string | null; epp: string | null;
    secuencia: string[]; medidas_preventivas: string | null; condiciones_seguridad: string | null; herramientas: string | null; archivo_id: string | null; archivo_nombre: string | null }[];
  puntos: { id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string; metodo_verificacion: string; exigido?: boolean }[];
}
/** Cada permiso de trabajo que exige el trabajo (v0.9.0: pueden ser varios, por ejemplo LOTO + altura + espacio confinado). */
export interface PermisoTC {
  tipo_permiso_id: string; origen: 'PROCEDIMIENTO' | 'SUPERVISOR'; tipo_codigo: string; tipo: string; exige_loto: boolean; requisitos: string[];
  permiso_trabajo_id: string | null; permiso_codigo: string | null; permiso_estado: string | null; correccion_motivo: string | null; motivo_rechazo: string | null;
  autorizado_hasta: string | null; vigente: boolean;
}
interface DetalleTC extends FilaTrabajoContratista {
  permisos: PermisoTC[];
  personal: { id: string; rut: string; nombres: string; apellidos: string; cargo: string | null; induccion_vigente_hasta: string | null }[];
  eventos: { id: string; tipo: string; ocurrido_en: string; observaciones: string | null; usuario: string | null }[];
  seguridad: Seguridad; yo: { puede_programar: boolean };
}

export const NOMBRE_ESTADO_TC: Record<EstadoTC, string> = { PROGRAMADO: 'Esperando a la contratista', ENVIADO: 'En revisión de prevención', EN_EJECUCION: 'En ejecución',
  FINALIZADO: 'Finalizado', CERRADO: 'Cerrado', ANULADO: 'Anulado' };
const COLOR_TC: Record<EstadoTC, string> = { PROGRAMADO: 'azul', ENVIADO: 'amarillo', EN_EJECUCION: 'verde', FINALIZADO: 'gris', CERRADO: 'gris', ANULADO: 'gris' };
export function EstadoTrabajoContratista({ t }: { t: Pick<FilaTrabajoContratista, 'estado' | 'permiso_estado'> }) {
  if (t.estado === 'ENVIADO' && t.permiso_estado === 'CORRECCION') return <span className="estado rojo">Corrección pedida</span>;
  if (t.estado === 'ENVIADO' && t.permiso_estado === 'AUTORIZADO') return <span className="estado verde">Autorizado</span>;
  return <span className={`estado ${COLOR_TC[t.estado]}`}>{NOMBRE_ESTADO_TC[t.estado]}</span>;
}
const ENERGIA: Record<string, string> = { ELECTRICA: 'eléctrica', NEUMATICA: 'neumática', HIDRAULICA: 'hidráulica', MECANICA: 'mecánica', TERMICA: 'térmica',
  ALMACENADA: 'almacenada', QUIMICA: 'química', GRAVITACIONAL: 'gravitacional', OTRA: 'otra' };
const aLocal = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Trabajos de contratistas (11.1): el supervisor los programa y entrega el código de acceso al portal. */
export function TrabajosContratistas({ empresas }: { empresas: { id: string; razon_social: string; estado: string }[] }) {
  const { puede } = useSesion();
  const [todos, setTodos] = useState(false);
  const [nuevo, setNuevo] = useState(false);
  const [codigo, setCodigo] = useState<{ id: string; codigo: string; codigo_acceso: string; acceso_vence_en: string } | null>(null);
  const q = useQuery({ queryKey: ['trabajos-contratistas', todos], queryFn: () => api.get<FilaTrabajoContratista[]>(`/contratistas/trabajos${todos ? '' : '?abiertos=true'}`), refetchInterval: 20_000 });
  return (
    <div>
      <div className="acciones" style={{ marginBottom: 12 }}>
        {puede('contratistas.trabajos.programar') && <button className="btn" onClick={() => setNuevo(true)}>Programar trabajo de contratista</button>}
        <label className="casilla"><input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} /> Ver también cerrados y anulados</label>
      </div>
      {q.isLoading ? <Cargando /> : <MensajeError error={q.error} />}
      {q.data && (
        <div className="tabla-caja"><table>
          <thead><tr><th>Trabajo</th><th>Empresa</th><th>Qué y dónde</th><th>Previsto</th><th>Permiso</th><th>Estado</th></tr></thead>
          <tbody>
            {q.data.length === 0 && <tr><td colSpan={6} className="vacio">No hay trabajos de contratistas abiertos.</td></tr>}
            {q.data.map((t) => (
              <tr key={t.id}>
                <td><Link className="mono" to={`/app/contratistas/trabajos/${t.id}`}>{t.codigo}</Link><div style={{ fontSize: '0.8rem' }}>{t.orden_codigo}</div></td>
                <td>{t.empresa}<div style={{ fontSize: '0.8rem' }}>{t.responsable}</div></td>
                <td>{t.titulo}<div style={{ fontSize: '0.8rem' }}>{t.maquina}{t.requiere_loto ? ' · con LOTO' : ''}</div></td>
                <td style={{ fontSize: '0.85rem' }}>{fechaHora(t.inicio_previsto)} a {fechaHora(t.fin_previsto)}</td>
                <td>{t.permiso_trabajo_id ? <Link className="mono" to={`/app/permisos-trabajo/${t.permiso_trabajo_id}`}>{t.permiso_codigo}</Link> : <span style={{ color: 'var(--gris-3)' }}>{t.tipo_permiso}</span>}</td>
                <td><EstadoTrabajoContratista t={t} /></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {nuevo && <DialogoProgramar empresas={empresas.filter((e) => e.estado === 'ACTIVA')} alCerrar={() => setNuevo(false)} alCrear={(r) => { setNuevo(false); setCodigo(r); }} />}
      {codigo && <DialogoCodigo titulo={`Código de acceso · ${codigo.codigo}`} codigo={codigo.codigo_acceso} vence={codigo.acceso_vence_en} alCerrar={() => setCodigo(null)} irA={`/app/contratistas/trabajos/${codigo.id}`} />}
    </div>
  );
}

function DialogoProgramar({ empresas, alCerrar, alCrear }: { empresas: { id: string; razon_social: string }[]; alCerrar: () => void;
  alCrear: (r: { id: string; codigo: string; codigo_acceso: string; acceso_vence_en: string }) => void }) {
  const qc = useQueryClient();
  const { puede } = useSesion();
  const maquinas = useQuery({ queryKey: ['maquinas'], queryFn: () => api.get<Maquina[]>('/maquinas') });
  const tipos = useQuery({ queryKey: ['tipos-permiso'], queryFn: () => api.get<TipoPermiso[]>('/permisos-trabajo/tipos') });
  const ahora = new Date(Date.now() + 3600_000); ahora.setMinutes(0, 0, 0);
  const [d, setD] = useState({ empresa_id: '', responsable_id: '', maquina_id: '', titulo: '', descripcion: '', ubicacion: '',
    inicio: aLocal(ahora), fin: aLocal(new Date(ahora.getTime() + 4 * 3600_000)), requiere_loto: false });
  const [tarea, setTarea] = useState<TareaTipo | null>(null);
  const [extras, setExtras] = useState<string[]>([]);
  const deTarea = tarea?.tipos_permiso.map((t) => t.id) ?? [];
  const elegidos = [...new Set([...deTarea, ...extras])];
  const emp = useQuery({ queryKey: ['contratista', d.empresa_id], enabled: !!d.empresa_id,
    queryFn: () => api.get<{ trabajadores: { id: string; nombres: string; apellidos: string; rut: string; activo: boolean; induccion_vencida: boolean }[] }>(`/contratistas/empresas/${d.empresa_id}`) });
  const exigeLoto = !!tarea?.exige_loto || !!tipos.data?.some((t) => elegidos.includes(t.id) && t.exige_loto);
  const m = useMutation({
    mutationFn: () => api.post<{ id: string; codigo: string; codigo_acceso: string; acceso_vence_en: string }>('/contratistas/trabajos', {
      empresa_id: d.empresa_id, responsable_id: d.responsable_id, maquina_id: d.maquina_id, tipos_permiso: elegidos, titulo: d.titulo,
      procedimiento_familia_id: tarea?.familia_id ?? null, matriz_familia_id: tarea?.matriz_familia_id ?? null,
      descripcion: d.descripcion || null, ubicacion: d.ubicacion || null, inicio_previsto: new Date(d.inicio).toISOString(), fin_previsto: new Date(d.fin).toISOString(),
      requiere_loto: d.requiere_loto || exigeLoto }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['trabajos-contratistas'] }); alCrear(r); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Programar trabajo de contratista" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <p style={{ marginTop: 0, color: 'var(--gris-3)' }}>SIGI crea la orden de trabajo y un código de acceso al portal para el responsable de la empresa. La contratista completa su personal y confirma la matriz y el procedimiento; prevención autoriza.</p>
        <MensajeError error={m.error} />
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="tc-emp">Empresa *</label>
            <select id="tc-emp" required value={d.empresa_id} onChange={(x) => setD({ ...d, empresa_id: x.target.value, responsable_id: '' })}>
              <option value="">Elija la empresa</option>{empresas.map((x) => <option key={x.id} value={x.id}>{x.razon_social}</option>)}
            </select></div>
          <div className="campo"><label htmlFor="tc-resp">Responsable en terreno *</label>
            <select id="tc-resp" required value={d.responsable_id} onChange={(x) => setD({ ...d, responsable_id: x.target.value })}>
              <option value="">Elija quién recibe el código</option>
              {emp.data?.trabajadores.filter((w) => w.activo).map((w) => <option key={w.id} value={w.id}>{w.nombres} {w.apellidos}{w.induccion_vencida ? ' (inducción vencida)' : ''}</option>)}
            </select>{e.responsable_id && <span className="error">{e.responsable_id}</span>}
            {emp.data && !emp.data.trabajadores.some((w) => w.activo) && <div className="alerta aviso">
              {emp.data.trabajadores.length ? 'Todo el personal de esta empresa está inactivo. ' : 'Esta empresa no tiene personal registrado. '}
              {puede('contratistas.personal.habilitar') ? 'Actívelo o agréguelo en ' : 'Pida al supervisor de electrocontrol, mecánico o de matricería que lo active en '}
              <Link to={`/app/contratistas/${d.empresa_id}`}>la ficha de la empresa</Link>.</div>}</div>
        </div>
        <div className="campo"><label htmlFor="tc-maq">Máquina o instalación *</label>
          <select id="tc-maq" required value={d.maquina_id} onChange={(x) => { setD({ ...d, maquina_id: x.target.value }); setTarea(null); }}>
            <option value="">Elija la máquina</option>{maquinas.data?.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </select></div>
        <CampoTareaTipo id="tc-tit" maquinaId={d.maquina_id} titulo={d.titulo} tarea={tarea} error={e.titulo}
          alCambiarTitulo={(t) => setD((v) => ({ ...v, titulo: t }))} alElegir={setTarea} />
        {tarea && <ResumenTareaTipo t={tarea} />}
        <fieldset className="campo"><legend>Permisos de trabajo que exige *</legend>
          {tipos.data?.filter((t) => t.activo || deTarea.includes(t.id)).map((t) => {
            const fijo = deTarea.includes(t.id);
            return (
              <label key={t.id} className="casilla">
                <input type="checkbox" checked={elegidos.includes(t.id)} disabled={fijo}
                  onChange={(x) => setExtras(x.target.checked ? [...extras, t.id] : extras.filter((y) => y !== t.id))} />
                {' '}<span>{t.nombre}{t.exige_loto ? ' (exige LOTO)' : ''}{fijo ? ' · lo exige prevención' : ''}</span>
              </label>
            );
          })}
          {e.tipos_permiso && <span className="error">{e.tipos_permiso}</span>}
        </fieldset>
        <div className="campo"><label htmlFor="tc-desc">Detalle</label><textarea id="tc-desc" value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} /></div>
        <div className="campo"><label htmlFor="tc-ubi">Lugar exacto</label><input id="tc-ubi" value={d.ubicacion} onChange={(x) => setD({ ...d, ubicacion: x.target.value })} /></div>
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="tc-ini">Inicio previsto *</label><input id="tc-ini" type="datetime-local" required value={d.inicio} onChange={(x) => setD({ ...d, inicio: x.target.value })} /></div>
          <div className="campo"><label htmlFor="tc-fin">Término previsto *</label><input id="tc-fin" type="datetime-local" required value={d.fin} onChange={(x) => setD({ ...d, fin: x.target.value })} />{e.fin_previsto && <span className="error">{e.fin_previsto}</span>}</div>
        </div>
        {exigeLoto ? <div className="alerta aviso">Este trabajo exige bloqueo LOTO: lo harán los técnicos de turno y cada trabajador contratista pondrá su candado personal.</div>
          : <label className="casilla"><input type="checkbox" checked={d.requiere_loto} onChange={(x) => setD({ ...d, requiere_loto: x.target.checked })} /> El trabajo interviene el equipo: requiere bloqueo LOTO</label>}
        <div className="acciones"><button type="submit" className="btn" disabled={m.isPending || elegidos.length === 0}>{m.isPending ? 'Programando…' : 'Programar y generar código'}</button></div>
      </form>
    </Modal>
  );
}

/** Código de acceso (se muestra una sola vez) con su QR y el enlace al portal. */
function DialogoCodigo({ titulo, codigo, vence, irA, alCerrar }: { titulo: string; codigo: string; vence: string; irA?: string; alCerrar: () => void }) {
  const enlace = `${window.location.origin}/externo?codigo=${codigo.replace('-', '')}`;
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => { void QRCode.toDataURL(enlace, { margin: 1, width: 240 }).then(setQr); }, [enlace]);
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <div style={{ textAlign: 'center' }}>
        <p style={{ marginTop: 0 }}>Entregue este código al responsable de la empresa. Ingresa en el portal de contratistas con <b>su RUT y este código</b>.</p>
        <div className="codigo-acceso mono">{codigo}</div>
        {qr && <img src={qr} alt="QR de ingreso al portal de contratistas" width={240} height={240} />}
        <p style={{ fontSize: '0.85rem', wordBreak: 'break-all' }}>{enlace}</p>
        <div className="alerta aviso">Vigente hasta el {fechaHora(vence)}; por seguridad no se vuelve a mostrar: si se pierde, genere uno nuevo (el anterior deja de servir).</div>
        <div className="acciones" style={{ justifyContent: 'center' }}>
          <button className="btn secundario" onClick={() => window.print()}>Imprimir</button>
          {irA ? <Link className="btn" to={irA} onClick={alCerrar}>Ver el trabajo</Link> : <button className="btn" onClick={alCerrar}>Listo</button>}
        </div>
      </div>
    </Modal>
  );
}

export function SeguridadTrabajo({ s, rutaArchivo }: { s: Seguridad; rutaArchivo: (id: string) => string }) {
  return (
    <div>
      {s.matrices.length === 0 && s.procedimientos.length === 0 && <div className="alerta aviso">La máquina no tiene matriz de riesgo ni procedimiento vigentes publicados por prevención. Prevención lo revisará al autorizar.</div>}
      {s.matrices.map((m) => (
        <div key={m.id} className="tarjeta" style={{ marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}>Matriz de riesgo {m.codigo} v{m.version}: {m.titulo}</h3>
          {m.peligros.length > 0 && <div className="tabla-caja"><table>
            <thead><tr><th>Peligro</th><th>Riesgo</th><th>Nivel</th><th>Controles obligatorios</th></tr></thead>
            <tbody>{m.peligros.map((p) => <tr key={p.id}><td>{p.peligro}</td><td>{p.riesgo}</td><td><span className={`estado ${p.nivel >= 15 ? 'rojo' : p.nivel >= 8 ? 'amarillo' : 'verde'}`}>{p.nivel}</span></td><td>{p.controles}{p.medidas_preventivas ? ` · ${p.medidas_preventivas}` : ''}</td></tr>)}</tbody>
          </table></div>}
        </div>
      ))}
      {s.procedimientos.map((p) => (
        <div key={p.id} className="tarjeta" style={{ marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}>Procedimiento {p.codigo} v{p.version}: {p.nombre_actividad}</h3>
          {p.epp && <p><b>EPP obligatorio:</b> {p.epp}</p>}
          {p.riesgos && <p><b>Riesgos:</b> {p.riesgos}</p>}
          {p.secuencia.length > 0 && <ol>{p.secuencia.map((x, i) => <li key={i}>{x}</li>)}</ol>}
          {p.condiciones_seguridad && <p><b>Condiciones de seguridad:</b> {p.condiciones_seguridad}</p>}
          {p.medidas_preventivas && <p><b>Medidas preventivas:</b> {p.medidas_preventivas}</p>}
          {p.archivo_id && <p><a href={rutaArchivo(p.archivo_id)} target="_blank" rel="noreferrer">Abrir el procedimiento ({p.archivo_nombre})</a></p>}
        </div>
      ))}
      {s.puntos.length > 0 && (
        <div className="tarjeta">
          <h3 style={{ marginTop: 0 }}>Puntos de aislamiento de la máquina</h3>
          {s.puntos.some((p) => p.exigido) && <p style={{ marginTop: 0 }}>Los marcados <span className="estado rojo">Bloquear</span> los exige el procedimiento de prevención para este trabajo.</p>}
          <ul>{s.puntos.map((p) => <li key={p.id}>{p.exigido && <span className="estado rojo" style={{ marginRight: 6 }}>Bloquear</span>}<b>{p.codigo}</b> · energía {ENERGIA[p.tipo_energia] ?? p.tipo_energia.toLowerCase()} · {p.descripcion} ({p.ubicacion}) · {p.dispositivo}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

export function DetalleTrabajoContratista() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['trabajo-contratista', id], queryFn: () => api.get<DetalleTC>(`/contratistas/trabajos/${id}`), refetchInterval: 20_000 });
  const [codigo, setCodigo] = useState<{ codigo_acceso: string; acceso_vence_en: string } | null>(null);
  const [anular, setAnular] = useState(false);
  const [motivo, setMotivo] = useState('');
  const refrescar = () => { for (const k of ['trabajo-contratista', 'trabajos-contratistas']) void qc.invalidateQueries({ queryKey: [k] }); };
  const nuevo = useMutation({ mutationFn: () => api.post<{ codigo_acceso: string; acceso_vence_en: string }>(`/contratistas/trabajos/${id}/codigo`), onSuccess: (r) => { setCodigo(r); refrescar(); } });
  const anu = useMutation({ mutationFn: () => api.post(`/contratistas/trabajos/${id}/anular`, { motivo }), onSuccess: () => { setAnular(false); refrescar(); } });
  if (q.isLoading) return <Cargando />;
  if (!q.data) return <MensajeError error={q.error} />;
  const t = q.data;
  return (
    <div>
      <p><Link to="/app/contratistas">← Contratistas</Link></p>
      <div className="cabecera">
        <div><h1 style={{ marginBottom: 2 }}>Trabajo de contratista {t.codigo}</h1><div>{t.titulo}</div></div>
        <EstadoTrabajoContratista t={t} />
      </div>
      <MensajeError error={nuevo.error} />
      {t.estado === 'ANULADO' && <div className="alerta error">Anulado: {t.motivo_anulacion}</div>}
      {t.permisos.filter((x) => x.permiso_estado === 'CORRECCION').map((x) => <div key={x.tipo_permiso_id} className="alerta aviso">Prevención pidió corregir el permiso de {x.tipo.toLowerCase()}: {x.correccion_motivo}. La contratista lo ve en el portal.</div>)}
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Trabajo</h2>
          <dl className="ficha">
            <dt>Empresa</dt><dd><Link to={`/app/contratistas/${t.empresa_id}`}>{t.empresa}</Link></dd>
            <dt>Responsable</dt><dd>{t.responsable} · <span className="mono">{rutConPuntos(t.responsable_rut)}</span></dd>
            <dt>Máquina</dt><dd><Link to={`/app/maquinas/${t.maquina_id}`}>{t.maquina}</Link>{t.ubicacion ? ` · ${t.ubicacion}` : ''}</dd>
            <dt>Previsto</dt><dd>{fechaHora(t.inicio_previsto)} a {fechaHora(t.fin_previsto)}</dd>
            <dt>Orden</dt><dd><Link className="mono" to={`/app/ordenes/${t.orden_id}`}>{t.orden_codigo}</Link>{t.requiere_loto ? ' · LOTO obligatorio' : ''}</dd>
            <dt>Permisos</dt><dd>
              {t.permisos.map((x) => (
                <div key={x.tipo_permiso_id}>{x.tipo}{x.origen === 'PROCEDIMIENTO' ? ' (lo exige prevención)' : ''}: {x.permiso_trabajo_id
                  ? <><Link className="mono" to={`/app/permisos-trabajo/${x.permiso_trabajo_id}`}>{x.permiso_codigo}</Link> <EstadoPermiso p={{ estado: x.permiso_estado as never, vencido: false }} /></>
                  : 'se solicita cuando la contratista envía'}</div>
              ))}
            </dd>
            <dt>Programó</dt><dd>{t.programado_por}</dd>
            <dt>Acceso al portal</dt><dd>{['CERRADO', 'ANULADO'].includes(t.estado) ? 'Cerrado' : `Código vigente hasta ${fechaHora(t.acceso_vence_en)}`}</dd>
          </dl>
          {t.descripcion && <p style={{ whiteSpace: 'pre-wrap' }}>{t.descripcion}</p>}
          {t.observaciones_contratista && <p><b>Observaciones de la contratista:</b> {t.observaciones_contratista}</p>}
          {t.yo.puede_programar && (
            <div className="acciones">
              <button className="btn secundario" disabled={nuevo.isPending} onClick={() => nuevo.mutate()}>Generar código nuevo</button>
              {['PROGRAMADO', 'ENVIADO'].includes(t.estado) && <button className="btn peligro" onClick={() => setAnular(true)}>Anular trabajo</button>}
            </div>
          )}
        </div>
        <div className="tarjeta">
          <h2>Personal</h2>
          {t.personal.length === 0 ? <p className="vacio">La contratista aún no envía su personal.</p>
            : <ul>{t.personal.map((w) => <li key={w.id}>{w.nombres} {w.apellidos} · <span className="mono">{rutConPuntos(w.rut)}</span>{w.cargo ? ` · ${w.cargo}` : ''}</li>)}</ul>}
          {t.enviado_en && <p style={{ fontSize: '0.85rem' }}>Enviado {fechaHora(t.enviado_en)}; el responsable declaró que su personal conoce la matriz y el procedimiento.</p>}
        </div>
      </div>
      <h2>Seguridad del trabajo</h2>
      <SeguridadTrabajo s={t.seguridad} rutaArchivo={(a) => `/api/archivos/${a}`} />
      <h2>Historial</h2>
      <div className="tabla-caja"><table>
        <thead><tr><th>Hora</th><th>Evento</th><th>Quién</th><th>Detalle</th></tr></thead>
        <tbody>{t.eventos.map((e) => <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td><td>{e.usuario ?? 'Portal contratista'}</td><td>{e.observaciones ?? '—'}</td></tr>)}</tbody>
      </table></div>
      {codigo && <DialogoCodigo titulo={`Código nuevo · ${t.codigo}`} codigo={codigo.codigo_acceso} vence={codigo.acceso_vence_en} alCerrar={() => setCodigo(null)} />}
      {anular && (
        <Modal titulo="Anular trabajo de contratista" alCerrar={() => setAnular(false)}>
          <form onSubmit={(x) => { x.preventDefault(); anu.mutate(); }}>
            <MensajeError error={anu.error} />
            <div className="campo"><label htmlFor="an-motivo">Motivo *</label><textarea id="an-motivo" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} /></div>
            <div className="acciones"><button type="submit" className="btn peligro" disabled={anu.isPending}>Anular</button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}
