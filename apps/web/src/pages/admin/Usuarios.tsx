import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../../lib/api';
import type { Catalogo } from '../../lib/tipos';
import { useSesion } from '../../lib/sesion';
import { Cargando, Estado, MensajeError, Modal, erroresDeCampo } from '../../components/ui';

interface FilaUsuario {
  id: string; username: string; nombres: string; apellidos: string; identificacion: string | null; email: string | null;
  activo: boolean; ultimo_acceso_en: string | null; bloqueado_hasta: string | null; debe_cambiar_password: boolean;
  especialidad: string | null; puesto: string | null; roles: string[];
}
interface Rol { id: string; codigo: string; nombre: string; activo: boolean; permisos: string[] }
interface Permiso { codigo: string; modulo: string; descripcion: string; etapa: number }
interface Alcance { planta_id: string; nave_id: string | null; area_id: string | null; turno_id: string | null }
interface DetalleUsuario {
  id: string; username: string; nombres: string; apellidos: string; identificacion: string | null; email: string | null; telefono: string | null;
  departamento_id: string | null; puesto_trabajo_id: string | null; especialidad_id: string | null; sap_numero_personal: string | null;
  roles: string[]; alcances: Alcance[]; permisos: { codigo: string; concedido: boolean }[];
}

const bloqueado = (u: FilaUsuario) => !!u.bloqueado_hasta && new Date(u.bloqueado_hasta).getTime() > Date.now();

export function Usuarios() {
  const { puede, yo } = useSesion();
  const qc = useQueryClient();
  const edita = puede('admin.usuarios.gestionar');
  const [buscar, setBuscar] = useState('');
  const [inactivos, setInactivos] = useState(false);
  const [editando, setEditando] = useState<string | 'nuevo' | null>(null);
  const [permisosDe, setPermisosDe] = useState<FilaUsuario | null>(null);
  const [temporal, setTemporal] = useState<{ usuario: string; password: string } | null>(null);
  const [confirmar, setConfirmar] = useState<{ u: FilaUsuario; accion: 'desactivar' | 'restablecer' } | null>(null);
  const [claveManual, setClaveManual] = useState({ escribir: false, nueva: '', repetir: '' });
  const [claveDefinida, setClaveDefinida] = useState<string | null>(null);

  const lista = useQuery({
    queryKey: ['/admin/usuarios', inactivos, buscar],
    queryFn: () => api.get<FilaUsuario[]>(`/admin/usuarios?incluir_inactivos=${inactivos}${buscar ? `&buscar=${encodeURIComponent(buscar)}` : ''}`),
  });
  const refrescar = () => qc.invalidateQueries({ queryKey: ['/admin/usuarios'] });

  const accion = useMutation({
    mutationFn: async (p: { u: FilaUsuario; tipo: 'activar' | 'desactivar' | 'restablecer' | 'desbloquear' }) => {
      if (p.tipo === 'restablecer') {
        if (claveManual.escribir && claveManual.nueva !== claveManual.repetir) throw new Error('Las contraseñas no coinciden');
        const r = await api.post<{ password_temporal: string | null }>(`/admin/usuarios/${p.u.id}/restablecer-password`,
          claveManual.escribir ? { password: claveManual.nueva } : {});
        if (r.password_temporal) setTemporal({ usuario: p.u.username, password: r.password_temporal });
        else setClaveDefinida(p.u.username);
        setClaveManual({ escribir: false, nueva: '', repetir: '' });
      } else if (p.tipo === 'desbloquear') {
        await api.post(`/admin/usuarios/${p.u.id}/desbloquear`);
      } else {
        await api.patch(`/admin/usuarios/${p.u.id}/activo`, { activo: p.tipo === 'activar' });
      }
    },
    onSuccess: () => { setConfirmar(null); void refrescar(); },
  });

  return (
    <div>
      <div className="cabecera">
        <h1>Usuarios</h1>
        {edita && <button className="btn" onClick={() => setEditando('nuevo')}>Nuevo usuario</button>}
      </div>
      <div className="barra-filtros">
        <div className="campo"><label htmlFor="buscar">Buscar</label>
          <input id="buscar" placeholder="Nombre, usuario o identificación" value={buscar} onChange={(e) => setBuscar(e.target.value)} /></div>
        <label className="check"><input type="checkbox" checked={inactivos} onChange={(e) => setInactivos(e.target.checked)} /> Mostrar inactivos</label>
      </div>
      <MensajeError error={lista.error ?? accion.error} />
      {temporal && (
        <div className="alerta aviso">
          Contraseña temporal de <b>{temporal.usuario}</b>: <span className="mono"><b>{temporal.password}</b></span>.
          Entréguela de forma segura; no se volverá a mostrar y el usuario deberá cambiarla al ingresar.
          <div><button className="btn secundario chico" onClick={() => setTemporal(null)}>Entendido</button></div>
        </div>
      )}
      {lista.isLoading ? <Cargando /> : (
        <div className="tarjeta tabla-caja" style={{ padding: 0 }}>
          <table>
            <thead><tr><th>Usuario</th><th>Nombre</th><th>Perfiles</th><th>Puesto / especialidad</th><th>Último acceso</th><th>Estado</th>{edita && <th>Acciones</th>}</tr></thead>
            <tbody>
              {lista.data!.length === 0 && <tr><td colSpan={7} className="vacio">Sin usuarios</td></tr>}
              {lista.data!.map((u) => (
                <tr key={u.id} className={u.activo ? '' : 'inactivo'}>
                  <td className="mono">{u.username}</td>
                  <td>{u.apellidos}, {u.nombres}{u.identificacion && <div style={{ color: 'var(--gris-3)', fontSize: '0.8rem' }}>{u.identificacion}</div>}</td>
                  <td>{u.roles.join(', ') || '—'}</td>
                  <td>{[u.puesto, u.especialidad].filter(Boolean).join(' · ') || '—'}</td>
                  <td>{fechaHora(u.ultimo_acceso_en)}</td>
                  <td>
                    <Estado activo={u.activo} />
                    {bloqueado(u) && <div><span className="estado rojo">Bloqueado</span></div>}
                    {u.debe_cambiar_password && <div><span className="estado amarillo">Clave temporal</span></div>}
                  </td>
                  {edita && (
                    <td>
                      <div className="acciones">
                        <button className="btn secundario chico" onClick={() => setEditando(u.id)}>Editar</button>
                        {puede('admin.roles.gestionar') && <button className="btn secundario chico" onClick={() => setPermisosDe(u)}>Permisos</button>}
                        <button className="btn secundario chico" onClick={() => setConfirmar({ u, accion: 'restablecer' })}>Restablecer clave</button>
                        {bloqueado(u) && <button className="btn secundario chico" onClick={() => accion.mutate({ u, tipo: 'desbloquear' })}>Desbloquear</button>}
                        {u.activo
                          ? u.id !== yo?.id && <button className="btn peligro chico" onClick={() => setConfirmar({ u, accion: 'desactivar' })}>Desactivar</button>
                          : <button className="btn exito chico" onClick={() => accion.mutate({ u, tipo: 'activar' })}>Activar</button>}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {confirmar && (
        <Modal titulo={confirmar.accion === 'desactivar' ? `Desactivar a ${confirmar.u.username}` : `Restablecer contraseña de ${confirmar.u.username}`} alCerrar={() => setConfirmar(null)}>
          <p>{confirmar.accion === 'desactivar'
            ? 'El usuario no podrá ingresar, se cerrarán sus sesiones y se desactivarán sus responsabilidades. Su historial se conserva.'
            : 'Se cerrarán sus sesiones abiertas y deberá cambiar la contraseña en su primer ingreso.'}</p>
          {confirmar.accion === 'restablecer' && (
            <div>
              <label className="casilla"><input type="radio" name="modo-clave" checked={!claveManual.escribir} onChange={() => setClaveManual({ ...claveManual, escribir: false })} />
                Generar una contraseña temporal automáticamente</label>
              <label className="casilla"><input type="radio" name="modo-clave" checked={claveManual.escribir} onChange={() => setClaveManual({ ...claveManual, escribir: true })} />
                Escribir yo la contraseña inicial</label>
              {claveManual.escribir && (
                <>
                  <div className="campo"><label htmlFor="rc-nueva">Contraseña inicial</label>
                    <input id="rc-nueva" type="password" autoComplete="new-password" value={claveManual.nueva} onChange={(e) => setClaveManual({ ...claveManual, nueva: e.target.value })} />
                    <small style={{ color: 'var(--gris-3)' }}>Mínimo 10 caracteres, con letras y números.</small></div>
                  <div className="campo"><label htmlFor="rc-rep">Repetir contraseña</label>
                    <input id="rc-rep" type="password" autoComplete="new-password" value={claveManual.repetir} onChange={(e) => setClaveManual({ ...claveManual, repetir: e.target.value })} /></div>
                </>
              )}
            </div>
          )}
          <MensajeError error={accion.error} />
          {erroresDeCampo(accion.error).password && <span className="error">{erroresDeCampo(accion.error).password}</span>}
          <div className="acciones">
            <button className={`btn ${confirmar.accion === 'desactivar' ? 'peligro' : ''}`} disabled={accion.isPending}
              onClick={() => accion.mutate({ u: confirmar.u, tipo: confirmar.accion })}>Confirmar</button>
            <button className="btn secundario" onClick={() => setConfirmar(null)}>Cancelar</button>
          </div>
        </Modal>
      )}
      {claveDefinida && (
        <Modal titulo="Contraseña definida" alCerrar={() => setClaveDefinida(null)}>
          <div className="alerta ok">Se guardó la contraseña inicial de <b>{claveDefinida}</b>. Entréguesela en persona; deberá cambiarla en su primer ingreso.</div>
          <button className="btn" onClick={() => setClaveDefinida(null)}>Entendido</button>
        </Modal>
      )}
      {editando && <FormularioUsuario id={editando === 'nuevo' ? null : editando} alCerrar={() => setEditando(null)} alGuardar={() => { setEditando(null); void refrescar(); }} />}
      {permisosDe && <PermisosIndividuales usuario={permisosDe} alCerrar={() => setPermisosDe(null)} />}
    </div>
  );
}

function FormularioUsuario({ id, alCerrar, alGuardar }: { id: string | null; alCerrar: () => void; alGuardar: () => void }) {
  const catalogo = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const roles = useQuery({ queryKey: ['/admin/roles'], queryFn: () => api.get<Rol[]>('/admin/roles') });
  const detalle = useQuery({ queryKey: ['/admin/usuarios', id], queryFn: () => api.get<DetalleUsuario>(`/admin/usuarios/${id}`), enabled: !!id });
  if (catalogo.isLoading || roles.isLoading || (id && detalle.isLoading)) return <Modal titulo="Usuario" alCerrar={alCerrar}><Cargando /></Modal>;
  return <FormularioUsuarioCargado id={id} catalogo={catalogo.data!} roles={roles.data!.filter((r) => r.activo)} detalle={detalle.data ?? null} alCerrar={alCerrar} alGuardar={alGuardar} />;
}

function FormularioUsuarioCargado({ id, catalogo: c, roles, detalle, alCerrar, alGuardar }: {
  id: string | null; catalogo: Catalogo; roles: Rol[]; detalle: DetalleUsuario | null; alCerrar: () => void; alGuardar: () => void;
}) {
  const { sap } = useSesion();
  const [d, setD] = useState({
    username: detalle?.username ?? '', nombres: detalle?.nombres ?? '', apellidos: detalle?.apellidos ?? '',
    identificacion: detalle?.identificacion ?? '', email: detalle?.email ?? '', telefono: detalle?.telefono ?? '',
    departamento_id: detalle?.departamento_id ?? '', puesto_trabajo_id: detalle?.puesto_trabajo_id ?? '',
    especialidad_id: detalle?.especialidad_id ?? '', sap_numero_personal: detalle?.sap_numero_personal ?? '', password: '',
  });
  const [rolesSel, setRolesSel] = useState<string[]>(detalle?.roles ?? []);
  const [alcances, setAlcances] = useState<Alcance[]>(detalle?.alcances ?? []);
  const set = (k: keyof typeof d, v: string) => setD((p) => ({ ...p, [k]: v, ...(k === 'departamento_id' ? { puesto_trabajo_id: '' } : {}) }));
  const nul = (v: string) => (v === '' ? null : v);

  const guardar = useMutation({
    mutationFn: () => {
      const cuerpo = {
        username: d.username, nombres: d.nombres, apellidos: d.apellidos, identificacion: d.identificacion, email: d.email, telefono: d.telefono,
        departamento_id: nul(d.departamento_id), puesto_trabajo_id: nul(d.puesto_trabajo_id), especialidad_id: nul(d.especialidad_id),
        ...(sap ? { sap_numero_personal: d.sap_numero_personal } : {}),
        roles: rolesSel, alcances, ...(id ? {} : { password: d.password }),
      };
      return id ? api.put(`/admin/usuarios/${id}`, cuerpo) : api.post('/admin/usuarios', cuerpo);
    },
    onSuccess: alGuardar,
  });
  const err = erroresDeCampo(guardar.error);
  const enviar = (e: FormEvent) => { e.preventDefault(); guardar.mutate(); };

  const texto = (k: keyof typeof d, etiqueta: string, op: { requerido?: boolean; tipo?: string; ayuda?: string } = {}) => (
    <div className="campo">
      <label htmlFor={`u-${k}`}>{etiqueta}{op.requerido && ' *'}</label>
      <input id={`u-${k}`} type={op.tipo ?? 'text'} value={d[k]} required={op.requerido} onChange={(e) => set(k, e.target.value)} autoComplete="off" />
      {op.ayuda && <small style={{ color: 'var(--gris-3)' }}>{op.ayuda}</small>}
      {err[k] && <span className="error">{err[k]}</span>}
    </div>
  );

  return (
    <Modal titulo={id ? 'Editar usuario' : 'Nuevo usuario'} alCerrar={alCerrar}>
      <form onSubmit={enviar}>
        {guardar.error ? <MensajeError error={guardar.error} /> : null}
        <div className="rejilla">
          {texto('username', 'Usuario', { requerido: true, ayuda: 'Minúsculas, números, punto o guion' })}
          {texto('nombres', 'Nombres', { requerido: true })}
          {texto('apellidos', 'Apellidos', { requerido: true })}
          {texto('identificacion', 'Identificación (RUT u otro)')}
          {texto('email', 'Correo', { tipo: 'email' })}
          {texto('telefono', 'Teléfono')}
          {!id && texto('password', 'Contraseña inicial', { requerido: true, tipo: 'password', ayuda: 'Mín. 10 caracteres con letras y números. Deberá cambiarla al ingresar.' })}
          <div className="campo"><label htmlFor="u-dep">Departamento</label>
            <select id="u-dep" value={d.departamento_id} onChange={(e) => set('departamento_id', e.target.value)}>
              <option value="">(ninguno)</option>{c.departamentos.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
            </select></div>
          <div className="campo"><label htmlFor="u-puesto">Puesto de trabajo</label>
            <select id="u-puesto" value={d.puesto_trabajo_id} onChange={(e) => set('puesto_trabajo_id', e.target.value)}>
              <option value="">(ninguno)</option>
              {c.puestos.filter((p) => !d.departamento_id || p.departamento_id === d.departamento_id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
            </select></div>
          <div className="campo"><label htmlFor="u-esp">Especialidad</label>
            <select id="u-esp" value={d.especialidad_id} onChange={(e) => set('especialidad_id', e.target.value)}>
              <option value="">(ninguna)</option>{c.especialidades.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
            </select></div>
          {sap && texto('sap_numero_personal', 'N° de personal SAP', { ayuda: 'Para notificar sus horas en SAP PM. Opcional.' })}
        </div>

        <h3>Perfiles *</h3>
        {err.roles && <div className="error" style={{ color: 'var(--rojo)' }}>{err.roles}</div>}
        <div className="rejilla">
          {roles.map((r) => (
            <label key={r.id} className="check">
              <input type="checkbox" checked={rolesSel.includes(r.id)}
                onChange={(e) => setRolesSel((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))} />
              {r.nombre}
            </label>
          ))}
        </div>

        <h3 style={{ marginTop: 16 }}>Alcance</h3>
        <p style={{ color: 'var(--gris-3)', marginTop: 0 }}>Define qué máquinas ve el usuario. Sin nave = toda la planta; sin área = toda la nave.</p>
        {alcances.map((a, i) => (
          <div key={i} className="rejilla" style={{ alignItems: 'end', borderBottom: '1px solid var(--gris-1)', marginBottom: 8 }}>
            <SelectorAlcance c={c} a={a} cambiar={(n) => setAlcances((p) => p.map((x, j) => (j === i ? n : x)))} />
            <div className="campo"><button type="button" className="btn secundario chico" onClick={() => setAlcances((p) => p.filter((_, j) => j !== i))}>Quitar</button></div>
          </div>
        ))}
        <button type="button" className="btn secundario chico" disabled={!c.plantas.length}
          onClick={() => setAlcances((p) => [...p, { planta_id: c.plantas[0]!.id, nave_id: null, area_id: null, turno_id: null }])}>Agregar alcance</button>

        <div className="acciones" style={{ marginTop: 16 }}>
          <button className="btn" type="submit" disabled={guardar.isPending}>{guardar.isPending ? 'Guardando…' : 'Guardar'}</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}

function SelectorAlcance({ c, a, cambiar }: { c: Catalogo; a: Alcance; cambiar: (a: Alcance) => void }) {
  return (
    <>
      <div className="campo"><label>Planta</label>
        <select value={a.planta_id} onChange={(e) => cambiar({ planta_id: e.target.value, nave_id: null, area_id: null, turno_id: null })}>
          {c.plantas.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
        </select></div>
      <div className="campo"><label>Nave</label>
        <select value={a.nave_id ?? ''} onChange={(e) => cambiar({ ...a, nave_id: e.target.value || null, area_id: null })}>
          <option value="">Todas</option>{c.naves.filter((n) => n.planta_id === a.planta_id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
        </select></div>
      <div className="campo"><label>Área</label>
        <select value={a.area_id ?? ''} disabled={!a.nave_id} onChange={(e) => cambiar({ ...a, area_id: e.target.value || null })}>
          <option value="">Todas</option>{c.areas.filter((x) => x.nave_id === a.nave_id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
        </select></div>
      <div className="campo"><label>Turno</label>
        <select value={a.turno_id ?? ''} onChange={(e) => cambiar({ ...a, turno_id: e.target.value || null })}>
          <option value="">Todos</option>{c.turnos.filter((x) => x.planta_id === a.planta_id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
        </select></div>
    </>
  );
}

function PermisosIndividuales({ usuario, alCerrar }: { usuario: FilaUsuario; alCerrar: () => void }) {
  const permisos = useQuery({ queryKey: ['/admin/permisos'], queryFn: () => api.get<Permiso[]>('/admin/permisos') });
  const detalle = useQuery({ queryKey: ['/admin/usuarios', usuario.id], queryFn: () => api.get<DetalleUsuario>(`/admin/usuarios/${usuario.id}`) });
  const [estado, setEstado] = useState<Record<string, 'rol' | 'conceder' | 'denegar'> | null>(null);
  const qc = useQueryClient();
  if (detalle.data && permisos.data && !estado) {
    setEstado(Object.fromEntries(permisos.data.map((p) => {
      const x = detalle.data.permisos.find((y) => y.codigo === p.codigo);
      return [p.codigo, x ? (x.concedido ? 'conceder' : 'denegar') : 'rol'];
    })));
  }
  const guardar = useMutation({
    mutationFn: () => api.put(`/admin/usuarios/${usuario.id}/permisos`, {
      permisos: Object.entries(estado ?? {}).filter(([, v]) => v !== 'rol').map(([codigo, v]) => ({ codigo, concedido: v === 'conceder' })),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['/admin/usuarios'] }); alCerrar(); },
  });
  return (
    <Modal titulo={`Permisos individuales de ${usuario.username}`} alCerrar={alCerrar}>
      <p style={{ marginTop: 0 }}>"Según perfil" usa los permisos de sus perfiles. "Conceder" o "Denegar" los ajusta solo para esta persona; la denegación siempre prevalece.</p>
      <MensajeError error={guardar.error ?? permisos.error ?? detalle.error} />
      {!estado ? <Cargando /> : (
        <table>
          <thead><tr><th>Permiso</th><th>Ajuste</th></tr></thead>
          <tbody>
            {permisos.data!.map((p) => (
              <tr key={p.codigo}>
                <td>{p.descripcion}<div className="mono" style={{ color: 'var(--gris-3)' }}>{p.codigo}{p.etapa > 1 && <span className="pendiente">etapa {p.etapa}</span>}</div></td>
                <td>
                  <select value={estado[p.codigo]} onChange={(e) => setEstado({ ...estado, [p.codigo]: e.target.value as 'rol' })}>
                    <option value="rol">Según perfil</option><option value="conceder">Conceder</option><option value="denegar">Denegar</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="acciones" style={{ marginTop: 12 }}>
        <button className="btn" disabled={!estado || guardar.isPending} onClick={() => guardar.mutate()}>Guardar</button>
        <button className="btn secundario" onClick={alCerrar}>Cancelar</button>
      </div>
    </Modal>
  );
}
