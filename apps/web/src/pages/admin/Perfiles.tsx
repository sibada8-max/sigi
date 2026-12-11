import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useSesion } from '../../lib/sesion';
import { Cargando, Estado, MensajeError, Modal, erroresDeCampo } from '../../components/ui';

interface Rol { id: string; codigo: string; nombre: string; descripcion: string | null; es_sistema: boolean; activo: boolean; permisos: string[]; usuarios: number }
interface Permiso { codigo: string; modulo: string; descripcion: string; etapa: number }

/** Perfiles (roles) y sus permisos. Los perfiles iniciales del documento maestro no se pueden desactivar. */
export function Perfiles() {
  const { puede } = useSesion();
  const qc = useQueryClient();
  const edita = puede('admin.roles.gestionar');
  const roles = useQuery({ queryKey: ['/admin/roles'], queryFn: () => api.get<Rol[]>('/admin/roles') });
  const permisos = useQuery({ queryKey: ['/admin/permisos'], queryFn: () => api.get<Permiso[]>('/admin/permisos') });
  const [editando, setEditando] = useState<Rol | 'nuevo' | null>(null);
  const estado = useMutation({
    mutationFn: (r: Rol) => api.patch(`/admin/roles/${r.id}/activo`, { activo: !r.activo }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['/admin/roles'] }),
  });

  if (roles.isLoading || permisos.isLoading) return <Cargando />;
  return (
    <div>
      <div className="cabecera">
        <h1>Perfiles y permisos</h1>
        {edita && <button className="btn" onClick={() => setEditando('nuevo')}>Nuevo perfil</button>}
      </div>
      <MensajeError error={roles.error ?? permisos.error ?? estado.error} />
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}>
        <table>
          <thead><tr><th>Perfil</th><th>Descripción</th><th>Permisos</th><th>Usuarios activos</th><th>Estado</th>{edita && <th>Acciones</th>}</tr></thead>
          <tbody>
            {roles.data!.map((r) => (
              <tr key={r.id} className={r.activo ? '' : 'inactivo'}>
                <td><b>{r.nombre}</b><div className="mono" style={{ color: 'var(--gris-3)' }}>{r.codigo}{r.es_sistema && ' · inicial'}</div></td>
                <td>{r.descripcion ?? '—'}</td>
                <td>{r.permisos.length}</td>
                <td>{r.usuarios}</td>
                <td><Estado activo={r.activo} /></td>
                {edita && (
                  <td><div className="acciones">
                    <button className="btn secundario chico" onClick={() => setEditando(r)}>Editar</button>
                    {!r.es_sistema && <button className={`btn chico ${r.activo ? 'peligro' : 'exito'}`} disabled={estado.isPending} onClick={() => estado.mutate(r)}>{r.activo ? 'Desactivar' : 'Activar'}</button>}
                  </div></td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editando && <FormularioRol rol={editando === 'nuevo' ? null : editando} permisos={permisos.data!} alCerrar={() => setEditando(null)}
        alGuardar={() => { setEditando(null); void qc.invalidateQueries({ queryKey: ['/admin/roles'] }); }} />}
    </div>
  );
}

function FormularioRol({ rol, permisos, alCerrar, alGuardar }: { rol: Rol | null; permisos: Permiso[]; alCerrar: () => void; alGuardar: () => void }) {
  const [codigo, setCodigo] = useState(rol?.codigo ?? '');
  const [nombre, setNombre] = useState(rol?.nombre ?? '');
  const [descripcion, setDescripcion] = useState(rol?.descripcion ?? '');
  const [sel, setSel] = useState<Set<string>>(new Set(rol?.permisos ?? []));
  const guardar = useMutation({
    mutationFn: () => {
      const cuerpo = { codigo, nombre, descripcion, permisos: [...sel] };
      return rol ? api.put(`/admin/roles/${rol.id}`, cuerpo) : api.post('/admin/roles', cuerpo);
    },
    onSuccess: alGuardar,
  });
  const err = erroresDeCampo(guardar.error);
  const modulos = [...new Set(permisos.map((p) => p.modulo))];
  const enviar = (e: FormEvent) => { e.preventDefault(); guardar.mutate(); };
  const alternar = (c: string, on: boolean) => setSel((p) => { const n = new Set(p); if (on) n.add(c); else n.delete(c); return n; });

  return (
    <Modal titulo={rol ? `Editar perfil ${rol.nombre}` : 'Nuevo perfil'} alCerrar={alCerrar}>
      <form onSubmit={enviar}>
        {guardar.error ? <MensajeError error={guardar.error} /> : null}
        <div className="rejilla">
          <div className="campo"><label htmlFor="r-cod">Código *</label>
            <input id="r-cod" value={codigo} required disabled={rol?.es_sistema} onChange={(e) => setCodigo(e.target.value)} />
            {err.codigo && <span className="error">{err.codigo}</span>}</div>
          <div className="campo"><label htmlFor="r-nom">Nombre *</label>
            <input id="r-nom" value={nombre} required onChange={(e) => setNombre(e.target.value)} />
            {err.nombre && <span className="error">{err.nombre}</span>}</div>
        </div>
        <div className="campo"><label htmlFor="r-desc">Descripción</label><textarea id="r-desc" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} /></div>
        <div className="alerta info">Los permisos marcados "etapa N" protegen funciones que se construyen en esa etapa del plan. Puede asignarlos desde ya; tendrán efecto cuando la función exista.</div>
        {modulos.map((m) => (
          <div className="permisos-grupo" key={m}>
            <h3>{m}</h3>
            {permisos.filter((p) => p.modulo === m).map((p) => (
              <label key={p.codigo} className="check">
                <input type="checkbox" checked={sel.has(p.codigo)} onChange={(e) => alternar(p.codigo, e.target.checked)} />
                <span>{p.descripcion}{p.etapa > 1 && <span className="pendiente">etapa {p.etapa}</span>}
                  <div className="mono" style={{ color: 'var(--gris-3)' }}>{p.codigo}</div></span>
              </label>
            ))}
          </div>
        ))}
        <div className="acciones">
          <button className="btn" type="submit" disabled={guardar.isPending}>Guardar</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}
