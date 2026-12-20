import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_ENERGIA, TIPOS_ENERGIA } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { MensajeError, Modal, erroresDeCampo } from './ui';
import { NivelRiesgo } from '../pages/Ordenes';
import { subirDocumento } from '../pages/Preventivo';

type Energia = (typeof TIPOS_ENERGIA)[number];
interface Punto { id: string; codigo: string; orden: number; ubicacion: string; descripcion: string; tipo_energia: Energia; dispositivo: string; foto_id: string | null;
  instrucciones: string; metodo_verificacion: string; activo: boolean; parte: string | null }
interface Seguridad {
  ficha: { energias: Energia[]; otras_energias: string | null; observaciones: string | null; obligatoria: boolean; actualizado_en: string; actualizada_por_nombre: string | null;
    revisada_en: string | null; revisada_por_nombre: string | null } | null;
  puntos: Punto[];
  matrices: { id: string; codigo: string; version: number; titulo: string; nivel_maximo: number }[];
  procedimientos: { id: string; codigo: string; version: number; nombre_actividad: string; archivo_id: string | null }[];
}

/** Ficha de energías peligrosas y puntos de aislamiento de la máquina (sección 10), con documentos vigentes de prevención. */
export function SeguridadMaquina({ maquinaId, maquina = '' }: { maquinaId: string; maquina?: string }) {
  const { puede } = useSesion();
  const q = useQuery({ queryKey: ['seguridad-maquina', maquinaId], queryFn: () => api.get<Seguridad>(`/maquinas/${maquinaId}/seguridad`) });
  const [dialogo, setDialogo] = useState<null | 'ficha' | 'nuevo' | Punto>(null);
  const [verInactivos, setVerInactivos] = useState(false);
  const gestiona = puede('loto.puntos.gestionar');
  if (!q.data) return <MensajeError error={q.error} />;
  const { ficha, puntos, matrices, procedimientos } = q.data;
  const visibles = puntos.filter((p) => verInactivos || p.activo);
  return (
    <div className="tarjeta">
      <h2>Seguridad: energías y puntos de aislamiento</h2>
      {!ficha ? <p className="vacio">La máquina aún no tiene ficha de energías. Mientras no exista, el bloqueo LOTO se registra sin puntos, con advertencia.</p> : (
        <>
          <p><b>Energías presentes:</b> {ficha.energias.length ? ficha.energias.map((e) => (e === 'OTRA' && ficha.otras_energias ? `Otra: ${ficha.otras_energias}` : NOMBRES_ENERGIA[e])).join(', ') : 'sin indicar'}</p>
          {ficha.observaciones && <p>{ficha.observaciones}</p>}
          <p>
            <span className={`estado ${ficha.obligatoria ? 'rojo' : 'gris'}`}>{ficha.obligatoria ? 'Ficha obligatoria en el LOTO' : 'Ficha no obligatoria'}</span>{' '}
            <span className={`estado ${ficha.revisada_en ? 'verde' : 'amarillo'}`}>{ficha.revisada_en ? `Revisada por prevención: ${ficha.revisada_por_nombre}, ${fechaHora(ficha.revisada_en)}` : 'Pendiente de revisión de prevención'}</span>
          </p>
        </>
      )}
      {gestiona && (
        <div className="acciones" style={{ marginBottom: 10 }}>
          <button className="btn secundario chico" onClick={() => setDialogo('ficha')}>{ficha ? 'Editar energías' : 'Crear ficha de energías'}</button>
          <button className="btn secundario chico" onClick={() => setDialogo('nuevo')}>Agregar punto de aislamiento</button>
        </div>
      )}
      {puntos.length > 0 && (
        <>
          <div className="tabla-caja"><table>
            <thead><tr><th>Punto</th><th>Parte</th><th>Energía</th><th>Ubicación y dispositivo</th><th>Cómo aislar</th><th>Verificar energía cero</th><th>Foto</th>{gestiona && <th />}</tr></thead>
            <tbody>{visibles.map((p) => (
              <tr key={p.id} style={p.activo ? undefined : { color: 'var(--gris-3)' }}>
                <td className="mono">{p.codigo}{!p.activo && <div>(inactivo)</div>}</td><td>{p.parte ?? '—'}</td><td>{NOMBRES_ENERGIA[p.tipo_energia]}</td>
                <td>{p.descripcion}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{p.ubicacion} · {p.dispositivo}</div></td>
                <td>{p.instrucciones}</td><td>{p.metodo_verificacion}</td>
                <td>{p.foto_id ? <a href={`/api/archivos/${p.foto_id}`} target="_blank" rel="noreferrer"><img src={`/api/archivos/${p.foto_id}`} alt={`Punto ${p.codigo}`} style={{ width: 64, height: 48, objectFit: 'cover', borderRadius: 4 }} /></a> : '—'}</td>
                {gestiona && <td><button className="btn secundario chico" onClick={() => setDialogo(p)}>Editar</button></td>}
              </tr>
            ))}</tbody>
          </table></div>
          {puntos.some((p) => !p.activo) && <label className="casilla"><input type="checkbox" checked={verInactivos} onChange={(e) => setVerInactivos(e.target.checked)} /> Mostrar puntos inactivos</label>}
        </>
      )}
      {(matrices.length > 0 || procedimientos.length > 0) && (
        <>
          <h3>Documentos vigentes de prevención</h3>
          <ul className="lista-limpia">
            {matrices.map((m) => <li key={m.id}>Matriz <Link to={`/app/prevencion/matrices/${m.id}`}>{m.codigo} v{m.version}</Link> · {m.titulo} {m.nivel_maximo > 0 && <NivelRiesgo nivel={m.nivel_maximo} />}</li>)}
            {procedimientos.map((p) => <li key={p.id}>Procedimiento <Link to={`/app/prevencion/procedimientos/${p.id}`}>{p.codigo} v{p.version}</Link> · {p.nombre_actividad}</li>)}
          </ul>
        </>
      )}
      {dialogo === 'ficha' && <DialogoFicha maquinaId={maquinaId} ficha={ficha} alCerrar={() => setDialogo(null)} />}
      {dialogo && dialogo !== 'ficha' && <DialogoPunto maquinaId={maquinaId} maquina={maquina} punto={dialogo === 'nuevo' ? null : dialogo} siguiente={puntos.length + 1} partes={[...new Set(puntos.map((p) => p.parte).filter((x): x is string => !!x))]} alCerrar={() => setDialogo(null)} />}
    </div>
  );
}

function DialogoFicha({ maquinaId, ficha, alCerrar }: { maquinaId: string; ficha: Seguridad['ficha']; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ energias: ficha?.energias ?? [], otras_energias: ficha?.otras_energias ?? '', observaciones: ficha?.observaciones ?? '', obligatoria: ficha?.obligatoria ?? false });
  const m = useMutation({ mutationFn: () => api.put(`/maquinas/${maquinaId}/seguridad/ficha`, d),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['seguridad-maquina', maquinaId] }); alCerrar(); } });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Ficha de energías de la máquina" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label>Energías peligrosas presentes</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
            {TIPOS_ENERGIA.map((t) => <label key={t} className="casilla" style={{ margin: 0 }}><input type="checkbox" checked={d.energias.includes(t)}
              onChange={(x) => setD({ ...d, energias: x.target.checked ? [...d.energias, t] : d.energias.filter((y) => y !== t) })} /> {NOMBRES_ENERGIA[t]}</label>)}
          </div></div>
        {d.energias.includes('OTRA') && <div className="campo"><label htmlFor="fe-otra">Otra energía *</label><input id="fe-otra" value={d.otras_energias} onChange={(x) => setD({ ...d, otras_energias: x.target.value })} />{e.otras_energias && <span className="error">{e.otras_energias}</span>}</div>}
        <div className="campo"><label htmlFor="fe-obs">Observaciones</label><textarea id="fe-obs" value={d.observaciones} onChange={(x) => setD({ ...d, observaciones: x.target.value })} /></div>
        <label className="casilla"><input type="checkbox" checked={d.obligatoria} onChange={(x) => setD({ ...d, obligatoria: x.target.checked })} /> Obligatoria: el LOTO de esta máquina debe registrarse punto por punto</label>
        {e.obligatoria && <span className="error">{e.obligatoria}</span>}
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Un cambio hecho por alguien que no es de prevención deja la ficha pendiente de revisión.</p>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}

/**
 * Partes sugeridas según los planos eléctricos: línea Hartmann (preparación de pasta, vacío y agua, moldeadora, secador,
 * stacker) y termoformadora TPM de 3 estaciones (formación U1/D1, pre-secado U2/D2, secado U3/D3, regadera, hidráulica, stacker).
 */
const PARTES_HARTMANN = ['Moldeadora', 'Secador', 'Stacker', 'Preparación de pasta', 'Disgregación', 'Depuración', 'Vacío y agua', 'Calentador de aire'];
const PARTES_TPM = ['Formación', 'Pre-secado', 'Secado', 'Regadera', 'Hidráulica', 'Stacker', 'Pasta y circulación'];
/** Numeración de Hartmann 2 y 3 (Luis): motor o bomba de 4 cifras que empieza en 1 es de H2 y en 2 es de H3. */
const avisoNumeracion = (maquina: string, texto: string) => {
  const n = /hartmann\s*([23])\b/i.exec(maquina)?.[1];
  if (!n) return null;
  const otra = n === '2' ? '2' : '1';
  const t = texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const m = new RegExp(`(?:^|[^A-Z0-9])(?:MOTOR|BOMBA|AGITADOR|VENTILADOR|VALVULA|M|P|B|Q|EV)[\\s.-]?(${otra}\\d{3})(?![0-9])`).exec(t);
  return m ? `El equipo ${m[1]} empieza en ${otra}: por la numeración del plano es de Hartmann ${n === '2' ? '3' : '2'}, no de Hartmann ${n}. Revise la máquina antes de guardar.` : null;
};

const partesSugeridas = (maquina: string) => (/tpm/i.test(maquina) ? PARTES_TPM : /hartmann|keyes/i.test(maquina) ? PARTES_HARTMANN : [...PARTES_HARTMANN, ...PARTES_TPM]);

function DialogoPunto({ maquinaId, maquina, punto, siguiente, partes, alCerrar }: { maquinaId: string; maquina: string; punto: Punto | null; siguiente: number; partes: string[]; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ codigo: punto?.codigo ?? `P${siguiente}`, orden: punto?.orden ?? siguiente, ubicacion: punto?.ubicacion ?? '', descripcion: punto?.descripcion ?? '',
    tipo_energia: punto?.tipo_energia ?? ('ELECTRICA' as Energia), dispositivo: punto?.dispositivo ?? '', instrucciones: punto?.instrucciones ?? '',
    metodo_verificacion: punto?.metodo_verificacion ?? '', activo: punto?.activo ?? true, parte: punto?.parte ?? '' });
  const [fotoId, setFotoId] = useState<string | null>(punto?.foto_id ?? null);
  const [foto, setFoto] = useState<File | null>(null);
  const m = useMutation({
    mutationFn: async () => {
      const foto_id = foto ? await subirDocumento(foto) : fotoId;
      const cuerpo = { ...d, parte: d.parte || null, foto_id };
      return punto ? api.put(`/seguridad/puntos/${punto.id}`, cuerpo) : api.post(`/maquinas/${maquinaId}/seguridad/puntos`, cuerpo);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['seguridad-maquina', maquinaId] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  const campo = (k: 'ubicacion' | 'descripcion' | 'dispositivo' | 'instrucciones' | 'metodo_verificacion', etiqueta: string, area = false) => (
    <div className="campo"><label htmlFor={`pa-${k}`}>{etiqueta} *</label>
      {area ? <textarea id={`pa-${k}`} required value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} /> : <input id={`pa-${k}`} required value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} />}
      {e[k] && <span className="error">{e[k]}</span>}</div>
  );
  return (
    <Modal titulo={punto ? `Punto de aislamiento ${punto.codigo}` : 'Nuevo punto de aislamiento'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="rejilla">
          <div className="campo"><label htmlFor="pa-codigo">Identificador *</label><input id="pa-codigo" required value={d.codigo} onChange={(x) => setD({ ...d, codigo: x.target.value })} />{e.codigo && <span className="error">{e.codigo}</span>}</div>
          <div className="campo"><label htmlFor="pa-orden">Orden de bloqueo</label><input id="pa-orden" type="number" min={1} value={d.orden} onChange={(x) => setD({ ...d, orden: Number(x.target.value) })} /></div>
          <div className="campo"><label htmlFor="pa-energia">Energía</label><select id="pa-energia" value={d.tipo_energia} onChange={(x) => setD({ ...d, tipo_energia: x.target.value as Energia })}>
            {TIPOS_ENERGIA.map((t) => <option key={t} value={t}>{NOMBRES_ENERGIA[t]}</option>)}</select></div>
        </div>
        {campo('descripcion', 'Descripción del punto')}
        {(() => { const a = avisoNumeracion(maquina, `${d.codigo} ${d.ubicacion} ${d.descripcion} ${d.dispositivo}`); return a && <div className="alerta aviso" role="alert">{a}</div>; })()}
        <div className="campo"><label htmlFor="pa-parte">Parte de la máquina</label>
          <input id="pa-parte" list="pa-partes" maxLength={80} placeholder="Ej.: Moldeadora, Secador, Stacker" value={d.parte} onChange={(x) => setD({ ...d, parte: x.target.value })} />
          <datalist id="pa-partes">{[...new Set([...partes, ...partesSugeridas(maquina)])].map((x) => <option key={x} value={x} />)}</datalist>
          {e.parte && <span className="error">{e.parte}</span>}
          <small style={{ color: 'var(--gris-3)' }}>Un trabajo bloquea solo la parte que interviene: si se trabaja en el stacker no se bloquea la moldeadora. SIGI la reconoce por el equipo de la carta Gantt o el nombre del trabajo.</small></div>
        <div className="rejilla">{campo('ubicacion', 'Ubicación')}{campo('dispositivo', 'Dispositivo de aislamiento (interruptor, válvula…)')}</div>
        {campo('instrucciones', 'Cómo aislar', true)}
        {campo('metodo_verificacion', 'Cómo verificar energía cero', true)}
        <div className="campo"><label htmlFor="pa-foto">Fotografía del punto{fotoId && !foto ? ' (tiene foto)' : ''}</label>
          <input id="pa-foto" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(x) => setFoto(x.target.files?.[0] ?? null)} />
          {fotoId && <button type="button" className="enlace" onClick={() => { setFotoId(null); setFoto(null); }}>Quitar foto</button>}{e.foto_id && <span className="error">{e.foto_id}</span>}</div>
        {punto && <label className="casilla"><input type="checkbox" checked={d.activo} onChange={(x) => setD({ ...d, activo: x.target.checked })} /> Punto activo</label>}
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}
