import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { Catalogo, Maquina } from '../lib/tipos';
import { MensajeError } from '../components/ui';
import { SelectorTecnico } from './Ordenes';
import { subirDocumento } from './Preventivo';

interface LineaPropuesta {
  n: number; equipo: string | null; descripcion: string; seccion: string | null; ejecutores: string | null; n_ejecutores: number | null; horas: number | null;
  hora_inicio: string | null; hora_fin: string | null; es_bloqueo: boolean; incluir: boolean; maquina_id: string | null; responsable_id: string | null;
  especialidad_id: string | null; duracion_estimada_min: number; duracion_supuesta: boolean; requiere_loto: boolean; descripcion_orden: string | null;
  personas: { texto: string; usuario: string | null }[]; ejecutores_ids: string[]; sin_usuario: string[];
}
interface Propuesta {
  archivo: { id: string; nombre: string }; titulo: string | null; fecha: string | null; encabezados: string[];
  requisitos_produccion: string[]; advertencias: string[]; lineas: LineaPropuesta[];
}
interface Fila { incluir: boolean; maquina_id: string; titulo: string; responsable_id: string; especialidad_id: string; duracion: string;
  hora_inicio: string; hora_fin: string; requiere_loto: boolean; equipo: string; ejecutores: string; descripcion: string;
  ejecutores_ids: string[]; matriz_familia_id: string; procedimiento_familia_id: string }
interface DocVigente { id: string; familia_id: string; codigo: string; estado: string; maquinas: string | null; titulo?: string; nombre_actividad?: string }

/**
 * Importar la carta Gantt (PDF) de una detención programada. SIGI lee el PDF y propone los trabajos;
 * el supervisor revisa cada línea (máquina, responsable, duración, LOTO) y confirma. Nada se crea antes de confirmar.
 */
export function ImportarCarta() {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const maquinas = useQuery({ queryKey: ['maquinas'], queryFn: () => api.get<Maquina[]>('/maquinas') });
  const mats = useQuery({ queryKey: ['matrices', 'vigentes'], queryFn: () => api.get<DocVigente[]>('/matrices') });
  const procs = useQuery({ queryKey: ['procedimientos', 'vigentes'], queryFn: () => api.get<DocVigente[]>('/procedimientos') });
  const [archivo, setArchivo] = useState<File | null>(null);
  const [prop, setProp] = useState<Propuesta | null>(null);
  const [cab, setCab] = useState({ titulo: '', fecha: '', requisitos: '', descripcion: '' });
  const [filas, setFilas] = useState<Fila[]>([]);

  const leer = useMutation({
    mutationFn: async () => api.post<Propuesta>('/programas/importar/analizar', { archivo_id: await subirDocumento(archivo!) }),
    onSuccess: (p) => {
      setProp(p);
      setCab({ titulo: p.titulo ?? p.archivo.nombre.replace(/\.pdf$/i, ''), fecha: p.fecha ?? '', requisitos: p.requisitos_produccion.join('\n'),
        descripcion: p.encabezados.join(' · ') });
      setFilas(p.lineas.map((l) => ({
        incluir: l.incluir, maquina_id: l.maquina_id ?? '', titulo: l.descripcion.slice(0, 200), responsable_id: l.responsable_id ?? '', especialidad_id: l.especialidad_id ?? '',
        duracion: String(l.duracion_estimada_min), hora_inicio: l.hora_inicio ?? '', hora_fin: l.hora_fin ?? '', requiere_loto: l.requiere_loto,
        equipo: l.equipo ?? '', ejecutores: l.ejecutores ?? '', descripcion: l.descripcion_orden ?? '',
        ejecutores_ids: l.ejecutores_ids, matriz_familia_id: '', procedimiento_familia_id: '',
      })));
    },
  });
  const incluidas = filas.filter((f) => f.incluir);
  const faltan = incluidas.filter((f) => !f.maquina_id).length;
  const confirmar = useMutation({
    mutationFn: () => api.post<{ id: string; codigo: string; ordenes: number }>('/programas/importar/confirmar', {
      programa: { titulo: cab.titulo, fecha: cab.fecha, descripcion: cab.descripcion || null, archivo_id: prop!.archivo.id,
        requisitos_produccion: cab.requisitos.split('\n').map((x) => x.trim()).filter(Boolean) },
      ordenes: incluidas.map((f) => ({
        maquina_id: f.maquina_id, titulo: f.titulo, descripcion: f.descripcion || null, especialidad_id: f.especialidad_id || null, responsable_id: f.responsable_id || null,
        fecha_programada: cab.fecha, duracion_estimada_min: Number(f.duracion), requiere_loto: f.requiere_loto, equipo: f.equipo || null, ejecutores: f.ejecutores || null,
        hora_inicio: f.hora_inicio || null, hora_fin: f.hora_fin || null, ejecutores_ids: f.ejecutores_ids.filter((x) => x !== f.responsable_id),
        matriz_familia_id: f.matriz_familia_id || null, procedimiento_familia_id: f.procedimiento_familia_id || null,
      })),
    }),
    onSuccess: (r) => { for (const k of ['programas', 'ordenes', 'panel-tecnico']) void qc.invalidateQueries({ queryKey: [k] }); navegar(`/app/programas/${r.id}`); },
  });
  const cambiar = (i: number, c: Partial<Fila>) => setFilas(filas.map((f, j) => (j === i ? { ...f, ...c } : f)));
  const equipos = [...new Set(filas.map((f) => f.equipo))];
  const docEquipo = (eq: string, c: Partial<Fila>) => setFilas(filas.map((f) => (f.equipo === eq && !prop?.lineas[filas.indexOf(f)]?.es_bloqueo ? { ...f, ...c } : f)));
  const sinUsuario = [...new Set(prop?.lineas.flatMap((l) => l.sin_usuario) ?? [])];
  const maquinaEquipo = (eq: string, maquina_id: string) => setFilas(filas.map((f) => (f.equipo === eq ? { ...f, maquina_id, responsable_id: f.maquina_id === maquina_id ? f.responsable_id : '' } : f)));

  return (
    <div>
      <p><Link to="/app/preventivo">← Preventivo y órdenes</Link></p>
      <h1>Importar carta Gantt</h1>
      <p style={{ color: 'var(--gris-3)' }}>Suba el PDF de la carta Gantt. SIGI propone el programa y sus trabajos; revise cada línea y confirme. No se crea ninguna orden hasta que usted confirme.</p>
      <div className="tarjeta">
        <form onSubmit={(e) => { e.preventDefault(); if (archivo) leer.mutate(); }} className="acciones">
          <input id="cg-arch" type="file" accept="application/pdf" required onChange={(e) => { setArchivo(e.target.files?.[0] ?? null); setProp(null); }} />
          <button className="btn" type="submit" disabled={!archivo || leer.isPending}>{leer.isPending ? 'Leyendo…' : 'Leer carta Gantt'}</button>
        </form>
        <MensajeError error={leer.error} />
      </div>

      {prop && (
        <>
          {prop.advertencias.map((a) => <div key={a} className="alerta error">{a}</div>)}
          <div className="tarjeta">
            <h2>Programa</h2>
            <div className="rejilla">
              <div className="campo"><label htmlFor="cg-tit">Título *</label><input id="cg-tit" required value={cab.titulo} onChange={(e) => setCab({ ...cab, titulo: e.target.value })} /></div>
              <div className="campo"><label htmlFor="cg-fec">Fecha de la detención *</label><input id="cg-fec" type="date" required value={cab.fecha} onChange={(e) => setCab({ ...cab, fecha: e.target.value })} /></div>
            </div>
            <div className="campo"><label htmlFor="cg-req">Solicitar a producción (uno por línea)</label><textarea id="cg-req" value={cab.requisitos} onChange={(e) => setCab({ ...cab, requisitos: e.target.value })} /></div>
          </div>

          <h2>Trabajos leídos ({filas.length}) · se crearán {incluidas.length}</h2>
          {sinUsuario.length > 0 && <div className="alerta error">
            <b>Ejecutores de la carta sin usuario en SIGI:</b> {sinUsuario.join(', ')}. No recibirán el aviso. Pida al administrador que los cree
            (perfil de técnico de turno o de horario administrativo) y luego agréguelos en cada orden con "Ejecutores".</div>}
          <div className="alerta info">
            Las líneas de <b>bloqueo</b> del eléctrico de turno no se crean como órdenes: cada trabajo que interviene el equipo tiene su propio procedimiento LOTO
            con firma de prevención, y el bloqueo de la carta queda anotado en su descripción. Puede incluirlas si lo necesita.
          </div>
          {equipos.map((eq) => (
            <div key={eq} className="tarjeta" style={{ padding: 0 }}>
              <div className="cabecera" style={{ padding: '10px 12px' }}>
                <b>{eq || 'Sin equipo'}</b>
                <span className="acciones" style={{ fontSize: '0.85rem' }}>
                <select aria-label={`Matriz de ${eq}`} value={filas.find((f) => f.equipo === eq && f.incluir)?.matriz_familia_id ?? ''} onChange={(e) => docEquipo(eq, { matriz_familia_id: e.target.value })}>
                  <option value="">Sin matriz de riesgo</option>{mats.data?.filter((x) => x.estado === 'VIGENTE').map((x) => <option key={x.id} value={x.familia_id}>{x.codigo} · {x.titulo}</option>)}
                </select>
                <select aria-label={`Procedimiento de ${eq}`} value={filas.find((f) => f.equipo === eq && f.incluir)?.procedimiento_familia_id ?? ''} onChange={(e) => docEquipo(eq, { procedimiento_familia_id: e.target.value })}>
                  <option value="">Sin procedimiento</option>{procs.data?.filter((x) => x.estado === 'VIGENTE').map((x) => <option key={x.id} value={x.familia_id}>{x.codigo} · {x.nombre_actividad}</option>)}
                </select>
                <label>Máquina para todo el equipo{' '}
                  <select aria-label={`Máquina de ${eq}`} value="" onChange={(e) => e.target.value && maquinaEquipo(eq, e.target.value)}>
                    <option value="">Elegir…</option>{maquinas.data?.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
                  </select>
                </label></span>
              </div>
              <div className="tabla-caja"><table>
                <thead><tr><th>Crear</th><th>Trabajo</th><th>Máquina *</th><th>Responsable</th><th>Especialidad</th><th>Min</th><th>Horario</th><th>LOTO</th><th>Ejecutores (carta)</th></tr></thead>
                <tbody>{filas.map((f, i) => f.equipo !== eq ? null : (
                  <tr key={i} style={f.incluir ? undefined : { opacity: 0.55 }} data-linea={i + 1}>
                    <td><input type="checkbox" aria-label={`Crear trabajo ${i + 1}`} checked={f.incluir} onChange={(e) => cambiar(i, { incluir: e.target.checked })} /></td>
                    <td style={{ minWidth: 220 }}>
                      {prop.lineas[i]!.es_bloqueo && <span className="estado amarillo">Bloqueo</span>}{' '}
                      <input aria-label={`Título del trabajo ${i + 1}`} value={f.titulo} onChange={(e) => cambiar(i, { titulo: e.target.value })} style={{ width: '100%' }} />
                    </td>
                    <td>
                      <select aria-label={`Máquina del trabajo ${i + 1}`} value={f.maquina_id} onChange={(e) => cambiar(i, { maquina_id: e.target.value, responsable_id: '' })}
                        style={f.incluir && !f.maquina_id ? { borderColor: 'var(--rojo)' } : undefined}>
                        <option value="">Elegir…</option>{maquinas.data?.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
                      </select>
                    </td>
                    <td>
                      {f.maquina_id ? <SelectorTecnico id={`cg-resp-${i}`} maquinaId={f.maquina_id} valor={f.responsable_id} alCambiar={(v) => cambiar(i, { responsable_id: v })} vacio="Sin responsable" />
                        : <span className="vacio">Elija máquina</span>}
                      {prop.lineas[i]!.personas.length > 0 && <div style={{ fontSize: '0.75rem', color: 'var(--gris-3)' }}>
                        {prop.lineas[i]!.personas.map((p) => `${p.texto} → ${p.usuario ?? 'no encontrado en SIGI'}`).join(' · ')}</div>}
                    </td>
                    <td>
                      <select aria-label={`Especialidad del trabajo ${i + 1}`} value={f.especialidad_id} onChange={(e) => cambiar(i, { especialidad_id: e.target.value })}>
                        <option value="">—</option>{cat.data?.especialidades.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
                      </select>
                    </td>
                    <td><input aria-label={`Duración del trabajo ${i + 1}`} type="number" min={1} value={f.duracion} onChange={(e) => cambiar(i, { duracion: e.target.value })} style={{ width: 70 }} />
                      {prop.lineas[i]!.duracion_supuesta && <div style={{ fontSize: '0.75rem', color: 'var(--gris-3)' }}>sin horas en la carta</div>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <input aria-label={`Inicio del trabajo ${i + 1}`} type="time" value={f.hora_inicio} onChange={(e) => cambiar(i, { hora_inicio: e.target.value })} />{' '}
                      <input aria-label={`Término del trabajo ${i + 1}`} type="time" value={f.hora_fin} onChange={(e) => cambiar(i, { hora_fin: e.target.value })} />
                    </td>
                    <td><input type="checkbox" aria-label={`LOTO del trabajo ${i + 1}`} checked={f.requiere_loto} onChange={(e) => cambiar(i, { requiere_loto: e.target.checked })} /></td>
                    <td style={{ fontSize: '0.85rem' }}>{f.ejecutores || '—'}{prop.lineas[i]!.n_ejecutores ? ` (${prop.lineas[i]!.n_ejecutores})` : ''}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            </div>
          ))}
          <MensajeError error={confirmar.error} />
          {faltan > 0 && <div className="alerta error">Falta elegir la máquina en {faltan} trabajo(s) a crear.</div>}
          <div className="acciones">
            <button className="btn exito grande" disabled={confirmar.isPending || !incluidas.length || faltan > 0 || !cab.fecha || cab.titulo.trim().length < 3}
              onClick={() => confirmar.mutate()}>{confirmar.isPending ? 'Creando…' : `Confirmar y crear programa con ${incluidas.length} trabajo(s)`}</button>
          </div>
        </>
      )}
    </div>
  );
}
