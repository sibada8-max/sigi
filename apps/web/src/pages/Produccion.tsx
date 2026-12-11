import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_ESTADO_REPORTE, NOMBRES_PRIORIDAD, PRIORIDADES, ESTADOS_MAQUINA_REPORTE } from '@sigi/shared';
import { api, ErrorApi, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { DialogoPuesta } from './Atencion';

interface Registro { id: string; hora_inicio: string; contador_inicial: string | null; unidad: string; nombres: string; apellidos: string; segundos_totales: number; segundos_detenido: number }
interface Detencion { id: string; codigo: string; categoria: 'TECNICA' | 'OPERACIONAL'; inicio: string }
interface FallaAbierta { id: string; codigo: string; descripcion: string; prioridad: string; estado_maquina: string; reportado_en: string; tipo: string; categoria: string }
interface SolicitudAbierta { id: string; codigo: string; prioridad: string; estado: string; estado_nombre: string; creada_en: string }
interface MaquinaPanel {
  id: string; codigo: string; nombre: string; area: string; nave: string; planta: string;
  estado: 'DETENIDA' | 'RESTRINGIDA' | 'CON_SOLICITUD' | 'EN_PRODUCCION' | 'SIN_REGISTRO';
  registro_abierto: Registro | null; detencion_abierta: Detencion | null; fallas_abiertas: FallaAbierta[];
  solicitudes_abiertas: SolicitudAbierta[]; ultimo_contador: string | null;
}
interface Panel { hora_servidor: string; maquinas: MaquinaPanel[] }
interface TipoDetencion { id: string; codigo: string; nombre: string; categoria: 'TECNICA' | 'OPERACIONAL'; solicitud_modo: 'SIEMPRE' | 'NUNCA' | 'OPCIONAL'; especialidad: string | null }

const ESTADOS = {
  DETENIDA: { texto: 'Detenida', clase: 'rojo' },
  RESTRINGIDA: { texto: 'Operando con restricción', clase: 'amarillo' },
  CON_SOLICITUD: { texto: 'Con solicitud abierta', clase: 'amarillo' },
  EN_PRODUCCION: { texto: 'En producción', clase: 'verde' },
  SIN_REGISTRO: { texto: 'Sin registro de producción', clase: 'gris' },
} as const;

export function duracion(seg: number) {
  const s = Math.max(0, Math.floor(seg));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/** Reloj sincronizado con la hora del servidor: los cronómetros se calculan desde marcas del servidor, no desde el navegador. */
export function useRelojServidor(horaServidor: string | undefined) {
  const [desfase, setDesfase] = useState(0);
  const [, setTic] = useState(0);
  useEffect(() => { if (horaServidor) setDesfase(new Date(horaServidor).getTime() - Date.now()); }, [horaServidor]);
  useEffect(() => { const t = setInterval(() => setTic((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  return (desde: string) => (Date.now() + desfase - new Date(desde).getTime()) / 1000;
}

/** Panel del operador (5.1): sus máquinas, registro de producción y botón NOTIFICAR FALLA. */
export function Produccion() {
  const { puede } = useSesion();
  const qc = useQueryClient();
  const panel = useQuery({ queryKey: ['panel'], queryFn: () => api.get<Panel>('/produccion/panel'), refetchInterval: 15_000 });
  const transcurrido = useRelojServidor(panel.data?.hora_servidor);
  const [fallaEn, setFallaEn] = useState<MaquinaPanel | null>(null);
  const [inicioEn, setInicioEn] = useState<MaquinaPanel | null>(null);
  const [cierreEn, setCierreEn] = useState<MaquinaPanel | null>(null);
  const [reanudarEn, setReanudarEn] = useState<MaquinaPanel | null>(null);
  const [puestaEn, setPuestaEn] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const refrescar = () => qc.invalidateQueries({ queryKey: ['panel'] });

  if (panel.isLoading) return <Cargando />;
  if (panel.error) return <MensajeError error={panel.error} />;
  const maquinas = panel.data!.maquinas;

  return (
    <div>
      <div className="cabecera">
        <h1>Panel de producción</h1>
        {puede('falla.registrar') && maquinas.length > 0 && (
          <button className="btn peligro btn-falla" onClick={() => setFallaEn(maquinas[0]!)}>⚠ NOTIFICAR FALLA</button>
        )}
      </div>
      {aviso && <div className="alerta ok">{aviso} <button className="btn secundario chico" onClick={() => setAviso(null)}>Cerrar</button></div>}
      {maquinas.length === 0 && <div className="vacio">No tiene máquinas asignadas. Solicite al administrador que configure su alcance.</div>}
      <div className="tarjetas-maquina panel-produccion">
        {maquinas.map((m) => {
          const est = ESTADOS[m.estado];
          const reg = m.registro_abierto;
          const det = m.detencion_abierta;
          return (
            <div key={m.id} className={`maquina estado-${est.clase}`}>
              <div className="cabecera" style={{ marginBottom: 6 }}>
                <h3 style={{ margin: 0 }}><Link to={`/app/maquinas/${m.id}`}>{m.nombre}</Link></h3>
                <span className={`estado ${est.clase}`}>{est.texto}</span>
              </div>
              <div className="ubic">{m.codigo} · {m.area}</div>

              {det && (() => {
                const entregada = m.solicitudes_abiertas.some((s) => s.estado === 'PENDIENTE_PUESTA_EN_MARCHA');
                return (
                  <div className={`alerta ${entregada ? 'info' : 'error'}`} style={{ marginTop: 10 }}>
                    <b>Detenida hace <span className="mono">{duracion(transcurrido(det.inicio))}</span></b>
                    <div>{entregada
                      ? 'Mantenimiento terminó y entregó la máquina. Producción debe confirmar la puesta en marcha para cerrar la detención.'
                      : det.categoria === 'TECNICA' ? 'Falla técnica: espera de mantenimiento' : 'Detención operacional'} · {det.codigo}</div>
                  </div>
                );
              })()}
              {m.fallas_abiertas.map((f) => (
                <div key={f.id} style={{ fontSize: '0.85rem', marginTop: 6 }}>
                  <span className={`estado ${f.prioridad === 'CRITICA' || f.prioridad === 'ALTA' ? 'rojo' : 'amarillo'}`}>{NOMBRES_PRIORIDAD[f.prioridad as 'ALTA']}</span>{' '}
                  <b>{f.tipo}</b>: {f.descripcion} <span style={{ color: 'var(--gris-3)' }}>({f.codigo})</span>
                </div>
              ))}
              {m.solicitudes_abiertas.map((s) => (
                <div key={s.id} style={{ fontSize: '0.85rem', marginTop: 6 }}>
                  Solicitud <b>{s.codigo}</b> · {s.estado_nombre} · espera <span className="mono">{duracion(transcurrido(s.creada_en))}</span>
                  {s.estado === 'PENDIENTE_PUESTA_EN_MARCHA' && puede('puesta_marcha.confirmar') && (
                    <div className="alerta ok" style={{ marginTop: 6 }}>Mantenimiento entregó la máquina.{' '}
                      <button className="btn exito chico" onClick={() => setPuestaEn(s.id)}>Confirmar puesta en marcha</button></div>
                  )}
                </div>
              ))}
              {reg && (
                <div style={{ marginTop: 10, fontSize: '0.9rem' }}>
                  <b>Registro en curso</b> desde {fechaHora(reg.hora_inicio)} ({reg.nombres} {reg.apellidos})
                  <div>Tiempo: <span className="mono">{duracion(transcurrido(reg.hora_inicio))}</span>{reg.contador_inicial !== null && <> · Contador inicial {Number(reg.contador_inicial)}</>}</div>
                </div>
              )}

              <div className="acciones" style={{ marginTop: 12 }}>
                {puede('falla.registrar') && <button className="btn peligro" onClick={() => setFallaEn(m)}>Notificar falla</button>}
                {puede('produccion.registrar') && (reg
                  ? <button className="btn" onClick={() => setCierreEn(m)}>Cerrar registro</button>
                  : <button className="btn" onClick={() => setInicioEn(m)}>Iniciar registro</button>)}
                {det && det.categoria === 'OPERACIONAL' && puede('puesta_marcha.confirmar') &&
                  <button className="btn exito" onClick={() => setReanudarEn(m)}>Reanudar producción</button>}
              </div>
            </div>
          );
        })}
      </div>

      {fallaEn && <NotificarFalla maquinas={maquinas} inicial={fallaEn} alCerrar={() => setFallaEn(null)}
        alGuardar={(msg) => { setFallaEn(null); setAviso(msg); void refrescar(); }} />}
      {inicioEn && <IniciarRegistro maquina={inicioEn} alCerrar={() => setInicioEn(null)} alGuardar={() => { setInicioEn(null); void refrescar(); }} />}
      {cierreEn && cierreEn.registro_abierto && <CerrarRegistro maquina={cierreEn} registro={cierreEn.registro_abierto} alCerrar={() => setCierreEn(null)}
        alGuardar={(msg) => { setCierreEn(null); setAviso(msg); void refrescar(); }} />}
      {reanudarEn && reanudarEn.detencion_abierta && <Reanudar maquina={reanudarEn} detencion={reanudarEn.detencion_abierta} alCerrar={() => setReanudarEn(null)}
        alGuardar={(msg) => { setReanudarEn(null); setAviso(msg); void refrescar(); }} />}
      {puestaEn && <DialogoPuesta id={puestaEn} alCerrar={() => setPuestaEn(null)}
        alListo={(det) => { setPuestaEn(null); setAviso(`Puesta en marcha confirmada. Solicitud cerrada.${det ? ` Detención ${det} terminada: la máquina vuelve a producción.` : ''}`); void refrescar(); }} />}
    </div>
  );
}

function NotificarFalla({ maquinas, inicial, alCerrar, alGuardar }: { maquinas: MaquinaPanel[]; inicial: MaquinaPanel; alCerrar: () => void; alGuardar: (m: string) => void }) {
  const tipos = useQuery({ queryKey: ['tipos-detencion'], queryFn: () => api.get<TipoDetencion[]>('/tipos-detencion') });
  const [maquinaId, setMaquinaId] = useState(inicial.id);
  const [tipoId, setTipoId] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [prioridad, setPrioridad] = useState<(typeof PRIORIDADES)[number]>('ALTA');
  const [estadoMaquina, setEstadoMaquina] = useState<(typeof ESTADOS_MAQUINA_REPORTE)[number]>('DETENIDA');
  const [observaciones, setObservaciones] = useState('');
  const [requiere, setRequiere] = useState(false);
  const [foto, setFoto] = useState<File | null>(null);
  const tipo = tipos.data?.find((t) => t.id === tipoId);

  const enviar = useMutation({
    mutationFn: async () => {
      let foto_id: string | null = null;
      if (foto) {
        const fd = new FormData();
        fd.append('archivo', foto);
        const r = await fetch('/api/archivos', { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'X-SIGI': '1' } });
        const j = await r.json();
        if (!r.ok) throw new ErrorApi(r.status, j.error?.codigo ?? 'ERROR', j.error?.mensaje ?? 'No se pudo subir la fotografía');
        foto_id = j.id;
      }
      return api.post<{ falla: { codigo: string }; solicitud: { codigo: string } | null; detencion: { codigo: string } | null }>('/fallas', {
        maquina_id: maquinaId, tipo_detencion_id: tipoId, descripcion, prioridad, estado_maquina: estadoMaquina,
        observaciones, requiere_mantenimiento: tipo?.solicitud_modo === 'OPCIONAL' ? requiere : undefined, foto_id,
      });
    },
    onSuccess: (r) => alGuardar(
      `Falla ${r.falla.codigo} registrada.` +
      (r.solicitud ? ` Se creó la solicitud de mantenimiento ${r.solicitud.codigo} y quedó visible para mantenimiento y supervisión. El aviso automático (sonido y push) a técnicos se activa en la etapa 3.` : ' No requiere mantenimiento.'),
    ),
  });
  const err = erroresDeCampo(enviar.error);
  const submit = (e: FormEvent) => { e.preventDefault(); enviar.mutate(); };

  return (
    <Modal titulo="NOTIFICAR FALLA" alCerrar={alCerrar}>
      <form onSubmit={submit}>
        {enviar.error && !Object.keys(err).length ? <MensajeError error={enviar.error} /> : null}
        <div className="campo"><label htmlFor="f-maq">Máquina *</label>
          <select id="f-maq" value={maquinaId} onChange={(e) => setMaquinaId(e.target.value)}>
            {maquinas.map((m) => <option key={m.id} value={m.id}>{m.nombre} ({m.codigo})</option>)}
          </select></div>
        <div className="campo"><label>Tipo de falla o detención *</label>
          {tipos.isLoading ? <Cargando /> : (
            <div className="botones-tipo">
              {tipos.data!.map((t) => (
                <button type="button" key={t.id} className={`btn ${tipoId === t.id ? '' : 'secundario'} ${t.categoria === 'TECNICA' ? 'tipo-tecnica' : ''}`}
                  onClick={() => setTipoId(t.id)} aria-pressed={tipoId === t.id}>{t.nombre}</button>
              ))}
            </div>
          )}
          {tipo && <small style={{ color: 'var(--gris-3)' }}>{tipo.categoria === 'TECNICA' ? `Falla técnica${tipo.especialidad ? ` (${tipo.especialidad})` : ''}: genera solicitud de mantenimiento.` : 'Detención operacional.'}</small>}
          {err.tipo_detencion_id && <span className="error">Seleccione el tipo</span>}
        </div>
        {tipo?.solicitud_modo === 'OPCIONAL' && (
          <label className="check"><input type="checkbox" checked={requiere} onChange={(e) => setRequiere(e.target.checked)} /> Requiere mantenimiento</label>
        )}
        <div className="campo"><label htmlFor="f-desc">Descripción *</label>
          <textarea id="f-desc" required value={descripcion} onChange={(e) => setDescripcion(e.target.value)} placeholder="Qué ocurre, dónde, qué se observa" />
          {err.descripcion && <span className="error">{err.descripcion}</span>}</div>
        <div className="rejilla">
          <div className="campo"><label htmlFor="f-pri">Prioridad *</label>
            <select id="f-pri" value={prioridad} onChange={(e) => setPrioridad(e.target.value as 'ALTA')}>
              {PRIORIDADES.map((p) => <option key={p} value={p}>{NOMBRES_PRIORIDAD[p]}</option>)}
            </select></div>
          <div className="campo"><label htmlFor="f-est">Estado de la máquina *</label>
            <select id="f-est" value={estadoMaquina} onChange={(e) => setEstadoMaquina(e.target.value as 'DETENIDA')}>
              {ESTADOS_MAQUINA_REPORTE.map((p) => <option key={p} value={p}>{NOMBRES_ESTADO_REPORTE[p]}</option>)}
            </select></div>
        </div>
        <div className="campo"><label htmlFor="f-foto">Fotografía (opcional)</label>
          <input id="f-foto" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(e) => setFoto(e.target.files?.[0] ?? null)} /></div>
        <div className="campo"><label htmlFor="f-obs">Observaciones</label>
          <textarea id="f-obs" value={observaciones} onChange={(e) => setObservaciones(e.target.value)} /></div>
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>La fecha y hora las registra el servidor al enviar.</p>
        <div className="acciones">
          <button className="btn peligro" type="submit" disabled={!tipoId || enviar.isPending}>{enviar.isPending ? 'Registrando…' : 'Registrar falla'}</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}

function IniciarRegistro({ maquina, alCerrar, alGuardar }: { maquina: MaquinaPanel; alCerrar: () => void; alGuardar: () => void }) {
  const [contador, setContador] = useState(maquina.ultimo_contador !== null ? String(Number(maquina.ultimo_contador)) : '');
  const [hora, setHora] = useState('');
  const [unidad, setUnidad] = useState('unidades');
  const [obs, setObs] = useState('');
  const iniciar = useMutation({
    mutationFn: () => api.post('/produccion/registros', {
      maquina_id: maquina.id, contador_inicial: contador === '' ? null : Number(contador), unidad, observaciones: obs,
      hora_inicio: hora ? new Date(hora).toISOString() : undefined,
    }),
    onSuccess: alGuardar,
  });
  const err = erroresDeCampo(iniciar.error);
  return (
    <Modal titulo={`Iniciar registro · ${maquina.nombre}`} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); iniciar.mutate(); }}>
        {iniciar.error && !Object.keys(err).length ? <MensajeError error={iniciar.error} /> : null}
        <div className="rejilla">
          <div className="campo"><label htmlFor="r-cont">Contador inicial</label>
            <input id="r-cont" type="number" min="0" step="any" inputMode="decimal" value={contador} onChange={(e) => setContador(e.target.value)} />
            {maquina.ultimo_contador !== null && <small style={{ color: 'var(--gris-3)' }}>Último contador final registrado: {Number(maquina.ultimo_contador)}</small>}
            {err.contador_inicial && <span className="error">{err.contador_inicial}</span>}</div>
          <div className="campo"><label htmlFor="r-uni">Unidad</label><input id="r-uni" value={unidad} onChange={(e) => setUnidad(e.target.value)} /></div>
          <div className="campo"><label htmlFor="r-hora">Hora de inicio</label>
            <input id="r-hora" type="datetime-local" value={hora} onChange={(e) => setHora(e.target.value)} />
            <small style={{ color: 'var(--gris-3)' }}>Vacío = ahora (hora del servidor). Máximo 12 horas atrás.</small></div>
        </div>
        <div className="campo"><label htmlFor="r-obs">Observaciones</label><textarea id="r-obs" value={obs} onChange={(e) => setObs(e.target.value)} /></div>
        <div className="acciones">
          <button className="btn" type="submit" disabled={iniciar.isPending}>Iniciar</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}

function CerrarRegistro({ maquina, registro, alCerrar, alGuardar }: { maquina: MaquinaPanel; registro: Registro; alCerrar: () => void; alGuardar: (m: string) => void }) {
  const conContador = registro.contador_inicial !== null;
  const [final, setFinal] = useState('');
  const [volumen, setVolumen] = useState('');
  const [obs, setObs] = useState('');
  const calculado = conContador && final !== '' ? Number(final) - Number(registro.contador_inicial) : null;
  const cerrar = useMutation({
    mutationFn: () => api.post<{ volumen_producido: string; segundos_totales: number; segundos_detenido: number; unidad: string }>(`/produccion/registros/${registro.id}/cerrar`, {
      contador_final: conContador && final !== '' ? Number(final) : null, volumen_producido: !conContador && volumen !== '' ? Number(volumen) : null, observaciones: obs,
    }),
    onSuccess: (r) => alGuardar(`Registro cerrado: ${Number(r.volumen_producido)} ${r.unidad}. Tiempo total ${duracion(r.segundos_totales)}, detenido ${duracion(r.segundos_detenido)}, efectivo ${duracion(r.segundos_totales - r.segundos_detenido)}.`),
  });
  return (
    <Modal titulo={`Cerrar registro · ${maquina.nombre}`} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); cerrar.mutate(); }}>
        <MensajeError error={cerrar.error} />
        {conContador ? (
          <div className="campo"><label htmlFor="c-fin">Contador final *</label>
            <input id="c-fin" type="number" min="0" step="any" inputMode="decimal" required value={final} onChange={(e) => setFinal(e.target.value)} />
            <small>Contador inicial: {Number(registro.contador_inicial)} · Volumen calculado: <b>{calculado !== null ? calculado : '—'}</b> {registro.unidad}</small></div>
        ) : (
          <div className="campo"><label htmlFor="c-vol">Volumen producido *</label>
            <input id="c-vol" type="number" min="0" step="any" inputMode="decimal" required value={volumen} onChange={(e) => setVolumen(e.target.value)} /></div>
        )}
        <div className="campo"><label htmlFor="c-obs">Observaciones</label><textarea id="c-obs" value={obs} onChange={(e) => setObs(e.target.value)} /></div>
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>La hora de término la registra el servidor. El tiempo detenido se descuenta automáticamente del tiempo efectivo.</p>
        <div className="acciones">
          <button className="btn" type="submit" disabled={cerrar.isPending}>Cerrar registro</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}

function Reanudar({ maquina, detencion, alCerrar, alGuardar }: { maquina: MaquinaPanel; detencion: Detencion; alCerrar: () => void; alGuardar: (m: string) => void }) {
  const [obs, setObs] = useState('');
  const r = useMutation({
    mutationFn: () => api.post<{ segundos_detenido: number }>(`/detenciones/${detencion.id}/reanudar`, { observaciones: obs }),
    onSuccess: (x) => alGuardar(`Producción reanudada en ${maquina.nombre}. Detención de ${duracion(x.segundos_detenido)}.`),
  });
  return (
    <Modal titulo={`Reanudar producción · ${maquina.nombre}`} alCerrar={alCerrar}>
      <p>Confirma que la detención operacional {detencion.codigo} terminó y la máquina vuelve a producir.</p>
      <MensajeError error={r.error} />
      <div className="campo"><label htmlFor="re-obs">Observaciones</label><textarea id="re-obs" value={obs} onChange={(e) => setObs(e.target.value)} /></div>
      <div className="acciones">
        <button className="btn exito" disabled={r.isPending} onClick={() => r.mutate()}>Confirmar reanudación</button>
        <button className="btn secundario" onClick={alCerrar}>Cancelar</button>
      </div>
    </Modal>
  );
}
