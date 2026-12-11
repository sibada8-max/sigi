import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { Catalogo } from '../lib/tipos';
import { Cargando, Estado, MensajeError, Modal, erroresDeCampo } from './ui';

type Fila = Record<string, unknown> & { id: string; activo: boolean };
type Valores = Record<string, string>;

export interface CampoDef {
  nombre: string;
  etiqueta: string;
  tipo?: 'texto' | 'textarea' | 'hora' | 'fecha' | 'select';
  obligatorio?: boolean;
  opciones?: (c: Catalogo, v: Valores) => { valor: string; texto: string }[];
  /** Al cambiar este campo se limpian los indicados (selects dependientes). */
  limpia?: string[];
  ayuda?: string;
  porDefecto?: string;
}

export interface ColumnaDef {
  titulo: string;
  valor: (f: Fila, c: Catalogo) => ReactNode;
}

interface Props {
  titulo: string;
  singular: string;
  femenino?: boolean;
  endpoint: string;
  columnas: ColumnaDef[];
  campos: CampoDef[];
  puedeEditar: boolean;
  descripcion?: ReactNode;
}

/** Tabla de administración con alta, edición y activación/desactivación (sin borrado físico). */
export function TablaMaestra({ titulo, singular, femenino, endpoint, columnas, campos, puedeEditar, descripcion }: Props) {
  const qc = useQueryClient();
  const nuevo = `${femenino ? 'Nueva' : 'Nuevo'} ${singular.toLowerCase()}`;
  const [inactivos, setInactivos] = useState(false);
  const [editando, setEditando] = useState<Fila | 'nuevo' | null>(null);
  const [desactivando, setDesactivando] = useState<Fila | null>(null);

  const catalogo = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const filas = useQuery({
    queryKey: [endpoint, inactivos],
    queryFn: () => api.get<Fila[]>(`${endpoint}?incluir_inactivos=${inactivos}`),
  });

  const refrescar = () => {
    void qc.invalidateQueries({ queryKey: [endpoint] });
    void qc.invalidateQueries({ queryKey: ['catalogo'] });
  };

  const cambiarEstado = useMutation({
    mutationFn: (p: { id: string; activo: boolean; motivo?: string }) => api.patch(`${endpoint}/${p.id}/activo`, p),
    onSuccess: () => { setDesactivando(null); refrescar(); },
  });

  if (filas.isLoading || catalogo.isLoading) return <Cargando />;
  const cat = catalogo.data!;

  return (
    <div>
      <div className="cabecera">
        <h1>{titulo}</h1>
        <div className="acciones">
          <label className="check"><input type="checkbox" checked={inactivos} onChange={(e) => setInactivos(e.target.checked)} /> Mostrar inactivos</label>
          {puedeEditar && <button className="btn" onClick={() => setEditando('nuevo')}>{nuevo}</button>}
        </div>
      </div>
      {descripcion && <div className="alerta info">{descripcion}</div>}
      <MensajeError error={filas.error ?? cambiarEstado.error} />
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>{columnas.map((c) => <th key={c.titulo}>{c.titulo}</th>)}<th>Estado</th>{puedeEditar && <th>Acciones</th>}</tr>
          </thead>
          <tbody>
            {filas.data!.length === 0 && <tr><td colSpan={columnas.length + 2} className="vacio">Sin registros</td></tr>}
            {filas.data!.map((f) => (
              <tr key={f.id} className={f.activo ? '' : 'inactivo'}>
                {columnas.map((c) => <td key={c.titulo}>{c.valor(f, cat)}</td>)}
                <td><Estado activo={f.activo} /></td>
                {puedeEditar && (
                  <td>
                    <div className="acciones">
                      <button className="btn secundario chico" onClick={() => setEditando(f)}>Editar</button>
                      {f.activo
                        ? <button className="btn peligro chico" onClick={() => setDesactivando(f)}>Desactivar</button>
                        : <button className="btn exito chico" disabled={cambiarEstado.isPending} onClick={() => cambiarEstado.mutate({ id: f.id, activo: true })}>Activar</button>}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editando && (
        <FormularioMaestro
          titulo={editando === 'nuevo' ? nuevo : `Editar ${singular.toLowerCase()}`}
          campos={campos} catalogo={cat} fila={editando === 'nuevo' ? null : editando} endpoint={endpoint}
          alCerrar={() => setEditando(null)} alGuardar={() => { setEditando(null); refrescar(); }}
        />
      )}
      {desactivando && (
        <ConfirmarDesactivar
          nombre={String(desactivando.nombre ?? desactivando.codigo ?? singular)}
          pendiente={cambiarEstado.isPending} error={cambiarEstado.error}
          alCerrar={() => { setDesactivando(null); cambiarEstado.reset(); }}
          alConfirmar={(motivo) => cambiarEstado.mutate({ id: desactivando.id, activo: false, motivo: motivo || undefined })}
        />
      )}
    </div>
  );
}

function ConfirmarDesactivar({ nombre, pendiente, error, alCerrar, alConfirmar }:
  { nombre: string; pendiente: boolean; error: unknown; alCerrar: () => void; alConfirmar: (motivo: string) => void }) {
  const [motivo, setMotivo] = useState('');
  return (
    <Modal titulo={`Desactivar ${nombre}`} alCerrar={alCerrar}>
      <p>El registro no se elimina: queda inactivo y su historial se conserva. Puede reactivarlo después.</p>
      <MensajeError error={error} />
      <div className="campo">
        <label htmlFor="motivo">Motivo (opcional, queda en la bitácora)</label>
        <textarea id="motivo" value={motivo} maxLength={300} onChange={(e) => setMotivo(e.target.value)} />
      </div>
      <div className="acciones">
        <button className="btn peligro" disabled={pendiente} onClick={() => alConfirmar(motivo.trim())}>Desactivar</button>
        <button className="btn secundario" onClick={alCerrar}>Cancelar</button>
      </div>
    </Modal>
  );
}

function valorInicial(c: CampoDef, fila: Fila | null): string {
  if (!fila) return c.porDefecto ?? '';
  const v = fila[c.nombre];
  if (v === null || v === undefined) return '';
  if (c.tipo === 'hora') return String(v).slice(0, 5);
  return String(v);
}

function FormularioMaestro({ titulo, campos, catalogo, fila, endpoint, alCerrar, alGuardar }: {
  titulo: string; campos: CampoDef[]; catalogo: Catalogo; fila: Fila | null; endpoint: string;
  alCerrar: () => void; alGuardar: () => void;
}) {
  const [v, setV] = useState<Valores>(() => Object.fromEntries(campos.map((c) => [c.nombre, valorInicial(c, fila)])));
  const guardar = useMutation({
    mutationFn: () => {
      const cuerpo = Object.fromEntries(campos.map((c) => [c.nombre, v[c.nombre] === '' && c.tipo === 'select' && !c.obligatorio ? null : v[c.nombre]]));
      return fila ? api.put(`${endpoint}/${fila.id}`, cuerpo) : api.post(endpoint, cuerpo);
    },
    onSuccess: alGuardar,
  });
  const errores = erroresDeCampo(guardar.error);

  const cambiar = (c: CampoDef, valor: string) => {
    setV((prev) => {
      const nuevo = { ...prev, [c.nombre]: valor };
      for (const l of c.limpia ?? []) nuevo[l] = '';
      return nuevo;
    });
  };

  const enviar = (e: FormEvent) => { e.preventDefault(); guardar.mutate(); };

  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={enviar}>
        {guardar.error && !Object.keys(errores).length ? <MensajeError error={guardar.error} /> : null}
        {Object.keys(errores).length > 0 && <div className="alerta error">Revise los campos marcados.</div>}
        <div className="rejilla">
          {campos.map((c) => (
            <div className="campo" key={c.nombre} style={c.tipo === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>
              <label htmlFor={`c-${c.nombre}`}>{c.etiqueta}{c.obligatorio && ' *'}</label>
              {c.tipo === 'select' ? (
                <select id={`c-${c.nombre}`} value={v[c.nombre]} required={c.obligatorio} onChange={(e) => cambiar(c, e.target.value)}>
                  <option value="">{c.obligatorio ? 'Seleccione…' : '(ninguno)'}</option>
                  {c.opciones!(catalogo, v).map((o) => <option key={o.valor} value={o.valor}>{o.texto}</option>)}
                </select>
              ) : c.tipo === 'textarea' ? (
                <textarea id={`c-${c.nombre}`} value={v[c.nombre]} onChange={(e) => cambiar(c, e.target.value)} />
              ) : (
                <input id={`c-${c.nombre}`} value={v[c.nombre]} required={c.obligatorio}
                  type={c.tipo === 'hora' ? 'time' : c.tipo === 'fecha' ? 'date' : 'text'}
                  onChange={(e) => cambiar(c, e.target.value)} />
              )}
              {c.ayuda && <small style={{ color: 'var(--gris-3)' }}>{c.ayuda}</small>}
              {errores[c.nombre] && <span className="error">{errores[c.nombre]}</span>}
            </div>
          ))}
        </div>
        <div className="acciones">
          <button className="btn" type="submit" disabled={guardar.isPending}>{guardar.isPending ? 'Guardando…' : 'Guardar'}</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}
