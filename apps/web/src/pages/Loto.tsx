import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { VerificadoresPorCerrar } from '../components/VerificadorLoto';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';

interface Pendiente {
  id: string; codigo: string; solicitud_id: string | null; solicitud_codigo: string | null; orden_id?: string | null; orden_codigo?: string | null; orden_titulo?: string | null; prioridad: keyof typeof NOMBRES_PRIORIDAD; maquina: string; ubicacion: string | null;
  iniciado_en: string; terminado_en: string | null; candados: string | null; en_camino_en: string | null; firmado_en: string | null;
  rechazado_en: string | null; motivo_rechazo: string | null; tecnico: string; tecnico_telefono?: string | null; en_camino: string | null;
  grupal?: boolean; modo?: string; caja_departamental?: string | null;
  puntos?: { punto: string; ubicacion: string; energia: string; candado: string; responsable: string; telefono: string | null; en: string }[];
  candados_puestos?: { candado: string; tipo: string; responsable: string; telefono: string | null; empresa: string | null; en: string }[];
}

function enlace(p: { solicitud_id: string | null; orden_id?: string | null }) {
  return p.orden_id ? `/app/ordenes/${p.orden_id}` : p.solicitud_id ? `/app/solicitudes/${p.solicitud_id}` : '/app/preventivo';
}

const tel = (t: string | null | undefined) => (t ? <> · <a href={`tel:${t}`}>{t}</a></> : null);

/** Máquinas con bloqueos LOTO sin retirar y quién responde por cada candado (también los que ya terminaron su parte y no retiraron). */
function EquiposBloqueados({ lista }: { lista: Pendiente[] }) {
  const porMaquina = new Map<string, Pendiente[]>();
  for (const p of lista) porMaquina.set(p.maquina, [...(porMaquina.get(p.maquina) ?? []), p]);
  return (
    <>
      <h2>Equipos que siguen bloqueados ({porMaquina.size})</h2>
      {porMaquina.size === 0 ? <p className="vacio">No hay equipos bloqueados en este momento.</p> : (
        <div className="rejilla-maquinas">
          {[...porMaquina.entries()].map(([maquina, permisos]) => (
            <div key={maquina} className="tarjeta" style={{ borderLeft: '4px solid var(--rojo)' }}>
              <div className="cabecera" style={{ marginBottom: 4 }}><b>🔒 {maquina}</b><span className="estado rojo">Bloqueado</span></div>
              {permisos.map((p) => (
                <div key={p.id} style={{ fontSize: '0.9rem', marginTop: 6 }}>
                  <div><Link to={enlace(p)} className="mono">{p.codigo}</Link> · {p.grupal ? 'Bloqueo grupal (carta Gantt)' : p.orden_id ? `Orden ${p.orden_codigo ?? ''}` : `Solicitud ${p.solicitud_codigo ?? ''}`}{p.caja_departamental ? ` · caja departamental: ${p.caja_departamental}` : ''}
                    {' · '}{p.firmado_en ? (p.modo === 'AUTOVERIFICADO' ? 'trabajo autorizado (autoverificado)' : 'trabajo autorizado') : p.terminado_en ? 'esperando firma de prevención' : 'bloqueos en curso'}
                    {' · '}desde {fechaHora(p.iniciado_en)}</div>
                  <div><b>Responsable del bloqueo:</b> {p.tecnico}{tel(p.tecnico_telefono)}</div>
                  {p.puntos && p.puntos.length > 0 ? (
                    <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{p.puntos.map((x) => (
                      <li key={x.punto}>Punto {x.punto} ({x.ubicacion}) · candado <b>{x.candado}</b> · bloqueó {x.responsable}{tel(x.telefono)}</li>
                    ))}</ul>
                  ) : p.candados ? <div>Candados de bloqueo: {p.candados}</div> : null}
                  {p.candados_puestos && p.candados_puestos.length > 0 ? (
                    <div><b>Candados que siguen puestos en la caja ({p.candados_puestos.length}):</b>
                      <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{p.candados_puestos.map((c) => (
                        <li key={`${c.candado}-${c.en}`}>Candado <b>{c.candado}</b> · {c.responsable}{c.tipo === 'SUPERVISOR' ? ' (supervisor)' : c.empresa ? ` (${c.empresa})` : ''}{tel(c.telefono)} · desde {fechaHora(c.en)}</li>
                      ))}</ul></div>
                  ) : p.firmado_en ? <div style={{ color: 'var(--gris-3)' }}>Sin candados personales puestos: falta declarar el retiro de los bloqueos.</div> : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Bandeja del prevencionista: bloqueos en curso, listos para firmar y trabajos con permiso vigente. */
export function Loto() {
  const qc = useQueryClient();
  const { puede } = useSesion();
  const prevencion = puede('loto.autorizar');
  const q = useQuery({ queryKey: ['loto-pendientes'], queryFn: () => api.get<Pendiente[]>('/loto/pendientes'), refetchInterval: 30_000 });
  const enCamino = useMutation({
    mutationFn: (p: Pendiente) => api.post(p.orden_id ? `/ordenes/${p.orden_id}/loto/en-camino` : `/solicitudes/${p.solicitud_id}/loto/en-camino`),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['loto-pendientes'] }); void qc.invalidateQueries({ queryKey: ['notificaciones'] }); },
  });
  if (q.isLoading) return <Cargando />;
  const lista = q.data ?? [];
  const porFirmar = lista.filter((p) => !p.firmado_en);
  const vigentes = lista.filter((p) => p.firmado_en);
  return (
    <div>
      <h1>{prevencion ? "Permisos LOTO" : "Bloqueos LOTO activos"}</h1>
      <p style={{ color: 'var(--gris-3)' }}>{prevencion
        ? 'Cada trabajo exige su permiso LOTO. Recibe el aviso cuando el técnico comienza los bloqueos; revise en terreno y firme desde la solicitud.'
        : 'Bloqueos LOTO activos en sus máquinas (solo consulta). Cada trabajo exige su propio permiso LOTO firmado por prevención.'}</p>
      <MensajeError error={q.error ?? enCamino.error} />
      <EquiposBloqueados lista={lista} />
      <VerificadoresPorCerrar />
      <h2>{prevencion ? 'Por revisar y firmar' : 'Bloqueos en curso, esperando firma de prevención'} ({porFirmar.length})</h2>
      {porFirmar.length === 0 && <p className="vacio">No hay bloqueos pendientes.</p>}
      <div className="rejilla-maquinas">
        {porFirmar.map((p) => (
          <div key={p.id} className={`tarjeta ${p.terminado_en ? 'pulso' : ''}`}>
            <div className="cabecera" style={{ marginBottom: 4 }}><b>{p.maquina}</b><span className="mono">{p.codigo}</span></div>
            <div style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>{p.ubicacion ?? ''} · {p.orden_id ? `Orden ${p.orden_codigo ?? ''} (preventivo): ${p.orden_titulo ?? ''}` : `Solicitud ${p.solicitud_codigo}`} · prioridad {NOMBRES_PRIORIDAD[p.prioridad].toLowerCase()}</div>
            <div>Técnico: {p.tecnico} · inició {fechaHora(p.iniciado_en)}</div>
            <div>{p.terminado_en ? <span className="estado rojo">Bloqueos terminados: listo para firmar</span> : <span className="estado amarillo">Bloqueos en curso</span>}</div>
            {p.candados && <div>Candados: {p.candados}</div>}
            {p.rechazado_en && !p.terminado_en && <div style={{ fontSize: '0.85rem' }}>Corrección pedida: {p.motivo_rechazo}</div>}
            <div style={{ fontSize: '0.85rem' }}>{p.en_camino_en ? `En camino: ${p.en_camino} (${fechaHora(p.en_camino_en)})` : 'Nadie de prevención confirmó que va en camino'}</div>
            <div className="acciones" style={{ marginTop: 8 }}>
              {prevencion && !p.en_camino_en && <button className="btn" disabled={enCamino.isPending} onClick={() => enCamino.mutate(p)}>Voy en camino</button>}
              <Link className="btn secundario" to={enlace(p)}>{prevencion && p.terminado_en ? 'Revisar y firmar' : p.orden_id ? 'Ver orden' : 'Ver solicitud'}</Link>
              <Link className="btn secundario" to={`/app/loto/${p.id}/verificador`}>Verificador</Link>
            </div>
          </div>
        ))}
      </div>
      <h2>Trabajos con permiso firmado ({vigentes.length})</h2>
      {vigentes.length === 0 ? <p className="vacio">Ninguno en curso.</p> : (
        <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
          <thead><tr><th>Permiso</th><th>Máquina</th><th>Técnico</th><th>Candados</th><th>Firmado</th></tr></thead>
          <tbody>{vigentes.map((p) => (
            <tr key={p.id}><td><Link to={enlace(p)} className="mono">{p.codigo}</Link> · <Link to={`/app/loto/${p.id}/verificador`}>verificador</Link></td><td>{p.maquina}</td><td>{p.tecnico}</td><td>{p.candados}</td><td>{fechaHora(p.firmado_en)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {prevencion && <><Autoverificados /><ConfiguracionLoto /></>}
    </div>
  );
}

interface Autoverificado {
  id: string; codigo: string; solicitud_id: string; solicitud_codigo: string; maquina: string; candados: string | null; iniciado_en: string; firmado_en: string;
  motivo_autoverificacion: string; observaciones_tecnico: string | null; retiro_declarado_en: string | null; revisado_en: string | null;
  revision_resultado: 'CONFORME' | 'OBSERVADO' | null; revision_observaciones: string | null; tecnico: string; revisado_por: string | null;
}

/** Revisión posterior de los permisos que un técnico autoverificó sin prevencionista activo en la planta. */
function Autoverificados() {
  const q = useQuery({ queryKey: ['loto-autoverificados'], queryFn: () => api.get<Autoverificado[]>('/loto/autoverificados') });
  const [revisar, setRevisar] = useState<Autoverificado | null>(null);
  const pendientes = (q.data ?? []).filter((p) => !p.revisado_en);
  const revisados = (q.data ?? []).filter((p) => p.revisado_en);
  return (
    <>
      <h2>Autoverificados sin prevencionista: por revisar ({pendientes.length})</h2>
      <MensajeError error={q.error} />
      {pendientes.length === 0 ? <p className="vacio">No hay permisos autoverificados pendientes de revisión.</p> : (
        <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
          <thead><tr><th>Permiso</th><th>Máquina</th><th>Técnico</th><th>Candados</th><th>Autorizado</th><th>Motivo</th><th></th></tr></thead>
          <tbody>{pendientes.map((p) => (
            <tr key={p.id}><td><Link to={`/app/solicitudes/${p.solicitud_id}`} className="mono">{p.codigo}</Link></td><td>{p.maquina}</td><td>{p.tecnico}</td>
              <td>{p.candados}</td><td>{fechaHora(p.firmado_en)}</td><td>{p.motivo_autoverificacion}</td>
              <td><button className="btn chico" onClick={() => setRevisar(p)}>Revisar</button></td></tr>
          ))}</tbody>
        </table></div>
      )}
      {revisados.length > 0 && (
        <details style={{ marginBottom: 16 }}><summary>Revisados en los últimos 30 días ({revisados.length})</summary>
          <ul>{revisados.map((p) => <li key={p.id}><Link to={`/app/solicitudes/${p.solicitud_id}`}>{p.codigo}</Link> · {p.maquina} · {p.tecnico} ·{' '}
            {p.revision_resultado === 'CONFORME' ? 'conforme' : `observado: ${p.revision_observaciones}`} ({p.revisado_por}, {fechaHora(p.revisado_en)})</li>)}</ul>
        </details>
      )}
      {revisar && <DialogoRevision p={revisar} alCerrar={() => setRevisar(null)} />}
    </>
  );
}

function DialogoRevision({ p, alCerrar }: { p: Autoverificado; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [resultado, setResultado] = useState<'CONFORME' | 'OBSERVADO'>('CONFORME');
  const [obs, setObs] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/loto/${p.id}/revisar`, { resultado, observaciones: obs || null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['loto-autoverificados'] }); void qc.invalidateQueries({ queryKey: ['notificaciones'] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={`Revisar ${p.codigo}`} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate(); }}>
        <p>{p.tecnico} autorizó el trabajo en <b>{p.maquina}</b> el {fechaHora(p.firmado_en)} sin prevencionista. Candados: {p.candados}. Motivo: {p.motivo_autoverificacion}.</p>
        {m.error && !e.observaciones ? <MensajeError error={m.error} /> : null}
        <label className="casilla"><input type="radio" name="res" checked={resultado === 'CONFORME'} onChange={() => setResultado('CONFORME')} /> Conforme</label>
        <label className="casilla"><input type="radio" name="res" checked={resultado === 'OBSERVADO'} onChange={() => setResultado('OBSERVADO')} /> Con observaciones</label>
        <div className="campo"><label htmlFor="rv-obs">Observaciones{resultado === 'OBSERVADO' ? ' *' : ''}</label>
          <textarea id="rv-obs" required={resultado === 'OBSERVADO'} value={obs} onChange={(x) => setObs(x.target.value)} />
          {e.observaciones && <span className="error">{e.observaciones}</span>}</div>
        <button className="btn" type="submit" disabled={m.isPending}>Registrar revisión</button>
      </form>
    </Modal>
  );
}

interface ConfigLoto { autoverificacion_activa: boolean; prevencion_dias: number[]; prevencion_desde: string; prevencion_hasta: string; actualizado_en: string }
const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

/** Horario de prevención: dentro de él la firma del prevencionista es obligatoria; fuera, el técnico puede autoverificar. */
export function ConfiguracionLoto() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['loto-configuracion'], queryFn: () => api.get<ConfigLoto>('/loto/configuracion') });
  const [c, setC] = useState<ConfigLoto | null>(null);
  const [ok, setOk] = useState(false);
  useEffect(() => { if (q.data) setC(q.data); }, [q.data]);
  const m = useMutation({
    mutationFn: () => api.put('/loto/configuracion', { autoverificacion_activa: c!.autoverificacion_activa, prevencion_dias: c!.prevencion_dias, prevencion_desde: c!.prevencion_desde, prevencion_hasta: c!.prevencion_hasta }),
    onSuccess: () => { setOk(true); void qc.invalidateQueries({ queryKey: ['loto-configuracion'] }); },
  });
  const e = erroresDeCampo(m.error);
  if (!c) return <MensajeError error={q.error} />;
  const cambiar = (x: Partial<ConfigLoto>) => { setOk(false); setC({ ...c, ...x }); };
  return (
    <div className="tarjeta">
      <h2>Horario de prevención y LOTO sin prevencionista</h2>
      <p style={{ fontSize: '0.9rem' }}>Dentro de este horario la firma del prevencionista es obligatoria. Fuera de él (o si no hay prevencionistas registrados), el técnico de turno puede autorizar su trabajo dejando motivo, y prevención lo revisa después.</p>
      {ok && <div className="alerta ok">Configuración guardada.</div>}
      {m.error && !e.prevencion_hasta ? <MensajeError error={m.error} /> : null}
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate(); }}>
        <label className="casilla"><input type="checkbox" checked={c.autoverificacion_activa} onChange={(x) => cambiar({ autoverificacion_activa: x.target.checked })} />
          Permitir LOTO autoverificado por el técnico cuando no hay prevencionista activo</label>
        <div className="acciones" style={{ margin: '8px 0' }}>
          {DIAS_SEMANA.map((d, i) => (
            <label key={d} className="casilla"><input type="checkbox" checked={c.prevencion_dias.includes(i + 1)}
              onChange={(x) => cambiar({ prevencion_dias: x.target.checked ? [...c.prevencion_dias, i + 1].sort() : c.prevencion_dias.filter((y) => y !== i + 1) })} />{d}</label>
          ))}
        </div>
        <div className="acciones">
          <div className="campo"><label htmlFor="lp-desde">Desde</label><input id="lp-desde" type="time" required value={c.prevencion_desde} onChange={(x) => cambiar({ prevencion_desde: x.target.value })} /></div>
          <div className="campo"><label htmlFor="lp-hasta">Hasta</label><input id="lp-hasta" type="time" required value={c.prevencion_hasta} onChange={(x) => cambiar({ prevencion_hasta: x.target.value })} />
            {e.prevencion_hasta && <span className="error">{e.prevencion_hasta}</span>}</div>
        </div>
        <p style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>Hora de la planta. Última modificación: {fechaHora(c.actualizado_en)}.</p>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </div>
  );
}
