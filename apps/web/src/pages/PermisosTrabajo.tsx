import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { CampoCredencial, type Credencial } from '../components/Credencial';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { subirDocumento } from './Preventivo';
import { NOMBRES_ROL_FIRMA } from '@sigi/shared';

type RolFirma = 'SOLICITANTE' | 'SUPERVISOR' | 'ENCARGADO_AREA';
export interface FirmaFormato { rol: RolFirma; etiqueta: string }
export interface TipoPermiso {
  id: string; codigo: string; nombre: string; descripcion: string | null; exige_loto: boolean; requisitos: string[]; documentos: string[]; vigencia_horas: number; activo: boolean;
  formato: string | null; nota: string | null; examen_trabajador: string | null; declaracion_trabajador: string | null; mediciones_atmosfera: boolean;
  vigilancia_minutos: number | null; firmas: FirmaFormato[]; cierre_preguntas: string[];
}
type EstadoPT = 'SOLICITADO' | 'CORRECCION' | 'AUTORIZADO' | 'RECHAZADO' | 'CERRADO' | 'ANULADO';
export interface FilaPermiso {
  id: string; codigo: string; estado: EstadoPT; tipo: string; exige_loto: boolean; maquina: string | null; solicitud_id: string | null; solicitud_codigo: string | null;
  orden_id: string | null; orden_codigo: string | null; descripcion: string; ubicacion: string | null; inicio_previsto: string; fin_previsto: string;
  solicitante: string; solicitado_en: string; autorizado_por_nombre: string | null; autorizado_hasta: string | null; vencido: boolean;
}
export interface DetallePermiso extends FilaPermiso {
  tipo_id: string; maquina_id: string | null; requisitos: { requisito: string; cumple: boolean; respuesta?: 'SI' | 'NA' | null }[]; documentos_exigidos: string[]; vigencia_horas: number;
  formato: string | null; nota: string | null; examen_trabajador: string | null; declaracion_trabajador: string | null; mediciones_atmosfera: boolean; vigilancia_minutos: number | null;
  firmas_formato: FirmaFormato[]; cierre_preguntas: string[]; n_apts: string | null; departamento_solicitante: string | null; personal: 'PROPIO' | 'CONTRATISTA';
  empresa_contratista: string | null; otra_medida: string | null; termino_faena: string | null; vigilancia_inicio: string | null; vigilancia_termino: string | null;
  cierre_respuestas: { pregunta: string; respuesta: 'SI' | 'NO' | 'NA' }[];
  firmas: { rol: RolFirma; usuario_id: string; nombre: string; firmado_en: string; observaciones: string | null }[];
  mediciones: { id: string; medido_en: string; o2: string; lie: string; co: string; h2s: string; otro: string | null; dentro_limites: boolean; registrado_por: string }[];
  faltantes_autorizacion: string[];
  correccion_motivo: string | null; correccion_por_nombre: string | null; correccion_en: string | null; observaciones_prevencion: string | null; autorizado_en: string | null;
  rechazado_por_nombre: string | null; rechazado_en: string | null; motivo_rechazo: string | null; cerrado_por_nombre: string | null; cerrado_en: string | null; observaciones_cierre: string | null;
  archivos: { archivo_id: string; descripcion: string; nombre_original: string; agregado_por: string; agregado_en: string }[];
  trabajadores: { id: string; nombre: string; cargo: string | null; examen: boolean | null; firmado_en: string | null; declaracion_aceptada: boolean }[]; eventos: { id: string; tipo: string; ocurrido_en: string; observaciones: string | null; usuario: string | null }[];
  loto: { id: string; codigo: string; firmado_en: string | null } | null;
  yo: { puede_corregir: boolean; puede_decidir: boolean; puede_cerrar: boolean; puede_anular: boolean; puede_firmar_trabajador: boolean; firmas_posibles: RolFirma[]; puede_medir: boolean };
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
      <p style={{ color: 'var(--gris-3)' }}>Formatos de prevención de riesgos de CHIMOLSA: permisos de trabajo y verificadores operacionales CMPC (altura, espacio confinado, riesgo de incendio, izaje, andamios, sustancias peligrosas, demolición y excavación, bloqueo de energías y otros). Cada trabajador firma, firman el solicitante o supervisor que pide el formato y autoriza solo prevención; un trabajo con un permiso pendiente no puede iniciar.</p>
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
        <thead><tr><th>Tipo</th><th>LOTO</th><th>Medidas de control (SÍ / N/A)</th><th>Firmas y datos del formato</th><th>Vigencia máx.</th><th>Estado</th>{editable && <th />}</tr></thead>
        <tbody>{q.data?.map((t) => (
          <tr key={t.id}>
            <td><b>{t.nombre}</b> <span className="mono" style={{ fontSize: '0.8rem' }}>{t.codigo}</span>{t.formato && <div style={{ fontSize: '0.8rem' }}>{t.formato}</div>}
              {t.descripcion && <div style={{ fontSize: '0.85rem' }}>{t.descripcion}</div>}</td>
            <td>{t.exige_loto ? 'Exige LOTO' : 'No'}</td>
            <td style={{ fontSize: '0.85rem' }}>{t.requisitos.length ? <details><summary>{t.requisitos.length} preguntas</summary><ol style={{ margin: 0, paddingLeft: 18 }}>{t.requisitos.map((r) => <li key={r}>{r}</li>)}</ol></details> : '—'}</td>
            <td style={{ fontSize: '0.85rem' }}>
              <div>Firmas: {[...t.firmas.map((f) => f.etiqueta), 'Prevención de riesgos'].join(' · ')}</div>
              {t.examen_trabajador && <div>Por trabajador: {t.examen_trabajador}</div>}
              {t.declaracion_trabajador && <div>Declaración del trabajador</div>}
              {t.mediciones_atmosfera && <div>Mediciones de atmósfera</div>}
              {t.vigilancia_minutos && <div>Vigilancia posterior: {t.vigilancia_minutos} min</div>}
              {t.documentos.length > 0 && <div>Documentos: {t.documentos.join(', ')}</div>}
            </td>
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
    requisitos: (t?.requisitos ?? []).join('\n'), documentos: (t?.documentos ?? []).join('\n'), vigencia_horas: String(t?.vigencia_horas ?? 12), activo: t?.activo ?? true,
    formato: t?.formato ?? '', nota: t?.nota ?? '', examen_trabajador: t?.examen_trabajador ?? '', declaracion_trabajador: t?.declaracion_trabajador ?? '',
    mediciones_atmosfera: t?.mediciones_atmosfera ?? false, vigilancia_minutos: t?.vigilancia_minutos ? String(t.vigilancia_minutos) : '',
    cierre_preguntas: (t?.cierre_preguntas ?? ['La faena finalizó sin incidentes']).join('\n') });
  const [firmas, setFirmas] = useState<Record<RolFirma, string | null>>({
    SOLICITANTE: t?.firmas.find((f) => f.rol === 'SOLICITANTE')?.etiqueta ?? null, SUPERVISOR: t?.firmas.find((f) => f.rol === 'SUPERVISOR')?.etiqueta ?? null,
    ENCARGADO_AREA: t?.firmas.find((f) => f.rol === 'ENCARGADO_AREA')?.etiqueta ?? null });
  const lineas = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
  const m = useMutation({
    mutationFn: () => {
      const cuerpo = { ...d, descripcion: d.descripcion || null, requisitos: lineas(d.requisitos), documentos: lineas(d.documentos), vigencia_horas: Number(d.vigencia_horas),
        formato: d.formato || null, nota: d.nota || null, examen_trabajador: d.examen_trabajador || null, declaracion_trabajador: d.declaracion_trabajador || null,
        vigilancia_minutos: d.vigilancia_minutos ? Number(d.vigilancia_minutos) : null, cierre_preguntas: lineas(d.cierre_preguntas),
        firmas: (Object.entries(firmas) as [RolFirma, string | null][]).filter(([, et]) => et !== null).map(([rol, etiqueta]) => ({ rol, etiqueta: etiqueta || NOMBRES_ROL_FIRMA[rol] })) };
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
        <div className="campo"><label htmlFor="tp-for">Formato en papel</label><input id="tp-for" value={d.formato} onChange={(x) => setD({ ...d, formato: x.target.value })} placeholder="Ej.: Permiso de trabajo · Riesgo de caída de altura (V3)" /></div>
        <div className="campo"><label htmlFor="tp-nota">Nota o advertencia del formato</label><textarea id="tp-nota" value={d.nota} onChange={(x) => setD({ ...d, nota: x.target.value })} /></div>
        <div className="campo"><label htmlFor="tp-req">Medidas de control (una por línea; el solicitante responde SÍ o N/A)</label><textarea id="tp-req" rows={8} value={d.requisitos} onChange={(x) => setD({ ...d, requisitos: x.target.value })} /></div>
        <fieldset className="campo"><legend>Firmas de autorización además de prevención</legend>
          {(['SOLICITANTE', 'SUPERVISOR', 'ENCARGADO_AREA'] as const).map((rol) => (
            <div key={rol} className="acciones" style={{ marginBottom: 4 }}>
              <label className="casilla"><input type="checkbox" checked={firmas[rol] !== null} onChange={(x) => setFirmas({ ...firmas, [rol]: x.target.checked ? NOMBRES_ROL_FIRMA[rol] : null })} /> {NOMBRES_ROL_FIRMA[rol]}</label>
              {firmas[rol] !== null && <input aria-label={`Texto de la firma ${rol}`} value={firmas[rol] ?? ''} onChange={(x) => setFirmas({ ...firmas, [rol]: x.target.value })} style={{ flex: 1 }} />}
            </div>
          ))}
          {e.firmas && <span className="error">{e.firmas}</span>}
        </fieldset>
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="tp-exa">Examen o calificación por trabajador</label><input id="tp-exa" value={d.examen_trabajador} onChange={(x) => setD({ ...d, examen_trabajador: x.target.value })} placeholder="Ej.: Examen altura física" /></div>
          <div className="campo"><label htmlFor="tp-vigil">Vigilancia posterior al trabajo (minutos)</label><input id="tp-vigil" type="number" min={1} max={480} value={d.vigilancia_minutos} onChange={(x) => setD({ ...d, vigilancia_minutos: x.target.value })} placeholder="Sin vigilancia" /></div>
        </div>
        <div className="campo"><label htmlFor="tp-decl">Declaración que acepta cada trabajador al firmar</label><textarea id="tp-decl" value={d.declaracion_trabajador} onChange={(x) => setD({ ...d, declaracion_trabajador: x.target.value })} /></div>
        <label className="casilla"><input type="checkbox" checked={d.mediciones_atmosfera} onChange={(x) => setD({ ...d, mediciones_atmosfera: x.target.checked })} /> Lleva mediciones de atmósfera (O2, %LIE, CO, H2S): sin una medición dentro de límites no se autoriza</label>
        <div className="campo"><label htmlFor="tp-cie">Preguntas de la verificación final (una por línea)</label><textarea id="tp-cie" rows={3} value={d.cierre_preguntas} onChange={(x) => setD({ ...d, cierre_preguntas: x.target.value })} />{e.cierre_preguntas && <span className="error">{e.cierre_preguntas}</span>}</div>
        <div className="campo"><label htmlFor="tp-doc">Documentos que se deben adjuntar (uno por línea)</label><textarea id="tp-doc" value={d.documentos} onChange={(x) => setD({ ...d, documentos: x.target.value })} /></div>
        <div className="campo"><label htmlFor="tp-vig">Vigencia máxima (horas) *</label><input id="tp-vig" type="number" min={1} max={168} required value={d.vigencia_horas} onChange={(x) => setD({ ...d, vigencia_horas: x.target.value })} />{e.vigencia_horas && <span className="error">{e.vigencia_horas}</span>}</div>
        <label className="casilla"><input type="checkbox" checked={d.activo} onChange={(x) => setD({ ...d, activo: x.target.checked })} /> Activo</label>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}

interface Persona { id: string; nombres: string; apellidos: string }
interface Sugerencia {
  descripcion: string | null; ubicacion: string | null; inicio: string | null; fin: string | null; trabajadores_ids: string[];
  departamento_solicitante: string | null; personal: 'PROPIO' | 'CONTRATISTA'; empresa_contratista: string | null; n_apts: string | null;
  tarea: { tipos_permiso: { id: string; nombre: string; requisitos_na: string[]; pedido: boolean }[] } | null;
  tipo_sugerido: string | null; requisitos_na: string[]; examenes: Record<string, boolean>;
}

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
  const [resp, setResp] = useState<Record<string, 'SI' | 'NA' | null>>(Object.fromEntries((permiso?.requisitos ?? []).map((r) => [r.requisito, r.respuesta ?? (r.cumple ? 'SI' : null)])));
  const [equipo, setEquipo] = useState<string[]>([]);
  const [examenes, setExamenes] = useState<Record<string, boolean>>(Object.fromEntries((permiso?.trabajadores ?? []).filter((t) => t.examen !== null).map((t) => [t.id, !!t.examen])));
  const [enc, setEnc] = useState({ n_apts: permiso?.n_apts ?? '', departamento_solicitante: permiso?.departamento_solicitante ?? '', personal: permiso?.personal ?? 'PROPIO',
    empresa_contratista: permiso?.empresa_contratista ?? '', otra_medida: permiso?.otra_medida ?? '' });
  const [docs, setDocs] = useState<{ f: File; descripcion: string }[]>([]);
  const tipo = tipos.data?.find((t) => t.id === d.tipo_id);
  // Llenado automático (v0.12.0): SIGI propone lo que ya sabe de la falla u orden; el solicitante revisa y firma.
  const origen = new URLSearchParams(Object.entries({ solicitud_id: solicitudId, orden_id: ordenId, maquina_id: maquinaId }).filter((x): x is [string, string] => !!x[1]));
  if (d.tipo_id) origen.set('tipo_id', d.tipo_id);
  const sug = useQuery({ queryKey: ['permiso-sugerencia', origen.toString()], queryFn: () => api.get<Sugerencia>(`/permisos-trabajo/sugerencia?${origen.toString()}`),
    enabled: !permiso && !!(solicitudId || ordenId || maquinaId), staleTime: 60_000 });
  const base = useRef(false); const tipoAplicado = useRef<string | null>(null);
  const [auto, setAuto] = useState<string[]>([]);
  useEffect(() => {
    const x = sug.data; if (!x || permiso) return;
    if (!base.current) {
      base.current = true;
      const hecho: string[] = [];
      setD((v) => ({ ...v, tipo_id: v.tipo_id || x.tipo_sugerido || '', descripcion: v.descripcion || x.descripcion || '', ubicacion: v.ubicacion || x.ubicacion || '',
        inicio: x.inicio ? aLocal(new Date(x.inicio)) : v.inicio, fin: x.fin ? aLocal(new Date(x.fin)) : v.fin }));
      if (x.descripcion) hecho.push('trabajo'); if (x.ubicacion) hecho.push('lugar'); if (x.inicio) hecho.push('fechas');
      if (x.tipo_sugerido) hecho.push('tipo de permiso de la tarea');
      setEnc((v) => ({ ...v, n_apts: v.n_apts || x.n_apts || '', departamento_solicitante: v.departamento_solicitante || x.departamento_solicitante || '',
        personal: x.personal, empresa_contratista: v.empresa_contratista || x.empresa_contratista || '' }));
      if (x.departamento_solicitante) hecho.push('departamento'); if (x.n_apts) hecho.push('N° APTS');
      if (x.trabajadores_ids.length) { setEquipo(x.trabajadores_ids); hecho.push('trabajadores'); }
      setAuto(hecho);
    }
    if (d.tipo_id && tipoAplicado.current !== d.tipo_id && origen.get('tipo_id') === d.tipo_id) {
      tipoAplicado.current = d.tipo_id;
      if (x.requisitos_na.length) setResp(Object.fromEntries(x.requisitos_na.map((r) => [r, 'NA' as const])));
      if (Object.keys(x.examenes).length) setExamenes((v) => ({ ...x.examenes, ...v }));
    }
  }, [sug.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const sinResponder = (tipo?.requisitos ?? []).filter((r) => !resp[r]).length;
  const naDeTarea = sug.data?.requisitos_na.length ?? 0;
  const m = useMutation({
    mutationFn: async () => {
      const archivos = [];
      for (const x of docs) archivos.push({ archivo_id: await subirDocumento(x.f), descripcion: x.descripcion });
      const cuerpo = { descripcion: d.descripcion, ubicacion: d.ubicacion || null, inicio_previsto: new Date(d.inicio).toISOString(), fin_previsto: new Date(d.fin).toISOString(),
        requisitos: (tipo?.requisitos ?? []).map((r) => ({ requisito: r, respuesta: resp[r] ?? null })),
        trabajadores_ids: equipo.filter((k) => personas.data?.some((x) => x.id === k)), archivos,
        examenes: tipo?.examen_trabajador ? examenes : {}, n_apts: enc.n_apts || null, departamento_solicitante: enc.departamento_solicitante || null,
        personal: enc.personal, empresa_contratista: enc.empresa_contratista || null, otra_medida: enc.otra_medida || null };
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
        {auto.length > 0 && <div className="alerta info">SIGI completó solo: {auto.join(', ')}. Revise y corrija si algo no corresponde.</div>}
        <div className="campo"><label htmlFor="pt-tipo">Tipo de permiso *</label>
          <select id="pt-tipo" required disabled={!!permiso} value={d.tipo_id} onChange={(x) => { setD({ ...d, tipo_id: x.target.value }); setResp({}); }}>
            <option value="">Elija el tipo</option>{tipos.data?.filter((t) => t.activo || t.id === d.tipo_id).map((t) => <option key={t.id} value={t.id}>{t.nombre}{t.exige_loto ? ' (exige LOTO)' : ''}</option>)}
          </select>{e.tipo_id && <span className="error">{e.tipo_id}</span>}</div>
        {tipo?.exige_loto && !solicitudId && !ordenId && !permiso && <div className="alerta aviso">Este tipo exige LOTO: solicítelo desde la falla o la orden de trabajo.</div>}
        {tipo?.formato && <p style={{ fontSize: '0.85rem', margin: '0 0 8px' }}>Formato: <b>{tipo.formato}</b></p>}
        {tipo?.nota && <div className="alerta info">{tipo.nota}</div>}
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="pt-apts">N° APTS / ATS</label><input id="pt-apts" value={enc.n_apts} onChange={(x) => setEnc({ ...enc, n_apts: x.target.value })} /></div>
          <div className="campo"><label htmlFor="pt-dep">Departamento solicitante</label><input id="pt-dep" value={enc.departamento_solicitante} onChange={(x) => setEnc({ ...enc, departamento_solicitante: x.target.value })} /></div>
        </div>
        <div className="acciones" style={{ marginBottom: 8 }}>
          <label className="casilla"><input type="radio" name="pt-personal" checked={enc.personal === 'PROPIO'} onChange={() => setEnc({ ...enc, personal: 'PROPIO' })} /> Personal propio</label>
          <label className="casilla"><input type="radio" name="pt-personal" checked={enc.personal === 'CONTRATISTA'} onChange={() => setEnc({ ...enc, personal: 'CONTRATISTA' })} /> Contratista</label>
          {enc.personal === 'CONTRATISTA' && <input aria-label="Empresa contratista" placeholder="Empresa contratista" value={enc.empresa_contratista} onChange={(x) => setEnc({ ...enc, empresa_contratista: x.target.value })} style={{ flex: 1 }} />}
        </div>
        <div className="campo"><label htmlFor="pt-desc">Trabajo a realizar *</label><textarea id="pt-desc" required minLength={3} value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} />{e.descripcion && <span className="error">{e.descripcion}</span>}</div>
        <div className="campo"><label htmlFor="pt-ubi">Lugar exacto</label><input id="pt-ubi" value={d.ubicacion} onChange={(x) => setD({ ...d, ubicacion: x.target.value })} /></div>
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="pt-ini">Inicio previsto *</label><input id="pt-ini" type="datetime-local" required value={d.inicio} onChange={(x) => setD({ ...d, inicio: x.target.value })} /></div>
          <div className="campo"><label htmlFor="pt-fin">Término previsto *</label><input id="pt-fin" type="datetime-local" required value={d.fin} onChange={(x) => setD({ ...d, fin: x.target.value })} />{e.fin_previsto && <span className="error">{e.fin_previsto}</span>}</div>
        </div>
        {tipo && tipo.requisitos.length > 0 && (
          <fieldset className="campo"><legend>Medidas de control (responda SÍ o N/A en cada una)</legend>
            {naDeTarea > 0 && <p style={{ margin: '0 0 6px', fontSize: '0.85rem' }}>Prevención dejó {naDeTarea} medida{naDeTarea === 1 ? '' : 's'} en N/A para esta tarea.</p>}
            <div className="acciones" style={{ marginBottom: 6 }}>
              <button type="button" className="btn secundario chico" disabled={sinResponder === 0}
                onClick={() => setResp({ ...Object.fromEntries((tipo?.requisitos ?? []).map((r) => [r, 'SI' as const])), ...Object.fromEntries(Object.entries(resp).filter(([, v]) => v === 'NA')) })}>
                Confirmar todas SÍ{sinResponder ? ` (${sinResponder} sin responder)` : ''}</button>
              <small style={{ color: 'var(--gris-3)' }}>Marca SÍ en las que falten; las N/A se mantienen. Confírmelo en terreno: su clave lo respalda.</small>
            </div>
            <table className="medidas"><tbody>{tipo.requisitos.map((r, i) => (
              <tr key={r}><td>{i + 1}. {r}</td>
                <td><label className="casilla"><input type="radio" name={`req-${i}`} checked={resp[r] === 'SI'} onChange={() => setResp({ ...resp, [r]: 'SI' })} /> SÍ</label></td>
                <td><label className="casilla"><input type="radio" name={`req-${i}`} checked={resp[r] === 'NA'} onChange={() => setResp({ ...resp, [r]: 'NA' })} /> N/A</label></td></tr>
            ))}</tbody></table>
            <div className="campo"><label htmlFor="pt-otra">Otra medida (especificar)</label><input id="pt-otra" value={enc.otra_medida} onChange={(x) => setEnc({ ...enc, otra_medida: x.target.value })} /></div>
          </fieldset>
        )}
        {maq && (
          <fieldset className="campo"><legend>Personas que trabajan bajo el permiso{permiso?.trabajadores.length ? ` (ya: ${permiso.trabajadores.map((t) => t.nombre).join(', ')})` : ''}</legend>
            {personas.data?.filter((p) => !permiso?.trabajadores.some((t) => t.id === p.id)).map((p) => (
              <div key={p.id} className="acciones">
                <label className="casilla"><input type="checkbox" checked={equipo.includes(p.id)} onChange={(x) => setEquipo(x.target.checked ? [...equipo, p.id] : equipo.filter((k) => k !== p.id))} /> {p.nombres} {p.apellidos}</label>
                {tipo?.examen_trabajador && equipo.includes(p.id) && <label className="casilla"><input type="checkbox" checked={!!examenes[p.id]} onChange={(x) => setExamenes({ ...examenes, [p.id]: x.target.checked })} /> {tipo.examen_trabajador} al día</label>}
              </div>
            ))}
            {tipo?.examen_trabajador && permiso?.trabajadores.map((t) => (
              <label key={t.id} className="casilla"><input type="checkbox" checked={!!examenes[t.id]} onChange={(x) => setExamenes({ ...examenes, [t.id]: x.target.checked })} /> {t.nombre}: {tipo.examen_trabajador} al día</label>
            ))}
            <small style={{ color: 'var(--gris-3)' }}>Cada persona firma el permiso desde su usuario antes de que prevención lo autorice.</small>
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

type Dialogo = 'corregir' | 'autorizar' | 'correccion' | 'rechazar' | 'cerrar' | 'anular' | 'firma-trabajador' | 'medicion' | RolFirma | null;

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
  if (p.yo.puede_firmar_trabajador) botones.unshift(<button key="ft" className="btn exito" onClick={() => setDialogo('firma-trabajador')}>Firmar como trabajador</button>);
  for (const rol of p.yo.firmas_posibles) {
    const f = p.firmas_formato.find((x) => x.rol === rol);
    botones.unshift(<button key={rol} className="btn exito" onClick={() => setDialogo(rol)}>Firmar: {f?.etiqueta ?? rol}</button>);
  }
  if (p.yo.puede_medir) botones.push(<button key="med" className="btn secundario" onClick={() => setDialogo('medicion')}>Registrar medición de atmósfera</button>);
  botones.push(<Link key="imp" className="btn secundario" to={`/app/permisos-trabajo/${p.id}/imprimir`}>Ver formato para imprimir</Link>);
  const faltan = p.requisitos.filter((r) => !r.cumple).length;
  return (
    <div>
      <div className="cabecera">
        <div><h1 style={{ marginBottom: 2 }}>Permiso {p.codigo}</h1><div>{p.tipo} · {p.descripcion}</div>{p.formato && <div style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>{p.formato}</div>}</div>
        <EstadoPermiso p={p} />
      </div>
      <div className="panel-accion">
        <h2 style={{ marginTop: 0 }}>Acciones</h2>
        {aviso && <div className="alerta ok">{aviso}</div>}
        {p.estado === 'CORRECCION' && <div className="alerta aviso">{p.correccion_por_nombre} pidió corregir ({fechaHora(p.correccion_en)}): {p.correccion_motivo}</div>}
        {p.estado === 'SOLICITADO' && faltan > 0 && <div className="alerta aviso">Hay {faltan} medida(s) de control sin responder: no se puede autorizar sin corrección.</div>}
        {p.estado === 'SOLICITADO' && p.faltantes_autorizacion.length > 0 && <div className="alerta aviso">Antes de la autorización de prevención falta: {p.faltantes_autorizacion.join('; ')}.</div>}
        {p.nota && <div className="alerta info">{p.nota}</div>}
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
          {p.n_apts && <p><b>N° APTS / ATS:</b> {p.n_apts}</p>}
          {p.departamento_solicitante && <p><b>Departamento solicitante:</b> {p.departamento_solicitante}</p>}
          <p><b>Personal:</b> {p.personal === 'CONTRATISTA' ? `Contratista${p.empresa_contratista ? ` (${p.empresa_contratista})` : ''}` : 'Propio'}</p>
          {p.loto && <p><b>LOTO del trabajo:</b> {p.loto.codigo} · {p.loto.firmado_en ? 'firmado' : 'en curso'}</p>}
        </div>
        <div className="tarjeta">
          <h2>Autorización</h2>
          {p.autorizado_en ? <p><b>Autorizó:</b> {p.autorizado_por_nombre} · {fechaHora(p.autorizado_en)}<br /><b>Vigente hasta:</b> {fechaHora(p.autorizado_hasta)}{p.vencido ? ' (vencido)' : ''}</p>
            : <p style={{ color: 'var(--gris-3)' }}>Pendiente de prevención (vigencia máxima del tipo: {p.vigencia_horas} h).</p>}
          <ul className="lista-limpia">
            {p.firmas_formato.map((f) => {
              const x = p.firmas.find((y) => y.rol === f.rol);
              return <li key={f.rol}>{x ? <span className="estado verde">Firmado</span> : <span className="estado amarillo">Pendiente</span>} {f.etiqueta}{x ? `: ${x.nombre} · ${fechaHora(x.firmado_en)}${x.observaciones ? ` · ${x.observaciones}` : ''}` : ''}</li>;
            })}
            <li>{p.autorizado_en ? <span className="estado verde">Firmado</span> : <span className="estado amarillo">Pendiente</span>} Prevención de riesgos</li>
          </ul>
          {p.observaciones_prevencion && <p><b>Observaciones de prevención:</b> {p.observaciones_prevencion}</p>}
          {p.rechazado_en && <div className="alerta error">Rechazado por {p.rechazado_por_nombre} · {fechaHora(p.rechazado_en)}: {p.motivo_rechazo}</div>}
          {p.cerrado_en && <p><b>{p.estado === 'ANULADO' ? 'Anuló' : 'Cerró'}:</b> {p.cerrado_por_nombre} · {fechaHora(p.cerrado_en)}{p.observaciones_cierre ? ` · ${p.observaciones_cierre}` : ''}</p>}
          {p.cierre_respuestas.length > 0 && <ul className="lista-limpia">{p.cierre_respuestas.map((r) => (
            <li key={r.pregunta}><span className={`estado ${r.respuesta === 'NO' ? 'rojo' : 'verde'}`}>{r.respuesta === 'NA' ? 'N/A' : r.respuesta === 'SI' ? 'Sí' : 'No'}</span> {r.pregunta}</li>
          ))}</ul>}
          {p.vigilancia_termino && <p><b>Vigilancia:</b> {fechaHora(p.vigilancia_inicio)} a {fechaHora(p.vigilancia_termino)}</p>}
        </div>
      </div>
      <div className="rejilla">
        <div className="tarjeta"><h2>Medidas de control</h2>
          {p.requisitos.length === 0 ? <p className="vacio">El tipo no define medidas de control.</p> : <ol className="lista-limpia">{p.requisitos.map((r) => (
            <li key={r.requisito}>{!r.cumple ? <span className="estado rojo">Sin responder</span> : (r.respuesta ?? 'SI') === 'NA' ? <span className="estado gris">N/A</span> : <span className="estado verde">SÍ</span>} {r.requisito}</li>
          ))}</ol>}
          {p.otra_medida && <p><b>Otra:</b> {p.otra_medida}</p>}
        </div>
        <div className="tarjeta"><h2>Documentos</h2>
          {p.documentos_exigidos.length > 0 && <p style={{ fontSize: '0.85rem' }}>Exigidos por el tipo: {p.documentos_exigidos.join(', ')}</p>}
          {p.archivos.length === 0 ? <p className="vacio">Sin documentos adjuntos.</p> : <ul>{p.archivos.map((a) => (
            <li key={a.archivo_id}><a href={`/api/archivos/${a.archivo_id}`} target="_blank" rel="noreferrer">{a.descripcion}</a> · {a.nombre_original} · {a.agregado_por}</li>
          ))}</ul>}
        </div>
      </div>
      <div className="tarjeta"><h2>Personas que realizarán el trabajo</h2>
        {p.trabajadores.length === 0 ? <p className="vacio">Sin trabajadores internos registrados (en trabajos de contratistas, firman en el portal).</p> : (
          <div className="tabla-caja"><table>
            <thead><tr><th>Nombre</th><th>Cargo</th>{p.examen_trabajador && <th>{p.examen_trabajador}</th>}<th>Firma</th></tr></thead>
            <tbody>{p.trabajadores.map((t) => (
              <tr key={t.id}><td>{t.nombre}</td><td>{t.cargo ?? '—'}</td>{p.examen_trabajador && <td>{t.examen === null ? '—' : t.examen ? 'Sí' : 'No'}</td>}
                <td>{t.firmado_en ? <span className="estado verde">Firmó {fechaHora(t.firmado_en)}{t.declaracion_aceptada ? ' · aceptó la declaración' : ''}</span> : <span className="estado amarillo">Pendiente</span>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {p.mediciones_atmosfera && (
        <div className="tarjeta"><h2>Mediciones de atmósfera</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Límites: O2 18,5 a 23,5 % · gases inflamables 0 % LIE · CO 0 ppm · H2S 0 ppm.</p>
          {p.mediciones.length === 0 ? <p className="vacio">Sin mediciones: no se puede autorizar.</p> : (
            <div className="tabla-caja"><table>
              <thead><tr><th>Hora</th><th>O2 (%)</th><th>%LIE</th><th>CO (ppm)</th><th>H2S (ppm)</th><th>Otro</th><th>Resultado</th><th>Registró</th></tr></thead>
              <tbody>{p.mediciones.map((m) => (
                <tr key={m.id}><td>{fechaHora(m.medido_en)}</td><td>{Number(m.o2)}</td><td>{Number(m.lie)}</td><td>{Number(m.co)}</td><td>{Number(m.h2s)}</td><td>{m.otro ?? '—'}</td>
                  <td>{m.dentro_limites ? <span className="estado verde">Dentro de límites</span> : <span className="estado rojo">Fuera de límites</span>}</td><td>{m.registrado_por}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Fecha y hora</th><th>Evento</th><th>Responsable</th><th>Observaciones</th></tr></thead>
        <tbody>{p.eventos.map((e) => <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td><td>{e.usuario ?? 'SIGI'}</td><td>{e.observaciones ?? '—'}</td></tr>)}</tbody>
      </table></div>

      {dialogo === 'corregir' && <DialogoPermiso permiso={p} alCerrar={() => { setDialogo(null); void q.refetch(); }} />}
      {dialogo === 'autorizar' && <DialogoFirma titulo={`Autorizar ${p.codigo}`} ruta={`/permisos-trabajo/${p.id}/autorizar`} boton="Autorizar" alListo={() => listo('Permiso autorizado: se avisó al solicitante y a quienes trabajan bajo él.')} alCerrar={() => setDialogo(null)}
        casilla={{ clave: 'revisado', texto: 'Revisé la documentación y las condiciones del trabajo en terreno' }} vigencia={p.vigencia_horas} />}
      {dialogo === 'cerrar' && <DialogoCierre p={p} alListo={() => listo('Permiso cerrado.')} alCerrar={() => setDialogo(null)} />}
      {(dialogo === 'SOLICITANTE' || dialogo === 'SUPERVISOR' || dialogo === 'ENCARGADO_AREA') && (
        <DialogoFirma titulo={`Firmar: ${p.firmas_formato.find((f) => f.rol === dialogo)?.etiqueta ?? dialogo}`} ruta={`/permisos-trabajo/${p.id}/firmar`} boton="Firmar" extra={{ rol: dialogo }}
          alListo={() => listo('Firma registrada.')} alCerrar={() => setDialogo(null)} casilla={{ clave: 'conforme', texto: 'Revisé las medidas de control y las condiciones del trabajo' }} />
      )}
      {dialogo === 'firma-trabajador' && <DialogoFirmaTrabajador p={p} alListo={() => listo('Su firma quedó registrada en el permiso.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'medicion' && <DialogoMedicion id={p.id} alListo={() => listo('Medición registrada.')} alCerrar={() => setDialogo(null)} />}
      {(dialogo === 'correccion' || dialogo === 'rechazar' || dialogo === 'anular') && (
        <DialogoMotivo titulo={dialogo === 'correccion' ? 'Pedir corrección' : dialogo === 'rechazar' ? 'Rechazar permiso' : 'Anular permiso'} ruta={`/permisos-trabajo/${p.id}/${dialogo}`}
          alListo={() => listo(dialogo === 'correccion' ? 'Corrección pedida al solicitante.' : dialogo === 'rechazar' ? 'Permiso rechazado.' : 'Permiso anulado.')} alCerrar={() => setDialogo(null)} />
      )}
    </div>
  );
}

function DialogoFirma({ titulo, ruta, boton, casilla, vigencia, extra, alListo, alCerrar }: {
  titulo: string; ruta: string; boton: string; casilla: { clave: string; texto: string }; vigencia?: number; extra?: Record<string, unknown>; alListo: () => void; alCerrar: () => void;
}) {
  const [ok, setOk] = useState(false); const [obs, setObs] = useState(''); const [horas, setHoras] = useState(String(vigencia ?? '')); const [cred, setCred] = useState<Credencial>({});
  const m = useMutation({ mutationFn: () => api.post(ruta, { ...extra, credencial: cred, [casilla.clave]: ok, observaciones: obs || null, ...(vigencia ? { vigencia_horas: Number(horas) } : {}) }), onSuccess: alListo });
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

/** Firma del trabajador: conoce los riesgos y medidas de control y, si el formato la tiene, acepta la declaración. */
function DialogoFirmaTrabajador({ p, alListo, alCerrar }: { p: DetallePermiso; alListo: () => void; alCerrar: () => void }) {
  const [conoce, setConoce] = useState(false); const [decl, setDecl] = useState(false); const [cred, setCred] = useState<Credencial>({});
  const m = useMutation({ mutationFn: () => api.post(`/permisos-trabajo/${p.id}/firma-trabajador`, { credencial: cred, conoce_riesgos: conoce, declaracion: decl }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={`Firmar ${p.codigo} como trabajador`} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <label className="casilla"><input type="checkbox" required checked={conoce} onChange={(x) => setConoce(x.target.checked)} /> Conozco los riesgos y las medidas de control de esta actividad</label>
        {p.declaracion_trabajador && <label className="casilla"><input type="checkbox" required checked={decl} onChange={(x) => setDecl(x.target.checked)} /> {p.declaracion_trabajador}</label>}
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>Firmar</button>
      </form>
    </Modal>
  );
}

function DialogoMedicion({ id, alListo, alCerrar }: { id: string; alListo: () => void; alCerrar: () => void }) {
  const [d, setD] = useState({ medido_en: aLocal(new Date()), o2: '', lie: '0', co: '0', h2s: '0', otro: '' });
  const m = useMutation({ mutationFn: () => api.post(`/permisos-trabajo/${id}/mediciones`, { medido_en: new Date(d.medido_en).toISOString(), o2: Number(d.o2), lie: Number(d.lie),
    co: Number(d.co), h2s: Number(d.h2s), otro: d.otro || null }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  const num = (k: 'o2' | 'lie' | 'co' | 'h2s', etiqueta: string) => (
    <div className="campo"><label htmlFor={`md-${k}`}>{etiqueta} *</label><input id={`md-${k}`} type="number" step="0.1" min={0} required value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} />{e[k] && <span className="error">{e[k]}</span>}</div>
  );
  return (
    <Modal titulo="Medición de atmósfera" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="md-hora">Hora *</label><input id="md-hora" type="datetime-local" required value={d.medido_en} onChange={(x) => setD({ ...d, medido_en: x.target.value })} /></div>
        <div className="rejilla-2">{num('o2', 'Oxígeno O2 (%)')}{num('lie', 'Gases inflamables (%LIE)')}{num('co', 'Monóxido de carbono CO (ppm)')}{num('h2s', 'Sulfuro de hidrógeno H2S (ppm)')}</div>
        <div className="campo"><label htmlFor="md-otro">Otros gases</label><input id="md-otro" value={d.otro} onChange={(x) => setD({ ...d, otro: x.target.value })} /></div>
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Límites: O2 18,5 a 23,5 % · 0 % LIE · CO 0 ppm · H2S 0 ppm. Una medición fuera de límites avisa de inmediato al equipo y a prevención.</p>
        <button className="btn" type="submit" disabled={m.isPending}>Registrar medición</button>
      </form>
    </Modal>
  );
}

/** Cierre: verificación final del formato (un NO exige informar lo ocurrido) y la vigilancia contra incendio cuando corresponde. */
function DialogoCierre({ p, alListo, alCerrar }: { p: DetallePermiso; alListo: () => void; alCerrar: () => void }) {
  const [r, setR] = useState<Record<string, 'SI' | 'NO' | 'NA'>>({});
  const [ok, setOk] = useState(false); const [obs, setObs] = useState(''); const [cred, setCred] = useState<Credencial>({});
  const ahora = new Date();
  const [vig, setVig] = useState({ termino: aLocal(new Date(ahora.getTime() - (p.vigilancia_minutos ?? 0) * 60_000)), inicio: aLocal(new Date(ahora.getTime() - (p.vigilancia_minutos ?? 0) * 60_000)), fin: aLocal(ahora) });
  const m = useMutation({ mutationFn: () => api.post(`/permisos-trabajo/${p.id}/cerrar`, { credencial: cred, area_normalizada: ok, observaciones: obs || null,
    cierre_respuestas: p.cierre_preguntas.map((pregunta) => ({ pregunta, respuesta: r[pregunta] })),
    ...(p.vigilancia_minutos ? { termino_faena: new Date(vig.termino).toISOString(), vigilancia_inicio: new Date(vig.inicio).toISOString(), vigilancia_termino: new Date(vig.fin).toISOString() } : {}) }),
    onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  const hayNo = Object.values(r).includes('NO');
  return (
    <Modal titulo={`Cerrar ${p.codigo} · verificación final`} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        {p.cierre_preguntas.map((q, i) => (
          <div key={q} className="campo"><div>{q}</div>
            <div className="acciones">{(['SI', 'NO', 'NA'] as const).map((v) => (
              <label key={v} className="casilla"><input type="radio" name={`ci-${i}`} required checked={r[q] === v} onChange={() => setR({ ...r, [q]: v })} /> {v === 'SI' ? 'Sí' : v === 'NO' ? 'No' : 'N/A'}</label>
            ))}</div>
          </div>
        ))}
        {p.vigilancia_minutos && (
          <fieldset className="campo"><legend>Vigilancia contra incendio (mínimo {p.vigilancia_minutos} minutos después del término)</legend>
            <div className="campo"><label htmlFor="ci-term">Término de la faena *</label><input id="ci-term" type="datetime-local" required value={vig.termino} onChange={(x) => setVig({ ...vig, termino: x.target.value })} /></div>
            <div className="rejilla-2">
              <div className="campo"><label htmlFor="ci-vi">Inicio vigilancia *</label><input id="ci-vi" type="datetime-local" required value={vig.inicio} onChange={(x) => setVig({ ...vig, inicio: x.target.value })} /></div>
              <div className="campo"><label htmlFor="ci-vt">Término vigilancia *</label><input id="ci-vt" type="datetime-local" required value={vig.fin} onChange={(x) => setVig({ ...vig, fin: x.target.value })} /></div>
            </div>
          </fieldset>
        )}
        <label className="casilla"><input type="checkbox" required checked={ok} onChange={(x) => setOk(x.target.checked)} /> El trabajo terminó y el área quedó normalizada</label>
        <div className="campo"><label htmlFor="ci-obs">{hayNo ? 'Informe lo ocurrido *' : 'Observaciones'}</label><textarea id="ci-obs" required={hayNo} value={obs} onChange={(x) => setObs(x.target.value)} />{e.observaciones && <span className="error">{e.observaciones}</span>}</div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn" type="submit" disabled={m.isPending}>Cerrar permiso</button>
      </form>
    </Modal>
  );
}
