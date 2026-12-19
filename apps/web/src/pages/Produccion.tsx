import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_ESTADO_REPORTE, NOMBRES_PRIORIDAD, PRIORIDADES, ESTADOS_MAQUINA_REPORTE } from '@sigi/shared';
import { api, ErrorApi, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { DialogoPuesta } from './Atencion';
import { unidadVelocidad } from '@sigi/shared';

interface Registro {
  id: string; hora_inicio: string; contador_inicial: string | null; unidad: string; nombres: string; apellidos: string; segundos_totales: number; segundos_detenido: number;
  gpm_actual: string | null; piezas_actual: string | null; gpm_desde: string | null; golpes_en_curso: string | null; piezas_en_curso: string | null;
}
interface Detencion { id: string; codigo: string; categoria: 'TECNICA' | 'OPERACIONAL'; inicio: string }
interface FallaAbierta { id: string; codigo: string; descripcion: string; prioridad: string; estado_maquina: string; reportado_en: string; tipo: string; categoria: string }
interface SolicitudAbierta { id: string; codigo: string; prioridad: string; estado: string; estado_nombre: string; creada_en: string }
interface MaquinaPanel {
  id: string; codigo: string; nombre: string; area: string; nave: string; planta: string;
  estado: 'DETENIDA' | 'RESTRINGIDA' | 'CON_SOLICITUD' | 'EN_PRODUCCION' | 'SIN_REGISTRO';
  registro_abierto: Registro | null; detencion_abierta: Detencion | null; fallas_abiertas: FallaAbierta[];
  solicitudes_abiertas: SolicitudAbierta[]; ultimo_contador: string | null;
  produccion_por_gpm: boolean; piezas_por_golpe: string; unidad_velocidad: 'GOLPES' | 'CICLOS'; nave_id: string;
  formato_actual: { id: string; nombre: string; piezas_por_golpe: string | null; color: string | null; desde: string; nombres: string; apellidos: string } | null;
}
interface Formato { id: string; codigo: string; nombre: string; piezas_por_golpe: string | null; gpm_nominal: string | null; colores: string[]; descripcion: string | null; activo: boolean; maquinas: string[] }
interface Panel { hora_servidor: string; maquinas: MaquinaPanel[] }
interface TipoDetencion { id: string; codigo: string; nombre: string; categoria: 'TECNICA' | 'OPERACIONAL'; solicitud_modo: 'SIEMPRE' | 'NUNCA' | 'OPCIONAL'; especialidad: string | null }

const ESTADOS = {
  DETENIDA: { texto: 'Detenida', clase: 'rojo' },
  RESTRINGIDA: { texto: 'Operando con restricción', clase: 'amarillo' },
  CON_SOLICITUD: { texto: 'Con solicitud abierta', clase: 'amarillo' },
  EN_PRODUCCION: { texto: 'En producción', clase: 'verde' },
  SIN_REGISTRO: { texto: 'Sin registro de producción', clase: 'gris' },
} as const;

/** Número con separador de miles chileno (hasta 2 decimales). */
export const cifra = (v: string | number | null | undefined) =>
  v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('es-CL', { maximumFractionDigits: 2 });
const hhmm = (v: string) => new Date(v).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });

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
  const [gpmEn, setGpmEn] = useState<MaquinaPanel | null>(null);
  const [formatoEn, setFormatoEn] = useState<MaquinaPanel | null>(null);
  const [verFormatos, setVerFormatos] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const refrescar = () => qc.invalidateQueries({ queryKey: ['panel'] });

  if (panel.isLoading) return <Cargando />;
  if (panel.error) return <MensajeError error={panel.error} />;
  const maquinas = panel.data!.maquinas;
  // Máquinas agrupadas por nave, en el orden de las naves que entrega el servidor.
  const naves: [string, MaquinaPanel[]][] = [];
  for (const m of maquinas) { const g = naves.find(([n]) => n === m.nave); if (g) g[1].push(m); else naves.push([m.nave, [m]]); }

  return (
    <div>
      <div className="cabecera">
        <h1>Panel de producción</h1>
        {puede('produccion.formato.asignar') && maquinas.some((m) => m.produccion_por_gpm) && (
          <button className="btn secundario" onClick={() => setVerFormatos(true)}>Formatos de fabricación</button>
        )}
        {puede('falla.registrar') && maquinas.length > 0 && (
          <button className="btn peligro btn-falla" onClick={() => setFallaEn(maquinas[0]!)}>⚠ NOTIFICAR FALLA</button>
        )}
      </div>
      {aviso && <div className="alerta ok">{aviso} <button className="btn secundario chico" onClick={() => setAviso(null)}>Cerrar</button></div>}
      {maquinas.length === 0 && <div className="vacio">No tiene máquinas asignadas. Solicite al administrador que configure su alcance.</div>}
      {naves.map(([nave, lista]) => (
      <section key={nave} aria-labelledby={`nave-${nave}`}>
      {naves.length > 1 && <h2 id={`nave-${nave}`} className="titulo-nave">{nave}</h2>}
      <div className="tarjetas-maquina panel-produccion">
        {lista.map((m) => {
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
              {m.produccion_por_gpm && (
                <div className="formato-maquina">
                  Fabricando: {m.formato_actual
                    ? <b>{m.formato_actual.nombre}{m.formato_actual.color ? ` ${m.formato_actual.color}` : ''}</b>
                    : <span style={{ color: 'var(--gris-3)' }}>sin formato asignado</span>}
                  {' · '}{cifra(m.formato_actual?.piezas_por_golpe ?? m.piezas_por_golpe)} bandejas por {unidadVelocidad(m.unidad_velocidad).singular}
                </div>
              )}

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
                  {m.produccion_por_gpm && (reg.gpm_actual ? (
                    <div className="gpm-en-curso">
                      <div><b className="mono">{cifra(reg.gpm_actual)} {unidadVelocidad(m.unidad_velocidad).sigla}</b> × {cifra(reg.piezas_actual)} bandejas por {unidadVelocidad(m.unidad_velocidad).singular} desde {hhmm(reg.gpm_desde!)}</div>
                      <div>Producción bruta del registro: <b>{cifra(reg.golpes_en_curso)} {unidadVelocidad(m.unidad_velocidad).plural}</b> = <b>{cifra(reg.piezas_en_curso)} bandejas</b></div>
                    </div>
                  ) : <div className="alerta error" style={{ marginTop: 6 }}>Falta informar los {unidadVelocidad(m.unidad_velocidad).nombre} de la máquina.</div>)}
                </div>
              )}

              <div className="acciones" style={{ marginTop: 12 }}>
                {puede('falla.registrar') && <button className="btn peligro" onClick={() => setFallaEn(m)}>Notificar falla</button>}
                {puede('produccion.registrar') && (reg
                  ? <>
                    {m.produccion_por_gpm && <button className="btn secundario" onClick={() => setGpmEn(m)}>{reg.gpm_actual ? 'Cambiar' : 'Informar'} {unidadVelocidad(m.unidad_velocidad).sigla}</button>}
                    <button className="btn" onClick={() => setCierreEn(m)}>Cerrar registro</button>
                  </>
                  : <button className="btn" onClick={() => setInicioEn(m)}>Iniciar registro</button>)}
                {m.produccion_por_gpm && puede('produccion.formato.asignar') &&
                  <button className="btn secundario" onClick={() => setFormatoEn(m)}>{m.formato_actual ? 'Cambiar formato' : 'Asignar formato'}</button>}
                {det && det.categoria === 'OPERACIONAL' && puede('puesta_marcha.confirmar') &&
                  <button className="btn exito" onClick={() => setReanudarEn(m)}>Reanudar producción</button>}
              </div>
            </div>
          );
        })}
      </div>
      </section>
      ))}

      {fallaEn && <NotificarFalla maquinas={maquinas} inicial={fallaEn} alCerrar={() => setFallaEn(null)}
        alGuardar={(msg) => { setFallaEn(null); setAviso(msg); void refrescar(); }} />}
      {inicioEn && <IniciarRegistro maquina={inicioEn} alCerrar={() => setInicioEn(null)} alGuardar={() => { setInicioEn(null); void refrescar(); }} />}
      {cierreEn && cierreEn.registro_abierto && <CerrarRegistro maquina={cierreEn} registro={cierreEn.registro_abierto} alCerrar={() => setCierreEn(null)}
        alGuardar={(msg) => { setCierreEn(null); setAviso(msg); void refrescar(); void qc.invalidateQueries({ queryKey: ['produccion-bruta'] }); }} />}
      {reanudarEn && reanudarEn.detencion_abierta && <Reanudar maquina={reanudarEn} detencion={reanudarEn.detencion_abierta} alCerrar={() => setReanudarEn(null)}
        alGuardar={(msg) => { setReanudarEn(null); setAviso(msg); void refrescar(); }} />}
      {gpmEn && gpmEn.registro_abierto && <CambiarGpm maquina={gpmEn} registro={gpmEn.registro_abierto} alCerrar={() => setGpmEn(null)}
        alGuardar={(msg) => { setGpmEn(null); setAviso(msg); void refrescar(); void qc.invalidateQueries({ queryKey: ['produccion-bruta'] }); }} />}
      {formatoEn && <AsignarFormato maquina={formatoEn} alCerrar={() => setFormatoEn(null)}
        alGuardar={(msg) => { setFormatoEn(null); setAviso(msg); void refrescar(); void qc.invalidateQueries({ queryKey: ['produccion-bruta'] }); }} />}
      {verFormatos && <CatalogoFormatos maquinas={maquinas.filter((m) => m.produccion_por_gpm)} alCerrar={() => setVerFormatos(false)} />}
      {maquinas.some((m) => m.produccion_por_gpm) && <ProduccionBruta />}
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
  const porGpm = maquina.produccion_por_gpm;
  const [unidad, setUnidad] = useState(porGpm ? 'bandejas' : 'unidades');
  const [obs, setObs] = useState('');
  const [gpm, setGpm] = useState('');
  const bandejas = Number(maquina.formato_actual?.piezas_por_golpe ?? maquina.piezas_por_golpe);
  const iniciar = useMutation({
    mutationFn: () => api.post('/produccion/registros', {
      maquina_id: maquina.id, contador_inicial: contador === '' ? null : Number(contador), unidad, observaciones: obs,
      hora_inicio: hora ? new Date(hora).toISOString() : undefined,
      ...(porGpm ? { gpm: gpm === '' ? null : gpm } : {}),
    }),
    onSuccess: alGuardar,
  });
  const err = erroresDeCampo(iniciar.error);
  return (
    <Modal titulo={`Iniciar registro · ${maquina.nombre}`} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); iniciar.mutate(); }}>
        {iniciar.error && !Object.keys(err).length ? <MensajeError error={iniciar.error} /> : null}
        {porGpm && <CamposGpm gpm={gpm} setGpm={setGpm} bandejas={bandejas} formato={maquina.formato_actual} unidad={maquina.unidad_velocidad} err={err} />}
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
  const porGpm = registro.gpm_actual !== null;
  const [final, setFinal] = useState('');
  const [volumen, setVolumen] = useState('');
  const [obs, setObs] = useState('');
  const calculado = conContador && final !== '' ? Number(final) - Number(registro.contador_inicial) : null;
  const cerrar = useMutation({
    mutationFn: () => api.post<{ volumen_producido: string; segundos_totales: number; segundos_detenido: number; unidad: string; golpes_brutos: string | null; produccion_bruta: string | null; segundos_marcha: number | null }>(`/produccion/registros/${registro.id}/cerrar`, {
      contador_final: conContador && final !== '' ? Number(final) : null, volumen_producido: !conContador && volumen !== '' ? Number(volumen) : null, observaciones: obs,
    }),
    onSuccess: (r) => alGuardar(r.golpes_brutos !== null
      ? `Registro cerrado. Producción bruta: ${cifra(r.golpes_brutos)} golpes = ${cifra(r.produccion_bruta)} bandejas en ${duracion(r.segundos_marcha ?? 0)} de marcha (detenido ${duracion(r.segundos_detenido)}).`
      : `Registro cerrado: ${Number(r.volumen_producido)} ${r.unidad}. Tiempo total ${duracion(r.segundos_totales)}, detenido ${duracion(r.segundos_detenido)}, efectivo ${duracion(r.segundos_totales - r.segundos_detenido)}.`),
  });
  return (
    <Modal titulo={`Cerrar registro · ${maquina.nombre}`} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); cerrar.mutate(); }}>
        <MensajeError error={cerrar.error} />
        {porGpm && (
          <div className="alerta info">
            Producción bruta hasta ahora: <b>{cifra(registro.golpes_en_curso)} golpes = {cifra(registro.piezas_en_curso)} bandejas</b>.
            SIGI la recalcula con la hora exacta del cierre (GPM × minutos en marcha de cada tramo, sin las detenciones).
          </div>
        )}
        {conContador ? (
          <div className="campo"><label htmlFor="c-fin">Contador final *</label>
            <input id="c-fin" type="number" min="0" step="any" inputMode="decimal" required value={final} onChange={(e) => setFinal(e.target.value)} />
            <small>Contador inicial: {Number(registro.contador_inicial)} · Volumen calculado: <b>{calculado !== null ? calculado : '—'}</b> {registro.unidad}</small></div>
        ) : (
          <div className="campo"><label htmlFor="c-vol">Volumen producido{porGpm ? ' (opcional)' : ' *'}</label>
            <input id="c-vol" type="number" min="0" step="any" inputMode="decimal" required={!porGpm} value={volumen} onChange={(e) => setVolumen(e.target.value)} />
            {porGpm && <small style={{ color: 'var(--gris-3)' }}>Vacío = se registra la producción bruta calculada en bandejas.</small>}</div>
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

/** Golpes por minuto. Las bandejas por golpe las define el formato que asignó el jefe de turno (o los moldes de la máquina). */
function CamposGpm({ gpm, setGpm, bandejas, formato, unidad, err }: { gpm: string; setGpm: (v: string) => void; bandejas: number; formato: MaquinaPanel['formato_actual']; unidad: string; err: Record<string, string> }) {
  const total = Number(gpm) * bandejas;
  const uv = unidadVelocidad(unidad);
  return (
    <div className="campo"><label htmlFor="g-gpm">{uv.nombre.charAt(0).toUpperCase() + uv.nombre.slice(1)} ({uv.sigla}) *</label>
      <input id="g-gpm" type="number" min="0.1" max="1000" step="any" inputMode="decimal" required value={gpm} onChange={(e) => setGpm(e.target.value)} autoFocus />
      <small style={{ color: 'var(--gris-3)' }}>
        {formato ? `Formato ${formato.nombre}${formato.color ? ` ${formato.color}` : ''}` : 'Sin formato asignado'}: {cifra(bandejas)} bandejas por {uv.singular}
        {gpm && total > 0 ? ` → ${cifra(total)} bandejas por minuto en marcha.` : '.'} El formato lo asigna el jefe de turno.
      </small>
      {err.gpm && <span className="error">{err.gpm}</span>}
    </div>
  );
}

function CambiarGpm({ maquina, registro, alCerrar, alGuardar }: { maquina: MaquinaPanel; registro: Registro; alCerrar: () => void; alGuardar: (m: string) => void }) {
  const [gpm, setGpm] = useState('');
  const [hora, setHora] = useState('');
  const [obs, setObs] = useState('');
  const bandejas = Number(maquina.formato_actual?.piezas_por_golpe ?? maquina.piezas_por_golpe);
  const sigla = unidadVelocidad(maquina.unidad_velocidad).sigla;
  const enviar = useMutation({
    mutationFn: () => api.post(`/produccion/registros/${registro.id}/gpm`, {
      gpm: gpm === '' ? null : gpm, observaciones: obs, desde: hora ? new Date(hora).toISOString() : undefined,
    }),
    onSuccess: () => alGuardar(`${maquina.nombre}: ${cifra(gpm)} ${sigla} registrado${registro.gpm_actual ? ` (antes ${cifra(registro.gpm_actual)} ${sigla})` : ''}.`),
  });
  const err = erroresDeCampo(enviar.error);
  return (
    <Modal titulo={`${registro.gpm_actual ? 'Cambio de' : 'Informar'} ${sigla} · ${maquina.nombre}`} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); enviar.mutate(); }}>
        {enviar.error && !Object.keys(err).length ? <MensajeError error={enviar.error} /> : null}
        {registro.gpm_actual && <p>Valor actual: <b>{cifra(registro.gpm_actual)} {sigla}</b> desde {hhmm(registro.gpm_desde!)}.</p>}
        <CamposGpm gpm={gpm} setGpm={setGpm} bandejas={bandejas} formato={maquina.formato_actual} unidad={maquina.unidad_velocidad} err={err} />
        <div className="campo"><label htmlFor="g-hora">Hora del cambio</label>
          <input id="g-hora" type="datetime-local" value={hora} onChange={(e) => setHora(e.target.value)} />
          <small style={{ color: 'var(--gris-3)' }}>Vacío = ahora (hora del servidor). Puede indicar una hora anterior si informa tarde, pero no antes del último cambio.</small>
          {err.desde && <span className="error">{err.desde}</span>}</div>
        <div className="campo"><label htmlFor="g-obs">Motivo / observaciones</label><textarea id="g-obs" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Ej.: ajuste de velocidad" /></div>
        <div className="acciones">
          <button className="btn" type="submit" disabled={enviar.isPending || !gpm}>Registrar</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}

/** El jefe de turno asigna qué formato (y color) fabrica la máquina. Si hay un registro con GPM, se abre un tramo nuevo. */
function AsignarFormato({ maquina, alCerrar, alGuardar }: { maquina: MaquinaPanel; alCerrar: () => void; alGuardar: (m: string) => void }) {
  const formatos = useQuery({ queryKey: ['formatos'], queryFn: () => api.get<Formato[]>('/produccion/formatos') });
  const [formatoId, setFormatoId] = useState(maquina.formato_actual?.id ?? '');
  const [color, setColor] = useState(maquina.formato_actual?.color ?? '');
  const [obs, setObs] = useState('');
  const disponibles = (formatos.data ?? []).filter((f) => f.activo && f.maquinas.includes(maquina.id));
  const f = disponibles.find((x) => x.id === formatoId);
  const enviar = useMutation({
    mutationFn: () => api.post(`/produccion/maquinas/${maquina.id}/formato`, { formato_id: formatoId, color: color || null, observaciones: obs }),
    onSuccess: () => alGuardar(`${maquina.nombre} fabrica ahora ${f!.nombre}${color ? ` ${color}` : ''} (${cifra(f!.piezas_por_golpe ?? maquina.piezas_por_golpe)} bandejas por golpe).` +
      (maquina.registro_abierto?.gpm_actual ? ' La producción bruta cuenta el nuevo formato desde este momento.' : '')),
  });
  const err = erroresDeCampo(enviar.error);
  return (
    <Modal titulo={`Formato de fabricación · ${maquina.nombre}`} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); enviar.mutate(); }}>
        {enviar.error && !Object.keys(err).length ? <MensajeError error={enviar.error} /> : null}
        {formatos.isLoading ? <Cargando /> : disponibles.length === 0 ? (
          <div className="vacio">No hay formatos habilitados para esta máquina. Créelos en "Formatos de fabricación".</div>
        ) : (
          <>
            <div className="campo"><label>Formato *</label>
              <div className="botones-tipo">
                {disponibles.map((x) => (
                  <button type="button" key={x.id} className={`btn ${formatoId === x.id ? '' : 'secundario'}`} aria-pressed={formatoId === x.id}
                    onClick={() => { setFormatoId(x.id); if (!x.colores.includes(color)) setColor(''); }}>
                    {x.nombre} <small>({cifra(x.piezas_por_golpe ?? maquina.piezas_por_golpe)}/golpe)</small></button>
                ))}
              </div>
              {err.formato_id && <span className="error">{err.formato_id}</span>}</div>
            {f && f.colores.length > 0 && (
              <div className="campo"><label>Color *</label>
                <div className="botones-tipo">
                  {f.colores.map((c) => (
                    <button type="button" key={c} className={`btn ${color === c ? '' : 'secundario'}`} aria-pressed={color === c} onClick={() => setColor(c)}>{c}</button>
                  ))}
                </div>
                {err.color && <span className="error">{err.color}</span>}</div>
            )}
            <div className="campo"><label htmlFor="af-obs">Observaciones</label><textarea id="af-obs" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Ej.: cambio de pedido" /></div>
            <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>El cambio rige desde la hora del servidor al guardar y queda en el historial de la máquina.</p>
          </>
        )}
        <div className="acciones">
          <button className="btn" type="submit" disabled={enviar.isPending || !f || (f.colores.length > 0 && !color)}>Asignar formato</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}

/** Catálogo de formatos de fabricación: nombre, bandejas por golpe (opcional), colores y máquinas donde se fabrica. */
function CatalogoFormatos({ maquinas, alCerrar }: { maquinas: MaquinaPanel[]; alCerrar: () => void }) {
  const qc = useQueryClient();
  const formatos = useQuery({ queryKey: ['formatos'], queryFn: () => api.get<Formato[]>('/produccion/formatos') });
  const [editando, setEditando] = useState<Formato | 'nuevo' | null>(null);
  const nombreMaq = (id: string) => maquinas.find((m) => m.id === id)?.nombre;
  if (editando) {
    return <FormularioFormato formato={editando === 'nuevo' ? null : editando} maquinas={maquinas} alCerrar={() => setEditando(null)}
      alGuardar={() => { setEditando(null); void qc.invalidateQueries({ queryKey: ['formatos'] }); void qc.invalidateQueries({ queryKey: ['panel'] }); }} />;
  }
  return (
    <Modal titulo="Formatos de fabricación" alCerrar={alCerrar}>
      <p style={{ fontSize: '0.9rem' }}>Bandejas por golpe vacío = se usan los moldes de cada máquina (Hartmann 1: 3, Hartmann 2 y 3: 4).</p>
      <div className="acciones" style={{ marginBottom: 10 }}><button className="btn" onClick={() => setEditando('nuevo')}>Nuevo formato</button></div>
      {formatos.isLoading ? <Cargando /> : formatos.error ? <MensajeError error={formatos.error} /> : (
        <div className="tabla-caja"><table>
          <thead><tr><th>Formato</th><th>Bandejas por golpe</th><th>GPM nominal</th><th>Colores</th><th>Máquinas</th><th></th></tr></thead>
          <tbody>
            {formatos.data!.map((f) => (
              <tr key={f.id} style={f.activo ? undefined : { opacity: 0.55 }}>
                <td><b>{f.nombre}</b>{!f.activo && ' (inactivo)'}</td>
                <td>{f.piezas_por_golpe ? cifra(f.piezas_por_golpe) : 'Moldes de la máquina'}</td>
                <td>{f.gpm_nominal ? cifra(f.gpm_nominal) : 'El de la máquina'}</td>
                <td>{f.colores.join(', ') || '—'}</td>
                <td>{f.maquinas.map(nombreMaq).filter(Boolean).join(', ') || '—'}</td>
                <td><button className="btn secundario chico" onClick={() => setEditando(f)}>Editar</button></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </Modal>
  );
}

function FormularioFormato({ formato, maquinas, alCerrar, alGuardar }: { formato: Formato | null; maquinas: MaquinaPanel[]; alCerrar: () => void; alGuardar: () => void }) {
  const [nombre, setNombre] = useState(formato?.nombre ?? '');
  const [piezas, setPiezas] = useState(formato?.piezas_por_golpe ? String(Number(formato.piezas_por_golpe)) : '');
  const [nominal, setNominal] = useState(formato?.gpm_nominal ? String(Number(formato.gpm_nominal)) : '');
  const [colores, setColores] = useState(formato?.colores.join(', ') ?? '');
  const [sel, setSel] = useState<string[]>(formato?.maquinas ?? []);
  const [activo, setActivo] = useState(formato?.activo ?? true);
  const [desc, setDesc] = useState(formato?.descripcion ?? '');
  const guardar = useMutation({
    mutationFn: () => {
      const cuerpo = { nombre, piezas_por_golpe: piezas, gpm_nominal: nominal, colores: colores.split(',').map((c) => c.trim()).filter(Boolean), maquinas: sel, activo, descripcion: desc };
      return formato ? api.put(`/produccion/formatos/${formato.id}`, { ...cuerpo, codigo: formato.codigo }) : api.post('/produccion/formatos', cuerpo);
    },
    onSuccess: alGuardar,
  });
  const err = erroresDeCampo(guardar.error);
  return (
    <Modal titulo={formato ? `Editar formato · ${formato.nombre}` : 'Nuevo formato de fabricación'} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); guardar.mutate(); }}>
        {guardar.error && !Object.keys(err).length ? <MensajeError error={guardar.error} /> : null}
        <div className="rejilla">
          <div className="campo"><label htmlFor="ff-nom">Nombre *</label>
            <input id="ff-nom" required value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Ej.: MZ calibre 1, Bandeja palta" />
            {err.nombre && <span className="error">{err.nombre}</span>}</div>
          <div className="campo"><label htmlFor="ff-pz">Bandejas por golpe</label>
            <input id="ff-pz" type="number" min="0.01" step="any" inputMode="decimal" value={piezas} onChange={(e) => setPiezas(e.target.value)} placeholder="Moldes de la máquina" />
            <small style={{ color: 'var(--gris-3)' }}>Vacío = rigen los moldes de cada máquina.</small>
            {err.piezas_por_golpe && <span className="error">{err.piezas_por_golpe}</span>}</div>
          <div className="campo"><label htmlFor="ff-nom-gpm">GPM nominal</label>
            <input id="ff-nom-gpm" type="number" min="0.01" step="any" inputMode="decimal" value={nominal} onChange={(e) => setNominal(e.target.value)} placeholder="El de la máquina" />
            <small style={{ color: 'var(--gris-3)' }}>Velocidad estándar de este formato para el rendimiento del OEE. Vacío = la de la máquina.</small>
            {err.gpm_nominal && <span className="error">{err.gpm_nominal}</span>}</div>
        </div>
        <div className="campo"><label htmlFor="ff-col">Colores</label>
          <input id="ff-col" value={colores} onChange={(e) => setColores(e.target.value)} placeholder="Ej.: Gris, Verde, Violeta" />
          <small style={{ color: 'var(--gris-3)' }}>Separados por coma. Vacío = sin color.</small></div>
        <div className="campo"><label>Máquinas donde se fabrica</label>
          {maquinas.map((m) => (
            <label key={m.id} className="check"><input type="checkbox" checked={sel.includes(m.id)}
              onChange={(e) => setSel(e.target.checked ? [...sel, m.id] : sel.filter((x) => x !== m.id))} /> {m.nombre}</label>
          ))}
          {err.maquinas && <span className="error">{err.maquinas}</span>}</div>
        <div className="campo"><label htmlFor="ff-desc">Descripción</label><textarea id="ff-desc" value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
        {formato && <label className="check"><input type="checkbox" checked={activo} onChange={(e) => setActivo(e.target.checked)} /> Activo</label>}
        <div className="acciones">
          <button className="btn" type="submit" disabled={guardar.isPending || !nombre.trim()}>Guardar</button>
          <button className="btn secundario" type="button" onClick={alCerrar}>Volver</button>
        </div>
      </form>
    </Modal>
  );
}

interface TramoBruto { desde: string; hasta: string; gpm: string; piezas_por_golpe: string; formato: string | null; color: string | null; segundos: number; segundos_detenido: number; golpes: string; piezas: string }
interface RegistroBruto {
  id: string; maquina_id: string; maquina: string; fecha_turno: string; turno: string | null; turno_codigo: string | null; hora_inicio: string; hora_fin: string | null;
  nombres: string; apellidos: string; segundos_totales: number; segundos_detenido: number; golpes: string; piezas: string; segundos_marcha: number; tramos: TramoBruto[];
  unidad_velocidad: 'GOLPES' | 'CICLOS';
}

const hoyLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fechaCorta = (f: string) => new Date(`${f}T12:00:00`).toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', month: '2-digit' });

/** Producción bruta por golpes por minuto, por turno y por día (máquinas con GPM). */
export function ProduccionBruta() {
  const [desde, setDesde] = useState(hoyLocal());
  const [hasta, setHasta] = useState(hoyLocal());
  const q = useQuery({
    queryKey: ['produccion-bruta', desde, hasta],
    queryFn: () => api.get<{ registros: RegistroBruto[] }>(`/produccion/bruta?desde=${desde}&hasta=${hasta}`),
    refetchInterval: 60_000,
  });
  const regs = q.data?.registros ?? [];
  // Resumen por día y máquina, y por día y turno.
  const suma = (clave: (r: RegistroBruto) => string) => {
    const m = new Map<string, { golpes: number; piezas: number; marcha: number; detenido: number; r: RegistroBruto }>();
    for (const r of regs) {
      const k = clave(r);
      const a = m.get(k) ?? { golpes: 0, piezas: 0, marcha: 0, detenido: 0, r };
      a.golpes += Number(r.golpes); a.piezas += Number(r.piezas); a.marcha += r.segundos_marcha; a.detenido += r.segundos_detenido;
      m.set(k, a);
    }
    return [...m.values()];
  };
  const porDiaMaquina = suma((r) => `${r.fecha_turno}|${r.maquina}`);
  const porDia = suma((r) => r.fecha_turno);
  const abiertos = regs.some((r) => !r.hora_fin);

  return (
    <section className="tarjeta" style={{ marginTop: 20 }} aria-labelledby="t-bruta">
      <div className="cabecera">
        <h2 id="t-bruta" style={{ margin: 0 }}>Producción bruta (golpes o ciclos por minuto)</h2>
        <div className="acciones">
          <label className="campo-linea">Desde <input type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
          <label className="campo-linea">Hasta <input type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></label>
        </div>
      </div>
      <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>
        Golpes (o ciclos en las TPM) = GPM (o CPM) × minutos en marcha de cada tramo, sin las detenciones registradas. Bandejas = golpes o ciclos × bandejas por golpe o ciclo.
        {abiertos && ' Los registros en curso se calculan hasta este momento.'}
      </p>
      {q.isLoading ? <Cargando /> : q.error ? <MensajeError error={q.error} /> : regs.length === 0 ? (
        <div className="vacio">No hay registros de producción por velocidad (GPM o CPM) en estas fechas.</div>
      ) : (
        <>
          <h3>Por día</h3>
          <div className="tabla-caja"><table>
            <thead><tr><th>Día</th><th>Máquina</th><th>En marcha</th><th>Detenido</th><th style={{ textAlign: 'right' }}>Golpes / ciclos</th><th style={{ textAlign: 'right' }}>Bandejas</th></tr></thead>
            <tbody>
              {porDiaMaquina.map((a) => (
                <tr key={`${a.r.fecha_turno}|${a.r.maquina}`}><td>{fechaCorta(a.r.fecha_turno)}</td><td>{a.r.maquina}</td>
                  <td className="mono">{duracion(a.marcha)}</td><td className="mono">{duracion(a.detenido)}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{cifra(a.golpes)}</td><td className="mono" style={{ textAlign: 'right' }}><b>{cifra(a.piezas)}</b></td></tr>
              ))}
              {porDia.map((a) => (
                <tr key={`t-${a.r.fecha_turno}`} className="fila-total"><td><b>Total {fechaCorta(a.r.fecha_turno)}</b></td><td>Todas</td>
                  <td className="mono">{duracion(a.marcha)}</td><td className="mono">{duracion(a.detenido)}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>—</td><td className="mono" style={{ textAlign: 'right' }}><b>{cifra(a.piezas)}</b></td></tr>
              ))}
            </tbody>
          </table></div>

          <h3>Por turno</h3>
          <div className="tabla-caja"><table>
            <thead><tr><th>Día</th><th>Turno</th><th>Máquina</th><th>Operador</th><th>Horario</th><th>Tramos de velocidad</th><th>En marcha</th><th style={{ textAlign: 'right' }}>Golpes / ciclos</th><th style={{ textAlign: 'right' }}>Bandejas</th></tr></thead>
            <tbody>
              {regs.map((r) => (
                <tr key={r.id}>
                  <td>{fechaCorta(r.fecha_turno)}</td><td>{r.turno ?? '—'}</td><td>{r.maquina}</td><td>{r.nombres} {r.apellidos}</td>
                  <td className="mono">{hhmm(r.hora_inicio)}–{r.hora_fin ? hhmm(r.hora_fin) : <span className="estado verde">en curso</span>}</td>
                  <td style={{ fontSize: '0.85rem' }}>
                    {r.tramos.length === 0 ? <span className="estado rojo">Sin GPM informado</span> : r.tramos.map((t) => (
                      <div key={t.desde}>{hhmm(t.desde)}–{hhmm(t.hasta)}: <b>{cifra(t.gpm)} {unidadVelocidad(r.unidad_velocidad).sigla}</b>{t.formato ? ` · ${t.formato}${t.color ? ` ${t.color}` : ''}` : ''} × {cifra(t.piezas_por_golpe)}
                        {t.segundos_detenido > 0 && <> · detenido {duracion(t.segundos_detenido)}</>} → {cifra(t.golpes)} {unidadVelocidad(r.unidad_velocidad).plural}</div>
                    ))}
                  </td>
                  <td className="mono">{duracion(r.segundos_marcha)}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{cifra(r.golpes)}</td><td className="mono" style={{ textAlign: 'right' }}><b>{cifra(r.piezas)}</b></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}
    </section>
  );
}
