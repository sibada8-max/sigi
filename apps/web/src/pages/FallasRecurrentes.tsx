import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { DialogoOrden } from './Preventivo';

export interface FilaRecurrente {
  id: string; codigo: string; maquina_id: string; especialidad_id: string | null; nombre: string; palabras: string[];
  estado: 'ABIERTA' | 'EN_REVISION' | 'EN_CARTA_GANTT' | 'CERRADA' | 'DESCARTADA'; cantidad: number; primera_en: string; ultima_en: string;
  ventana_horas: number; repeticiones_permitidas: number; orden_id: string | null; revisada_en: string | null; nota_revision: string | null;
  cerrada_en: string | null; motivo_cierre: string | null; detectada_en: string; maquina: string; nave: string; area: string; especialidad: string | null;
  orden_codigo: string | null; orden_estado: string | null; orden_fecha: string | null; orden_titulo: string | null;
  programa_id: string | null; programa_codigo: string | null; programa_titulo: string | null; revisada_por: string | null; cerrada_por: string | null;
}
interface Reporte {
  id: string; codigo: string; descripcion: string; observaciones: string | null; reportado_en: string; prioridad: string; estado_maquina: string; tipo: string;
  detencion: string | null; solicitud_id: string | null; solicitud: string | null; solicitud_estado: string | null; reportado_por: string;
  minutos_detenida: number | null; lo_que_encontro_el_tecnico: string | null;
}
interface Configuracion {
  activo: boolean; ventana_horas: number; repeticiones_permitidas: number; palabras_ignoradas: string[];
  grupos: { id: string; nombre: string; palabras: string[]; creado_por: string | null }[];
}

export const ESTADO_RECURRENCIA: Record<FilaRecurrente['estado'], { texto: string; clase: string }> = {
  ABIERTA: { texto: 'Sin revisar', clase: 'rojo' },
  EN_REVISION: { texto: 'En revisión a fondo', clase: 'amarillo' },
  EN_CARTA_GANTT: { texto: 'En carta Gantt', clase: 'azul' },
  CERRADA: { texto: 'Cerrada', clase: 'verde' },
  DESCARTADA: { texto: 'Descartada', clase: 'gris' },
};
const ventanaTexto = (h: number) => (h % 24 === 0 ? `${h / 24} día${h === 24 ? '' : 's'}` : `${h} horas`);
const vigente = (e: FilaRecurrente['estado']) => e === 'ABIERTA' || e === 'EN_REVISION' || e === 'EN_CARTA_GANTT';

/**
 * Fallas recurrentes (v0.14.0): SIGI avisa al supervisor eléctrico o mecánico cuando una misma falla se repite más de lo permitido
 * en una máquina, reconociendo la falla aunque cada operador la escriba distinto.
 */
export function FallasRecurrentes() {
  const [pestana, setPestana] = useState<'vigentes' | 'cerradas' | 'palabras'>('vigentes');
  return (
    <div>
      <h1>Fallas recurrentes</h1>
      <div className="pestanas">
        <button className={pestana === 'vigentes' ? 'activa' : ''} onClick={() => setPestana('vigentes')}>Por atender</button>
        <button className={pestana === 'cerradas' ? 'activa' : ''} onClick={() => setPestana('cerradas')}>Cerradas</button>
        <button className={pestana === 'palabras' ? 'activa' : ''} onClick={() => setPestana('palabras')}>Palabras asociadas y regla</button>
      </div>
      {pestana === 'palabras' ? <PalabrasYRegla /> : <Lista estado={pestana} />}
    </div>
  );
}

function Lista({ estado }: { estado: 'vigentes' | 'cerradas' }) {
  const q = useQuery({ queryKey: ['fallas-recurrentes', estado], queryFn: () => api.get<FilaRecurrente[]>(`/fallas-recurrentes?estado=${estado}`) });
  const conf = useQuery({ queryKey: ['fallas-recurrentes', 'configuracion'], queryFn: () => api.get<Configuracion>('/fallas-recurrentes/configuracion') });
  if (q.isLoading) return <Cargando />;
  return (
    <>
      <MensajeError error={q.error} />
      {estado === 'vigentes' && conf.data && (
        <p style={{ color: 'var(--gris-3)' }}>
          {conf.data.activo
            ? <>SIGI avisa al supervisor cuando la misma falla se repite <b>más de {conf.data.repeticiones_permitidas} veces en {ventanaTexto(conf.data.ventana_horas)}</b> en una máquina
              (eléctricas al supervisor de electrocontrol, mecánicas al supervisor mecánico). Varios reportes de una misma detención cuentan una vez.</>
            : <b>La detección de fallas recurrentes está desactivada.</b>}
        </p>
      )}
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Aviso</th><th>Máquina</th><th>Falla</th><th>Veces</th><th>Último reporte</th><th>Estado</th></tr></thead>
        <tbody>
          {q.data?.length === 0 && <tr><td colSpan={6} className="vacio">{estado === 'vigentes' ? 'No hay fallas recurrentes por atender.' : 'Todavía no hay avisos cerrados.'}</td></tr>}
          {q.data?.map((r) => (
            <tr key={r.id}>
              <td><Link className="mono" to={`/app/fallas-recurrentes/${r.id}`}>{r.codigo}</Link></td>
              <td><b>{r.maquina}</b><div style={{ fontSize: '0.8rem' }}>{r.nave} · {r.area}</div></td>
              <td><b>{r.nombre}</b>{r.especialidad ? ` · ${r.especialidad}` : ''}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>Escrito como: {r.palabras.join(', ')}</div></td>
              <td><b>{r.cantidad}</b> en {ventanaTexto(r.ventana_horas)}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{fechaHora(r.ultima_en)}</td>
              <td><span className={`estado ${ESTADO_RECURRENCIA[r.estado].clase}`}>{ESTADO_RECURRENCIA[r.estado].texto}</span>
                {r.orden_codigo && <div style={{ fontSize: '0.8rem' }}>Orden {r.orden_codigo}{r.programa_codigo ? ` · ${r.programa_codigo}` : ''}</div>}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </>
  );
}

export function DetalleFallaRecurrente() {
  const { id } = useParams();
  const { puede } = useSesion();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['falla-recurrente', id], queryFn: () => api.get<FilaRecurrente & { fallas: Reporte[] }>(`/fallas-recurrentes/${id}`) });
  const [dialogo, setDialogo] = useState<'gantt' | 'revisar' | 'cerrar' | null>(null);
  const refrescar = () => { void qc.invalidateQueries({ queryKey: ['falla-recurrente', id] }); void qc.invalidateQueries({ queryKey: ['fallas-recurrentes'] }); };
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const r = q.data!;
  const gestiona = puede('preventivo.gestionar') && vigente(r.estado);
  const ejemplos = [...new Set(r.fallas.map((f) => f.descripcion))].slice(0, 5).join(' / ');
  return (
    <div>
      <p><Link to="/app/fallas-recurrentes">← Fallas recurrentes</Link></p>
      <h1>{r.nombre} · {r.maquina} <span className="mono" style={{ fontSize: '1rem', color: 'var(--gris-3)' }}>{r.codigo}</span></h1>
      <div className="tarjeta">
        <p style={{ fontSize: '1.1rem' }}>Se repitió <b>{r.cantidad} veces</b> en {ventanaTexto(r.ventana_horas)} (regla: más de {r.repeticiones_permitidas}).
          {' '}<span className={`estado ${ESTADO_RECURRENCIA[r.estado].clase}`}>{ESTADO_RECURRENCIA[r.estado].texto}</span></p>
        <div className="rejilla">
          <div><b>Máquina:</b> {r.maquina} · {r.nave} · {r.area}</div>
          <div><b>Especialidad:</b> {r.especialidad ?? 'Sin especialidad'}</div>
          <div><b>Primer reporte:</b> {fechaHora(r.primera_en)}</div>
          <div><b>Último reporte:</b> {fechaHora(r.ultima_en)}</div>
          <div><b>Detectada:</b> {fechaHora(r.detectada_en)}</div>
          <div><b>SIGI la reconoció por:</b> {r.palabras.join(', ')}</div>
        </div>
        {r.nota_revision && <div className="alerta aviso" style={{ marginTop: 12 }}><b>Revisión a fondo</b> ({r.revisada_por}, {fechaHora(r.revisada_en)}): {r.nota_revision}</div>}
        {r.orden_id && <div className="alerta info" style={{ marginTop: 12 }}><b>En la carta Gantt:</b> <Link to={`/app/ordenes/${r.orden_id}`}>{r.orden_codigo} · {r.orden_titulo}</Link>
          {' '}para el {r.orden_fecha} ({r.orden_estado?.toLowerCase().replace(/_/g, ' ')})
          {r.programa_id && <> en el programa <Link to={`/app/programas/${r.programa_id}`}>{r.programa_codigo} · {r.programa_titulo}</Link></>}.</div>}
        {r.cerrada_en && <div className="alerta ok" style={{ marginTop: 12 }}><b>{r.estado === 'DESCARTADA' ? 'Descartada' : 'Cerrada'}</b> por {r.cerrada_por} el {fechaHora(r.cerrada_en)}: {r.motivo_cierre}</div>}
        {gestiona && (
          <div className="acciones" style={{ marginTop: 12 }}>
            <button className="btn" onClick={() => setDialogo('gantt')}>{r.orden_id ? 'Programar otro trabajo' : 'Incluir en carta Gantt'}</button>
            <button className="btn secundario" onClick={() => setDialogo('revisar')}>{r.nota_revision ? 'Actualizar revisión' : 'Revisar a fondo'}</button>
            <button className="btn secundario" onClick={() => setDialogo('cerrar')}>Cerrar aviso</button>
          </div>
        )}
      </div>

      <h2>Reportes que forman el aviso</h2>
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Fecha</th><th>Lo que escribió el operador</th><th>Tipo</th><th>Máquina</th><th>Solicitud</th><th>Lo que encontró el técnico</th></tr></thead>
        <tbody>{r.fallas.map((f) => (
          <tr key={f.id}>
            <td style={{ whiteSpace: 'nowrap' }}>{fechaHora(f.reportado_en)}<div className="mono" style={{ fontSize: '0.75rem' }}>{f.codigo}</div></td>
            <td><b>{f.descripcion}</b>{f.observaciones && <div style={{ fontSize: '0.8rem' }}>{f.observaciones}</div>}<div style={{ fontSize: '0.75rem', color: 'var(--gris-3)' }}>{f.reportado_por}</div></td>
            <td>{f.tipo}</td>
            <td>{f.estado_maquina === 'DETENIDA' ? <>Detenida{f.minutos_detenida != null ? ` ${f.minutos_detenida} min` : ''}{f.detencion && <div className="mono" style={{ fontSize: '0.75rem' }}>{f.detencion}</div>}</> : f.estado_maquina === 'OPERANDO_RESTRINGIDA' ? 'Operando con restricción' : 'Operando'}</td>
            <td>{f.solicitud_id ? <Link className="mono" to={`/app/solicitudes/${f.solicitud_id}`}>{f.solicitud}</Link> : '—'}</td>
            <td style={{ fontSize: '0.85rem' }}>{f.lo_que_encontro_el_tecnico ?? <span style={{ color: 'var(--gris-3)' }}>Sin cierre técnico</span>}</td>
          </tr>
        ))}</tbody>
      </table></div>

      {dialogo === 'gantt' && <DialogoOrden alCerrar={() => { setDialogo(null); refrescar(); }} fallaRecurrenteId={r.id}
        inicial={{ maquina_id: r.maquina_id, especialidad_id: r.especialidad_id ?? '', titulo: `Revisión a fondo: ${r.nombre.toLowerCase()} (falla recurrente)`.slice(0, 200),
          descripcion: `Falla recurrente ${r.codigo}: se repitió ${r.cantidad} veces en ${ventanaTexto(r.ventana_horas)} (${fechaHora(r.primera_en)} a ${fechaHora(r.ultima_en)}). Reportes: ${ejemplos}`.slice(0, 4000) }} />}
      {dialogo === 'revisar' && <DialogoTexto titulo="Revisar a fondo" etiqueta="¿Qué se revisará y quién? (análisis de causa, mediciones, repuestos)" boton="Guardar revisión"
        inicial={r.nota_revision ?? ''} url={`/fallas-recurrentes/${r.id}/revisar`} campo="nota" alCerrar={() => { setDialogo(null); refrescar(); }} />}
      {dialogo === 'cerrar' && <DialogoTexto titulo="Cerrar aviso" etiqueta="¿Qué se hizo o por qué se cierra?" boton="Cerrar aviso" inicial="" descartable
        url={`/fallas-recurrentes/${r.id}/cerrar`} campo="motivo" alCerrar={() => { setDialogo(null); refrescar(); }} />}
    </div>
  );
}

function DialogoTexto({ titulo, etiqueta, boton, inicial, url, campo, descartable, alCerrar }: {
  titulo: string; etiqueta: string; boton: string; inicial: string; url: string; campo: string; descartable?: boolean; alCerrar: () => void;
}) {
  const [texto, setTexto] = useState(inicial);
  const [descartar, setDescartar] = useState(false);
  const m = useMutation({ mutationFn: () => api.post(url, { [campo]: texto, ...(descartable ? { descartar } : {}) }), onSuccess: alCerrar });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="rc-texto">{etiqueta} *</label><textarea id="rc-texto" required value={texto} onChange={(x) => setTexto(x.target.value)} />{e[campo] && <span className="error">{e[campo]}</span>}</div>
        {descartable && <label className="casilla"><input type="checkbox" checked={descartar} onChange={(x) => setDescartar(x.target.checked)} /> No era la misma falla (SIGI asoció mal las palabras): descartar</label>}
        <button className="btn" type="submit" disabled={m.isPending}>{boton}</button>
      </form>
    </Modal>
  );
}

/** Regla de detección, palabras que no cuentan y grupos de palabras asociadas, con una prueba de texto. */
function PalabrasYRegla() {
  const { puede } = useSesion();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['fallas-recurrentes', 'configuracion'], queryFn: () => api.get<Configuracion>('/fallas-recurrentes/configuracion') });
  const [grupo, setGrupo] = useState<Configuracion['grupos'][number] | 'nuevo' | null>(null);
  const [regla, setRegla] = useState(false);
  const desactivar = useMutation({ mutationFn: (id: string) => api.post(`/fallas-recurrentes/grupos/${id}/desactivar`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['fallas-recurrentes', 'configuracion'] }) });
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const c = q.data!;
  const edita = puede('preventivo.gestionar');
  return (
    <>
      <div className="tarjeta">
        <h2 style={{ marginTop: 0 }}>Regla</h2>
        <p>{c.activo ? <>Avisar cuando la misma falla se repite <b>más de {c.repeticiones_permitidas} veces en {ventanaTexto(c.ventana_horas)}</b> en la misma máquina y especialidad.</>
          : <b>Desactivada: SIGI no está buscando fallas recurrentes.</b>}</p>
        <p style={{ fontSize: '0.9rem', color: 'var(--gris-3)' }}>SIGI no cuenta palabras como "falla", "dañado", "malo", "no funciona", "revisar", ni el nombre de la máquina.
          {c.palabras_ignoradas.length > 0 && <> Tampoco: <b>{c.palabras_ignoradas.join(', ')}</b>.</>} Reconoce plurales y errores de tipeo (calefator = calefactor).</p>
        {edita && <button className="btn secundario" onClick={() => setRegla(true)}>Cambiar regla</button>}
      </div>
      <ProbarTexto />
      <h2>Palabras asociadas</h2>
      <p style={{ color: 'var(--gris-3)' }}>Todas las palabras de un grupo cuentan como la misma falla. Por ejemplo, "resistencia quemada" y "falla de calefactor" son Calefactor.</p>
      {edita && <p><button className="btn" onClick={() => setGrupo('nuevo')}>Nuevo grupo</button></p>}
      <MensajeError error={desactivar.error} />
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Grupo</th><th>Palabras</th><th>Creado por</th><th /></tr></thead>
        <tbody>{c.grupos.map((g) => (
          <tr key={g.id}>
            <td><b>{g.nombre}</b></td>
            <td>{g.palabras.join(', ')}</td>
            <td style={{ fontSize: '0.85rem' }}>{g.creado_por ?? 'SIGI (inicial)'}</td>
            <td>{edita && <div className="acciones">
              <button className="btn secundario chico" onClick={() => setGrupo(g)}>Editar</button>
              <button className="btn secundario chico" disabled={desactivar.isPending} onClick={() => desactivar.mutate(g.id)}>Quitar</button></div>}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {grupo && <DialogoGrupo grupo={grupo === 'nuevo' ? null : grupo} alCerrar={() => setGrupo(null)} />}
      {regla && <DialogoRegla c={c} alCerrar={() => setRegla(false)} />}
    </>
  );
}

const lista = (t: string) => t.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

function DialogoGrupo({ grupo, alCerrar }: { grupo: Configuracion['grupos'][number] | null; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [nombre, setNombre] = useState(grupo?.nombre ?? '');
  const [palabras, setPalabras] = useState(grupo?.palabras.join(', ') ?? '');
  const m = useMutation({
    mutationFn: () => (grupo ? api.put(`/fallas-recurrentes/grupos/${grupo.id}`, { nombre, palabras: lista(palabras) }) : api.post('/fallas-recurrentes/grupos', { nombre, palabras: lista(palabras) })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['fallas-recurrentes', 'configuracion'] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={grupo ? `Editar ${grupo.nombre}` : 'Nuevo grupo de palabras'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="g-nom">Nombre (cómo aparece en el aviso) *</label><input id="g-nom" required value={nombre} placeholder="Stacker" onChange={(x) => setNombre(x.target.value)} />{e.nombre && <span className="error">{e.nombre}</span>}</div>
        <div className="campo"><label htmlFor="g-pal">Palabras, separadas por coma *</label><textarea id="g-pal" required value={palabras} placeholder="stacker, apilador, apiladora" onChange={(x) => setPalabras(x.target.value)} />
          {e.palabras && <span className="error">{e.palabras}</span>}
          <span style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>Escriba cada palabra una vez, en singular. Para dos palabras juntas escríbalas con espacio: "sensor temperatura".</span></div>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}

function DialogoRegla({ c, alCerrar }: { c: Configuracion; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ activo: c.activo, repeticiones_permitidas: String(c.repeticiones_permitidas), dias: String(c.ventana_horas / 24), palabras: c.palabras_ignoradas.join(', ') });
  const m = useMutation({
    mutationFn: () => api.put('/fallas-recurrentes/configuracion', { activo: d.activo, repeticiones_permitidas: Number(d.repeticiones_permitidas),
      ventana_horas: Math.round(Number(d.dias) * 24), palabras_ignoradas: lista(d.palabras) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['fallas-recurrentes'] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Regla de fallas recurrentes" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <label className="casilla"><input type="checkbox" checked={d.activo} onChange={(x) => setD({ ...d, activo: x.target.checked })} /> Buscar fallas recurrentes y avisar al supervisor</label>
        <div className="rejilla">
          <div className="campo"><label htmlFor="r-rep">Avisar cuando se repite más de (veces) *</label><input id="r-rep" type="number" min={1} max={100} required value={d.repeticiones_permitidas} onChange={(x) => setD({ ...d, repeticiones_permitidas: x.target.value })} />{e.repeticiones_permitidas && <span className="error">{e.repeticiones_permitidas}</span>}</div>
          <div className="campo"><label htmlFor="r-dias">Dentro de (días) *</label><input id="r-dias" type="number" min={0.5} max={30} step={0.5} required value={d.dias} onChange={(x) => setD({ ...d, dias: x.target.value })} />{e.ventana_horas && <span className="error">{e.ventana_horas}</span>}</div>
        </div>
        <div className="campo"><label htmlFor="r-ign">Otras palabras que no identifican la falla (separadas por coma)</label><textarea id="r-ign" value={d.palabras} placeholder="formato, cambio" onChange={(x) => setD({ ...d, palabras: x.target.value })} /></div>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}

function ProbarTexto() {
  const [texto, setTexto] = useState('');
  const m = useMutation({ mutationFn: () => api.post<{ terminos: { nombre: string; grupo: boolean; palabras: string[] }[] }>('/fallas-recurrentes/probar', { texto }) });
  return (
    <div className="tarjeta">
      <h2 style={{ marginTop: 0 }}>Probar cómo entiende SIGI un reporte</h2>
      <form onSubmit={(x) => { x.preventDefault(); if (texto.trim()) m.mutate(); }} className="acciones" style={{ alignItems: 'flex-end' }}>
        <div className="campo" style={{ flex: 1, marginBottom: 0 }}><label htmlFor="p-txt">Texto como lo escribiría un operador</label><input id="p-txt" value={texto} placeholder="calefactores dañados en zona 2" onChange={(x) => setTexto(x.target.value)} /></div>
        <button className="btn secundario" type="submit" disabled={m.isPending}>Probar</button>
      </form>
      <MensajeError error={m.error} />
      {m.data && (m.data.terminos.length === 0 ? <p>SIGI no encontró una pieza o sistema en ese texto: no lo contaría como repetición de otra falla.</p> : (
        <p>SIGI lo cuenta como: {m.data.terminos.map((t, i) => <span key={i} className={`estado ${t.grupo ? 'azul' : 'gris'}`} style={{ marginRight: 6 }}>{t.nombre}{t.grupo ? '' : ' (palabra suelta)'}</span>)}</p>
      ))}
    </div>
  );
}
