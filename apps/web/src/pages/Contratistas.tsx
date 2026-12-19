import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { subirDocumento } from './Preventivo';
import { rutConPuntos } from '../lib/rut';
import { TrabajosContratistas } from './TrabajosContratistas';

type EstadoEmpresa = 'PENDIENTE' | 'ACTIVA' | 'SUSPENDIDA';
interface FilaEmpresa {
  id: string; rut: string; razon_social: string; nombre_fantasia: string | null; contacto_nombre: string; contacto_telefono: string | null; contacto_correo: string | null;
  estado: EstadoEmpresa; creado_en: string; trabajadores: number; documentos_vencidos: number;
}
interface Trabajador {
  id: string; rut: string; nombres: string; apellidos: string; cargo: string | null; telefono: string | null; induccion_vigente_hasta: string | null;
  induccion_vencida: boolean; activo: boolean; observaciones: string | null;
}
interface Empresa extends FilaEmpresa {
  giro: string | null; motivo_estado: string | null; observaciones: string | null; aprobada_por_nombre: string | null; aprobada_en: string | null;
  trabajadores_lista?: never;
}
interface DetalleEmpresa extends Omit<Empresa, 'trabajadores'> {
  trabajadores: Trabajador[];
  documentos: { id: string; archivo_id: string; descripcion: string; vence_en: string | null; agregado_en: string; nombre_original: string; trabajador: string | null; vencido: boolean }[];
}

const NOMBRE_ESTADO: Record<EstadoEmpresa, string> = { PENDIENTE: 'Por aprobar', ACTIVA: 'Activa', SUSPENDIDA: 'Suspendida' };
const COLOR_ESTADO: Record<EstadoEmpresa, string> = { PENDIENTE: 'amarillo', ACTIVA: 'verde', SUSPENDIDA: 'rojo' };
const dia = (v: string | null) => (v ? v.slice(0, 10).split('-').reverse().join('-') : '—');

/** Registro de empresas contratistas y su personal (sección 11, etapa 6). */
export function Contratistas() {
  const { puede } = useSesion();
  const gestiona = puede('admin.contratistas.gestionar');
  const [nueva, setNueva] = useState(false);
  const [pestana, setPestana] = useState<'trabajos' | 'empresas'>('trabajos');
  const q = useQuery({ queryKey: ['contratistas'], queryFn: () => api.get<FilaEmpresa[]>('/contratistas/empresas') });
  return (
    <div>
      <h1>Contratistas</h1>
      <p style={{ color: 'var(--gris-3)' }}>Trabajos de empresas contratistas con su acceso al portal, y el registro de empresas, personal autorizado, inducciones y documentos. Solo una empresa activa puede ingresar a planta.</p>
      <div className="pestanas">
        <button className={pestana === 'trabajos' ? 'activa' : ''} onClick={() => setPestana('trabajos')}>Trabajos</button>
        <button className={pestana === 'empresas' ? 'activa' : ''} onClick={() => setPestana('empresas')}>Empresas{q.data?.some((e) => e.estado === 'PENDIENTE') ? ' (por aprobar)' : ''}</button>
      </div>
      {pestana === 'trabajos' ? <TrabajosContratistas empresas={q.data ?? []} /> : <>
      {gestiona && <div className="acciones" style={{ marginBottom: 12 }}><button className="btn" onClick={() => setNueva(true)}>Registrar empresa</button></div>}
      {q.isLoading ? <Cargando /> : <MensajeError error={q.error} />}
      {q.data && (
        <div className="tabla-caja"><table>
          <thead><tr><th>Empresa</th><th>RUT</th><th>Contacto</th><th>Personal activo</th><th>Documentos</th><th>Estado</th></tr></thead>
          <tbody>
            {q.data.length === 0 && <tr><td colSpan={6} className="vacio">No hay empresas contratistas registradas.</td></tr>}
            {q.data.map((e) => (
              <tr key={e.id}>
                <td><Link to={`/app/contratistas/${e.id}`}>{e.razon_social}</Link>{e.nombre_fantasia ? <div style={{ fontSize: '0.8rem' }}>{e.nombre_fantasia}</div> : null}</td>
                <td className="mono">{rutConPuntos(e.rut)}</td>
                <td>{e.contacto_nombre}{e.contacto_telefono ? ` · ${e.contacto_telefono}` : ''}</td>
                <td>{e.trabajadores}</td>
                <td>{e.documentos_vencidos > 0 ? <span className="estado rojo">{e.documentos_vencidos} vencido(s)</span> : 'Al día'}</td>
                <td><span className={`estado ${COLOR_ESTADO[e.estado]}`}>{NOMBRE_ESTADO[e.estado]}</span></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      </>}
      {nueva && <DialogoEmpresa alCerrar={() => setNueva(false)} />}
    </div>
  );
}

function DialogoEmpresa({ empresa, alCerrar }: { empresa?: DetalleEmpresa; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({
    rut: empresa?.rut ?? '', razon_social: empresa?.razon_social ?? '', nombre_fantasia: empresa?.nombre_fantasia ?? '', giro: empresa?.giro ?? '',
    contacto_nombre: empresa?.contacto_nombre ?? '', contacto_telefono: empresa?.contacto_telefono ?? '', contacto_correo: empresa?.contacto_correo ?? '', observaciones: empresa?.observaciones ?? '',
  });
  const m = useMutation({
    mutationFn: () => {
      const cuerpo = { ...d, nombre_fantasia: d.nombre_fantasia || null, giro: d.giro || null, contacto_telefono: d.contacto_telefono || null, contacto_correo: d.contacto_correo || null, observaciones: d.observaciones || null };
      return empresa ? api.put(`/contratistas/empresas/${empresa.id}`, cuerpo) : api.post('/contratistas/empresas', cuerpo);
    },
    onSuccess: () => { for (const k of ['contratistas', 'contratista']) void qc.invalidateQueries({ queryKey: [k] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  const campo = (k: keyof typeof d, etiqueta: string, req = false, tipo = 'text') => (
    <div className="campo"><label htmlFor={`ec-${k}`}>{etiqueta}{req ? ' *' : ''}</label>
      <input id={`ec-${k}`} type={tipo} required={req} value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} />{e[k] && <span className="error">{e[k]}</span>}</div>
  );
  return (
    <Modal titulo={empresa ? `Editar ${empresa.razon_social}` : 'Registrar empresa contratista'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="rejilla-2">{campo('rut', 'RUT de la empresa (ej. 76.086.428-5)', true)}{campo('razon_social', 'Razón social', true)}</div>
        <div className="rejilla-2">{campo('nombre_fantasia', 'Nombre de fantasía')}{campo('giro', 'Giro o especialidad')}</div>
        <div className="rejilla-2">{campo('contacto_nombre', 'Responsable o contacto', true)}{campo('contacto_telefono', 'Teléfono')}</div>
        {campo('contacto_correo', 'Correo', false, 'email')}
        <div className="campo"><label htmlFor="ec-obs">Observaciones</label><textarea id="ec-obs" value={d.observaciones} onChange={(x) => setD({ ...d, observaciones: x.target.value })} /></div>
        <div className="acciones"><button type="submit" className="btn" disabled={m.isPending}>{m.isPending ? 'Guardando…' : 'Guardar'}</button></div>
      </form>
    </Modal>
  );
}

export function DetalleContratista() {
  const { id } = useParams();
  const { puede } = useSesion();
  const gestiona = puede('admin.contratistas.gestionar');
  const habilita = puede('contratistas.personal.habilitar');
  const editaPersonal = gestiona || habilita;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['contratista', id], queryFn: () => api.get<DetalleEmpresa>(`/contratistas/empresas/${id}`) });
  const [editar, setEditar] = useState(false);
  const [trab, setTrab] = useState<Trabajador | 'nuevo' | null>(null);
  const [doc, setDoc] = useState(false);
  const [suspender, setSuspender] = useState(false);
  const estado = useMutation({
    mutationFn: (cuerpo: { estado: 'ACTIVA' | 'SUSPENDIDA'; motivo?: string }) => api.post(`/contratistas/empresas/${id}/estado`, cuerpo),
    onSuccess: () => { for (const k of ['contratistas', 'contratista']) void qc.invalidateQueries({ queryKey: [k] }); setSuspender(false); },
  });
  if (q.isLoading) return <Cargando />;
  if (!q.data) return <MensajeError error={q.error} />;
  const e = q.data;
  return (
    <div>
      <p><Link to="/app/contratistas">← Contratistas</Link></p>
      <h1>{e.razon_social} <span className={`estado ${COLOR_ESTADO[e.estado]}`}>{NOMBRE_ESTADO[e.estado]}</span></h1>
      <MensajeError error={estado.error} />
      {e.estado === 'SUSPENDIDA' && <div className="alerta error">Suspendida: {e.motivo_estado ?? 'sin motivo registrado'}. No puede ingresar a planta.</div>}
      {e.estado === 'PENDIENTE' && <div className="alerta aviso">La empresa pidió su registro desde el portal. Revise sus datos y apruébela para que pueda ingresar.</div>}
      <div className="tarjeta">
        <dl className="ficha">
          <dt>RUT</dt><dd className="mono">{rutConPuntos(e.rut)}</dd>
          {e.nombre_fantasia && <><dt>Nombre de fantasía</dt><dd>{e.nombre_fantasia}</dd></>}
          {e.giro && <><dt>Giro</dt><dd>{e.giro}</dd></>}
          <dt>Responsable</dt><dd>{e.contacto_nombre}{e.contacto_telefono ? ` · ${e.contacto_telefono}` : ''}{e.contacto_correo ? ` · ${e.contacto_correo}` : ''}</dd>
          {e.aprobada_por_nombre && <><dt>Aprobada por</dt><dd>{e.aprobada_por_nombre}{e.aprobada_en ? `, ${fechaHora(e.aprobada_en)}` : ''}</dd></>}
          {e.observaciones && <><dt>Observaciones</dt><dd>{e.observaciones}</dd></>}
        </dl>
        {gestiona && (
          <div className="acciones">
            <button className="btn secundario" onClick={() => setEditar(true)}>Editar datos</button>
            {e.estado === 'PENDIENTE' && <button className="btn" disabled={estado.isPending} onClick={() => estado.mutate({ estado: 'ACTIVA' })}>Aprobar empresa</button>}
            {e.estado === 'SUSPENDIDA' && <button className="btn" disabled={estado.isPending} onClick={() => estado.mutate({ estado: 'ACTIVA' })}>Reactivar</button>}
            {e.estado !== 'SUSPENDIDA' && <button className="btn peligro" onClick={() => setSuspender(true)}>Suspender</button>}
          </div>
        )}
      </div>

      <h2>Personal autorizado</h2>
      <p style={{ color: 'var(--gris-3)' }}>Activa al personal el supervisor de electrocontrol, mecánico o de matricería. Solo una persona activa y con inducción vigente puede trabajar en planta.</p>
      {editaPersonal && <div className="acciones" style={{ marginBottom: 8 }}><button className="btn" onClick={() => setTrab('nuevo')}>Agregar trabajador</button></div>}
      <div className="tabla-caja"><table>
        <thead><tr><th>RUT</th><th>Nombre</th><th>Cargo</th><th>Inducción vigente hasta</th><th>Estado</th>{editaPersonal && <th />}</tr></thead>
        <tbody>
          {e.trabajadores.length === 0 && <tr><td colSpan={6} className="vacio">Sin personal registrado.</td></tr>}
          {e.trabajadores.map((t) => (
            <tr key={t.id}>
              <td className="mono">{rutConPuntos(t.rut)}</td><td>{t.nombres} {t.apellidos}</td><td>{t.cargo ?? '—'}</td>
              <td>{t.induccion_vigente_hasta ? (t.induccion_vencida ? <span className="estado rojo">Vencida {dia(t.induccion_vigente_hasta)}</span> : dia(t.induccion_vigente_hasta)) : <span className="estado amarillo">Sin inducción</span>}</td>
              <td>{t.activo ? 'Activo' : 'Inactivo'}</td>
              {editaPersonal && <td><button className="btn secundario" onClick={() => setTrab(t)}>{!t.activo && habilita ? 'Editar o activar' : 'Editar'}</button></td>}
            </tr>
          ))}
        </tbody>
      </table></div>

      <h2>Documentos</h2>
      <p style={{ color: 'var(--gris-3)' }}>Seguros, contratos, certificados de inducción, exámenes y licencias. Los vencidos se marcan en rojo.</p>
      {gestiona && <div className="acciones" style={{ marginBottom: 8 }}><button className="btn" onClick={() => setDoc(true)}>Agregar documento</button></div>}
      <div className="tabla-caja"><table>
        <thead><tr><th>Documento</th><th>Archivo</th><th>Trabajador</th><th>Vence</th><th>Agregado</th></tr></thead>
        <tbody>
          {e.documentos.length === 0 && <tr><td colSpan={5} className="vacio">Sin documentos.</td></tr>}
          {e.documentos.map((d) => (
            <tr key={d.id}>
              <td>{d.descripcion}</td>
              <td><a href={`/api/archivos/${d.archivo_id}`} target="_blank" rel="noreferrer">{d.nombre_original}</a></td>
              <td>{d.trabajador ?? 'Empresa'}</td>
              <td>{d.vence_en ? (d.vencido ? <span className="estado rojo">Vencido {dia(d.vence_en)}</span> : dia(d.vence_en)) : '—'}</td>
              <td>{fechaHora(d.agregado_en)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>

      {editar && <DialogoEmpresa empresa={e} alCerrar={() => setEditar(false)} />}
      {trab && <DialogoTrabajador habilita={habilita} empresaId={e.id} trabajador={trab === 'nuevo' ? undefined : trab} alCerrar={() => setTrab(null)} />}
      {doc && <DialogoDocumento empresa={e} alCerrar={() => setDoc(false)} />}
      {suspender && <DialogoSuspender pendiente={estado.isPending} error={estado.error} alCerrar={() => setSuspender(false)} alConfirmar={(motivo) => estado.mutate({ estado: 'SUSPENDIDA', motivo })} />}
    </div>
  );
}

function DialogoSuspender({ pendiente, error, alCerrar, alConfirmar }: { pendiente: boolean; error: unknown; alCerrar: () => void; alConfirmar: (m: string) => void }) {
  const [motivo, setMotivo] = useState('');
  return (
    <Modal titulo="Suspender empresa" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); alConfirmar(motivo); }}>
        <MensajeError error={error} />
        <div className="campo"><label htmlFor="sus-motivo">Motivo *</label><textarea id="sus-motivo" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} /></div>
        <div className="acciones"><button type="submit" className="btn peligro" disabled={pendiente}>Suspender</button></div>
      </form>
    </Modal>
  );
}

function DialogoTrabajador({ empresaId, trabajador, habilita, alCerrar }: { empresaId: string; habilita: boolean; trabajador?: Trabajador; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({
    rut: trabajador?.rut ?? '', nombres: trabajador?.nombres ?? '', apellidos: trabajador?.apellidos ?? '', cargo: trabajador?.cargo ?? '', telefono: trabajador?.telefono ?? '',
    induccion_vigente_hasta: trabajador?.induccion_vigente_hasta?.slice(0, 10) ?? '', activo: trabajador?.activo ?? habilita,
  });
  const m = useMutation({
    mutationFn: () => {
      const cuerpo = { ...d, cargo: d.cargo || null, telefono: d.telefono || null, induccion_vigente_hasta: d.induccion_vigente_hasta || null };
      return trabajador ? api.put(`/contratistas/empresas/${empresaId}/trabajadores/${trabajador.id}`, cuerpo) : api.post(`/contratistas/empresas/${empresaId}/trabajadores`, cuerpo);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['contratista'] }); void qc.invalidateQueries({ queryKey: ['contratistas'] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={trabajador ? `Editar ${trabajador.nombres} ${trabajador.apellidos}` : 'Agregar trabajador'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="tc-rut">RUT *</label><input id="tc-rut" required disabled={!!trabajador} value={d.rut} onChange={(x) => setD({ ...d, rut: x.target.value })} />{e.rut && <span className="error">{e.rut}</span>}</div>
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="tc-nom">Nombres *</label><input id="tc-nom" required value={d.nombres} onChange={(x) => setD({ ...d, nombres: x.target.value })} /></div>
          <div className="campo"><label htmlFor="tc-ape">Apellidos *</label><input id="tc-ape" required value={d.apellidos} onChange={(x) => setD({ ...d, apellidos: x.target.value })} /></div>
        </div>
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="tc-cargo">Cargo u oficio</label><input id="tc-cargo" value={d.cargo} onChange={(x) => setD({ ...d, cargo: x.target.value })} /></div>
          <div className="campo"><label htmlFor="tc-tel">Teléfono</label><input id="tc-tel" value={d.telefono} onChange={(x) => setD({ ...d, telefono: x.target.value })} /></div>
        </div>
        <div className="campo"><label htmlFor="tc-ind">Inducción de seguridad vigente hasta</label><input id="tc-ind" type="date" value={d.induccion_vigente_hasta} onChange={(x) => setD({ ...d, induccion_vigente_hasta: x.target.value })} /></div>
        {trabajador && <label className="casilla"><input type="checkbox" checked={d.activo} disabled={!habilita && !trabajador.activo} onChange={(x) => setD({ ...d, activo: x.target.checked })} /> Activo (autorizado a ingresar)</label>}
        {!habilita && !trabajador?.activo && <div className="alerta aviso">Queda inactivo hasta que lo active el supervisor de electrocontrol, mecánico o de matricería.</div>}
        <div className="acciones"><button type="submit" className="btn" disabled={m.isPending}>{m.isPending ? 'Guardando…' : 'Guardar'}</button></div>
      </form>
    </Modal>
  );
}

function DialogoDocumento({ empresa, alCerrar }: { empresa: DetalleEmpresa; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ descripcion: '', trabajador_id: '', vence_en: '' });
  const [archivo, setArchivo] = useState<File | null>(null);
  const m = useMutation({
    mutationFn: async () => {
      if (!archivo) throw new Error('Elija el archivo');
      const archivo_id = await subirDocumento(archivo);
      return api.post(`/contratistas/empresas/${empresa.id}/documentos`, { archivo_id, descripcion: d.descripcion, trabajador_id: d.trabajador_id || null, vence_en: d.vence_en || null });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['contratista'] }); void qc.invalidateQueries({ queryKey: ['contratistas'] }); alCerrar(); },
  });
  return (
    <Modal titulo="Agregar documento" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="dc-desc">Documento *</label><input id="dc-desc" required minLength={2} placeholder="Ej. Seguro de accidentes, certificado de inducción" value={d.descripcion} onChange={(x) => setD({ ...d, descripcion: x.target.value })} /></div>
        <div className="campo"><label htmlFor="dc-trab">De quién</label>
          <select id="dc-trab" value={d.trabajador_id} onChange={(x) => setD({ ...d, trabajador_id: x.target.value })}>
            <option value="">De la empresa</option>{empresa.trabajadores.filter((t) => t.activo).map((t) => <option key={t.id} value={t.id}>{t.nombres} {t.apellidos}</option>)}
          </select></div>
        <div className="campo"><label htmlFor="dc-vence">Vence el</label><input id="dc-vence" type="date" value={d.vence_en} onChange={(x) => setD({ ...d, vence_en: x.target.value })} /></div>
        <div className="campo"><label htmlFor="dc-arch">Archivo *</label><input id="dc-arch" type="file" required onChange={(x) => setArchivo(x.target.files?.[0] ?? null)} /></div>
        <div className="acciones"><button type="submit" className="btn" disabled={m.isPending}>{m.isPending ? 'Subiendo…' : 'Agregar'}</button></div>
      </form>
    </Modal>
  );
}
