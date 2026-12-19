import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ErrorApi, fechaHora } from '../lib/api';
import { MensajeError, erroresDeCampo } from '../components/ui';
import { SeguridadTrabajo, type FilaTrabajoContratista, type PermisoTC } from './TrabajosContratistas';
import { rutConPuntos } from '../lib/rut';

interface TrabajoPortal extends FilaTrabajoContratista {
  area: string | null; nave: string | null; permisos: PermisoTC[]; observaciones_prevencion: string | null;
  personal: { id: string; rut: string; nombres: string; apellidos: string; cargo: string | null; induccion_vigente_hasta: string | null; induccion_ok: boolean }[];
  asignados: string[]; puede_enviar: boolean;
  seguridad: Parameters<typeof SeguridadTrabajo>[0]['s'];
  loto: LotoTrabajo | null; bloqueo_solicitado_en: string | null; iniciado_en: string | null; finalizado_en: string | null; trabajo_realizado: string | null;
  evidencias: { archivo_id: string; descripcion: string; agregado_en: string; nombre_original: string; tipo_mime: string }[];
}
export interface LotoTrabajo {
  id: string; codigo: string; terminado_en: string | null; firmado_en: string | null; retiro_declarado_en: string | null; rechazado_en: string | null; motivo_rechazo: string | null;
  iniciado_por: string; firmado_por: string | null;
  candados: { id: string; tipo: 'PERSONAL' | 'SUPERVISOR'; candado: string; colocado_en: string; retirado_en: string | null; trabajador_contratista_id: string | null; dueno: string }[];
}

function Marco({ children, salir }: { children: ReactNode; salir?: () => void }) {
  return (
    <div className="externo">
      <div className="externo-cabecera">
        <div><b>SIGI</b> · Portal de contratistas</div>
        {salir ? <button className="btn secundario" onClick={salir}>Salir</button> : <Link to="/" style={{ color: '#fff' }}>Inicio</Link>}
      </div>
      <div className="externo-cuerpo">{children}</div>
    </div>
  );
}

/** Ingreso al portal: RUT del responsable + código del trabajo (el QR trae el código). */
export function IngresoExterno() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [registro, setRegistro] = useState(false);
  const [d, setD] = useState({ rut: '', codigo: params.get('codigo') ?? '' });
  const m = useMutation({ mutationFn: () => api.post('/portal/ingreso', d), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['portal'] }); nav('/externo/trabajo'); } });
  const e = erroresDeCampo(m.error);
  if (registro) return <Marco><RegistroEmpresa alVolver={() => setRegistro(false)} /></Marco>;
  return (
    <Marco>
      <div className="tarjeta externo-ingreso">
        <h1>Ingreso de contratistas</h1>
        <p style={{ color: 'var(--gris-3)' }}>Ingrese con el RUT del responsable del trabajo y el código que le entregó el supervisor de planta (o escanee el QR).</p>
        <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
          <MensajeError error={m.error} />
          <div className="campo"><label htmlFor="ex-rut">RUT del responsable</label><input id="ex-rut" required autoComplete="off" placeholder="12.345.678-5" value={d.rut} onChange={(x) => setD({ ...d, rut: x.target.value })} />{e.rut && <span className="error">{e.rut}</span>}</div>
          <div className="campo"><label htmlFor="ex-cod">Código del trabajo</label><input id="ex-cod" required autoComplete="off" className="mono" placeholder="XXXX-XXXX" value={d.codigo} onChange={(x) => setD({ ...d, codigo: x.target.value.toUpperCase() })} />{e.codigo && <span className="error">{e.codigo}</span>}</div>
          <button type="submit" className="btn grande" style={{ width: '100%' }} disabled={m.isPending}>{m.isPending ? 'Ingresando…' : 'Ingresar'}</button>
        </form>
        <p style={{ fontSize: '0.9rem', marginBottom: 0 }}>¿Su empresa aún no está registrada en la planta? <button className="enlace" onClick={() => setRegistro(true)}>Solicitar registro de empresa</button></p>
      </div>
    </Marco>
  );
}

function RegistroEmpresa({ alVolver }: { alVolver: () => void }) {
  const [d, setD] = useState({ rut: '', razon_social: '', giro: '', contacto_telefono: '', contacto_correo: '', r_rut: '', r_nombres: '', r_apellidos: '', r_cargo: '', motivo: '' });
  const m = useMutation({
    mutationFn: () => api.post<{ empresa: string }>('/portal/registro', {
      empresa: { rut: d.rut, razon_social: d.razon_social, giro: d.giro || null, contacto_nombre: `${d.r_nombres} ${d.r_apellidos}`.trim(), contacto_telefono: d.contacto_telefono || null, contacto_correo: d.contacto_correo || null },
      responsable: { rut: d.r_rut, nombres: d.r_nombres, apellidos: d.r_apellidos, cargo: d.r_cargo || null, telefono: d.contacto_telefono || null }, motivo: d.motivo,
    }),
  });
  const e = erroresDeCampo(m.error);
  const campo = (k: keyof typeof d, etiqueta: string, req = false, tipo = 'text') => (
    <div className="campo"><label htmlFor={`rg-${k}`}>{etiqueta}{req ? ' *' : ''}</label><input id={`rg-${k}`} type={tipo} required={req} value={d[k]} onChange={(x) => setD({ ...d, [k]: x.target.value })} />
      {(e[k] || e[`empresa.${k}`] || e[`responsable.${k.slice(2)}`]) && <span className="error">{e[k] ?? e[`empresa.${k}`] ?? e[`responsable.${k.slice(2)}`]}</span>}</div>
  );
  if (m.isSuccess) {
    return (
      <div className="tarjeta externo-ingreso">
        <h1>Solicitud enviada</h1>
        <p>La planta revisará los datos de {m.data.empresa}. Prevención le pedirá la documentación (seguros, inducción de seguridad) antes de habilitar a su personal. Cuando tenga un trabajo programado, el supervisor le entregará el código de ingreso.</p>
        <button className="btn" onClick={alVolver}>Volver al ingreso</button>
      </div>
    );
  }
  return (
    <div className="tarjeta">
      <h1>Solicitar registro de empresa</h1>
      <p style={{ color: 'var(--gris-3)' }}>La planta revisa y aprueba cada empresa antes de que pueda ingresar. Ningún trabajo se inicia sin la autorización de prevención.</p>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <h3>Empresa</h3>
        <div className="rejilla-2">{campo('rut', 'RUT de la empresa', true)}{campo('razon_social', 'Razón social', true)}</div>
        <div className="rejilla-2">{campo('giro', 'Giro o especialidad')}{campo('contacto_correo', 'Correo', false, 'email')}</div>
        <h3>Responsable</h3>
        <div className="rejilla-2">{campo('r_rut', 'RUT', true)}{campo('r_cargo', 'Cargo')}</div>
        <div className="rejilla-2">{campo('r_nombres', 'Nombres', true)}{campo('r_apellidos', 'Apellidos', true)}</div>
        {campo('contacto_telefono', 'Teléfono')}
        <div className="campo"><label htmlFor="rg-motivo">¿Qué trabajos realizará en la planta? *</label><textarea id="rg-motivo" required minLength={3} value={d.motivo} onChange={(x) => setD({ ...d, motivo: x.target.value })} /></div>
        <div className="acciones"><button type="button" className="btn secundario" onClick={alVolver}>Volver</button><button type="submit" className="btn" disabled={m.isPending}>Enviar solicitud</button></div>
      </form>
    </div>
  );
}

/** Trabajo del contratista: datos precargados, seguridad obligatoria, personal y envío a prevención (11.1 y 11.3). */
export function TrabajoExterno() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['portal', 'trabajo'], queryFn: () => api.get<TrabajoPortal>('/portal/trabajo'), retry: false, refetchInterval: 30_000 });
  const salir = async () => { await api.post('/portal/salir').catch(() => undefined); qc.removeQueries({ queryKey: ['portal'] }); nav('/externo'); };
  if (q.error instanceof ErrorApi && q.error.status === 401) {
    return <Marco><div className="tarjeta externo-ingreso"><MensajeError error={q.error} /><Link className="btn" to="/externo">Ingresar</Link></div></Marco>;
  }
  if (!q.data) return <Marco><MensajeError error={q.error} />{q.isLoading && <p>Cargando…</p>}</Marco>;
  return <Marco salir={() => void salir()}><Trabajo t={q.data} /></Marco>;
}

function Trabajo({ t }: { t: TrabajoPortal }) {
  const qc = useQueryClient();
  const [leido, setLeido] = useState(false);
  const [equipo, setEquipo] = useState<string[]>(t.asignados.length ? t.asignados : [t.responsable_id]);
  const [cumple, setCumple] = useState<Record<string, 'SI' | 'NA'>>({});
  const [obs, setObs] = useState(t.observaciones_contratista ?? '');
  const m = useMutation({
    mutationFn: () => api.post<{ permiso: string }>('/portal/trabajo/enviar', { trabajadores_ids: equipo, instruccion_declarada: leido,
      requisitos: [...new Set(t.permisos.flatMap((x) => x.requisitos))].map((r) => ({ requisito: r, respuesta: cumple[r] ?? null })), observaciones: obs || null }),
    onSuccess: () => { setLeido(false); void qc.invalidateQueries({ queryKey: ['portal'] }); },
  });
  const e = erroresDeCampo(m.error);
  const enviado = !!t.enviado_en;
  const autorizado = t.permisos.length > 0 && t.permisos.every((x) => x.permiso_estado === 'AUTORIZADO');
  const enCorreccion = t.permisos.filter((x) => x.permiso_estado === 'CORRECCION');
  const rechazados = t.permisos.filter((x) => x.permiso_estado === 'RECHAZADO');
  const enRevision = t.permisos.filter((x) => x.permiso_estado === 'SOLICITADO');
  const vence = t.permisos.map((x) => x.autorizado_hasta).filter((x): x is string => !!x).sort()[0] ?? null;
  const lotoAbierto = t.loto && !t.loto.retiro_declarado_en ? t.loto : null;
  const candadosPuestos = new Set((lotoAbierto?.candados ?? []).filter((c) => c.trabajador_contratista_id && !c.retirado_en).map((c) => c.trabajador_contratista_id));
  const bloqueoListo = !!t.loto?.firmado_en || (!!lotoAbierto?.terminado_en && personalDelTrabajo(t).every((w) => candadosPuestos.has(w.id)));
  const pasos = [
    { t: '1. Trabajo', hecho: true },
    { t: '2. Seguridad', hecho: enviado && !t.puede_enviar },
    { t: '3. Personal', hecho: enviado && !t.puede_enviar },
    // Con LOTO, primero los candados de bloqueo de los técnicos de turno y los personales; después prevención autoriza (Luis, 2026-12-19).
    ...(t.requiere_loto ? [{ t: '4. Bloqueo LOTO y candados', hecho: bloqueoListo }] : []),
    { t: `${t.requiere_loto ? 5 : 4}. Autorización de prevención`, hecho: autorizado && (!t.requiere_loto || !!t.loto?.firmado_en) },
    { t: `${t.requiere_loto ? 6 : 5}. Trabajo y FINALIZAR`, hecho: ['FINALIZADO', 'CERRADO'].includes(t.estado) },
  ];
  const actual = pasos.findIndex((p) => !p.hecho);
  return (
    <div>
      <h1 style={{ marginBottom: 4 }}>{t.titulo}</h1>
      <p style={{ marginTop: 0 }}>{t.empresa} · trabajo <span className="mono">{t.codigo}</span> · responsable {t.responsable}</p>
      <ul className="pasos-seguridad">{pasos.map((p, i) => <li key={p.t} className={p.hecho ? 'hecho' : i === actual ? 'actual' : ''}>{p.hecho ? '✓ ' : ''}{p.t}</li>)}</ul>

      {t.estado === 'ANULADO' && <div className="alerta error">La planta anuló este trabajo: {t.motivo_anulacion}</div>}
      {enviado && enRevision.length > 0 && t.requiere_loto && !lotoAbierto?.terminado_en && <div className="alerta aviso"><b>Siguiente paso: bloqueo LOTO.</b> Pida el bloqueo cuando su personal esté en el lugar. Los técnicos de turno instalan los candados de bloqueo, su personal registra sus candados personales y después prevención revisa en terreno y autoriza. No intervenga el equipo antes.</div>}
      {enviado && enRevision.length > 0 && (!t.requiere_loto || !!lotoAbierto?.terminado_en) && <div className="alerta aviso"><b>En revisión de prevención</b> ({enRevision.map((x) => `${x.tipo.toLowerCase()} ${x.permiso_codigo}`).join(', ')}). No inicie ninguna tarea hasta que prevención autorice todos los permisos.</div>}
      {enCorreccion.map((x) => <div key={x.tipo_permiso_id} className="alerta error"><b>Prevención pide corregir el permiso de {x.tipo.toLowerCase()}:</b> {x.correccion_motivo}. Revise y vuelva a enviar.</div>)}
      {rechazados.map((x) => <div key={x.tipo_permiso_id} className="alerta error"><b>Prevención rechazó el permiso de {x.tipo.toLowerCase()}:</b> {x.motivo_rechazo}. Comuníquese con su supervisor de planta.</div>)}
      {autorizado && <div className="alerta ok"><b>Autorizado por prevención</b> hasta {fechaHora(vence)}.{t.requiere_loto && !t.loto?.firmado_en ? ' Falta la firma del bloqueo LOTO por prevención antes de intervenir.' : ''}{t.observaciones_prevencion ? ` Indicaciones: ${t.observaciones_prevencion}` : ''}</div>}

      <div className="tarjeta">
        <h2>1. Trabajo (programado por la planta)</h2>
        <dl className="ficha">
          <dt>Máquina</dt><dd>{t.maquina}{t.nave ? ` · ${t.nave}` : ''}{t.area ? ` · ${t.area}` : ''}</dd>
          {t.ubicacion && <><dt>Lugar</dt><dd>{t.ubicacion}</dd></>}
          <dt>Horario</dt><dd>{fechaHora(t.inicio_previsto)} a {fechaHora(t.fin_previsto)}</dd>
          <dt>Permisos</dt><dd>{t.permisos.map((x) => x.tipo).join(' + ')}{t.requiere_loto ? ' · con bloqueo LOTO obligatorio' : ''}</dd>
          <dt>Programó</dt><dd>{t.programado_por}</dd>
        </dl>
        {t.descripcion && <p style={{ whiteSpace: 'pre-wrap' }}>{t.descripcion}</p>}
      </div>

      <h2 style={{ marginTop: 20 }}>2. Seguridad: lea con su personal antes de entrar</h2>
      <SeguridadTrabajo s={t.seguridad} rutaArchivo={(a) => `/api/portal/archivos/${a}`} />

      {t.puede_enviar && (
        <form className="tarjeta bloque-seguridad" style={{ marginTop: 16 }} onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
          <h2 style={{ marginTop: 0 }}>3. Personal y envío a prevención</h2>
          <MensajeError error={m.error} />
          <fieldset className="campo"><legend>¿Quiénes trabajan? (solo personal con inducción de seguridad vigente)</legend>
            {t.personal.map((w) => (
              <label key={w.id} className="casilla">
                <input type="checkbox" disabled={!w.induccion_ok || t.asignados.includes(w.id)} checked={equipo.includes(w.id)}
                  onChange={(x) => setEquipo(x.target.checked ? [...equipo, w.id] : equipo.filter((i) => i !== w.id))} />
                <span>{w.nombres} {w.apellidos} · <span className="mono">{rutConPuntos(w.rut)}</span>{w.cargo ? ` · ${w.cargo}` : ''}
                  {!w.induccion_ok && <span className="estado rojo" style={{ marginLeft: 6 }}>{w.induccion_vigente_hasta ? 'Inducción vencida' : 'Sin inducción'}</span>}</span>
              </label>
            ))}
            {e.trabajadores_ids && <span className="error">{e.trabajadores_ids}</span>}
          </fieldset>
          {t.permisos.filter((x) => x.requisitos.length > 0 && (!x.permiso_trabajo_id || x.permiso_estado === 'CORRECCION')).map((p) => (
            <fieldset key={p.tipo_permiso_id} className="campo"><legend>Requisitos del permiso de {p.tipo.toLowerCase()} (responda SÍ o N/A)</legend>
              <table className="medidas"><tbody>{p.requisitos.map((r, i) => (
                <tr key={r}><td>{i + 1}. {r}</td>
                  <td><label className="casilla"><input type="radio" name={`${p.tipo_permiso_id}-${i}`} checked={cumple[r] === 'SI'} onChange={() => setCumple({ ...cumple, [r]: 'SI' })} /> SÍ</label></td>
                  <td><label className="casilla"><input type="radio" name={`${p.tipo_permiso_id}-${i}`} checked={cumple[r] === 'NA'} onChange={() => setCumple({ ...cumple, [r]: 'NA' })} /> N/A</label></td></tr>
              ))}</tbody></table>
            </fieldset>
          ))}
          <div className="campo"><label htmlFor="ex-obs">Observaciones para prevención</label><textarea id="ex-obs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
          <label className="casilla" style={{ fontWeight: 600 }}>
            <input type="checkbox" checked={leido} onChange={(x) => setLeido(x.target.checked)} />
            <span>Declaro que leí la matriz de riesgo y el procedimiento con todo mi personal, que conocen los controles y el EPP obligatorio, y que no iniciaremos sin la autorización de prevención.</span>
          </label>
          {e.instruccion_declarada && <span className="error">{e.instruccion_declarada}</span>}
          <div className="acciones"><button type="submit" className="btn grande" disabled={m.isPending || !leido || equipo.length === 0}>{m.isPending ? 'Enviando…' : enCorreccion.length ? 'Reenviar corregido a prevención' : 'Enviar a prevención'}</button></div>
        </form>
      )}
      {!t.puede_enviar && t.asignados.length > 0 && (
        <div className="tarjeta" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0 }}>3. Personal enviado</h2>
          <ul>{t.personal.filter((w) => t.asignados.includes(w.id)).map((w) => <li key={w.id}>{w.nombres} {w.apellidos} · <span className="mono">{rutConPuntos(w.rut)}</span></li>)}</ul>
        </div>
      )}
      {t.requiere_loto && t.enviado_en && !['ANULADO', 'CERRADO'].includes(t.estado) && <BloqueoPortal t={t} />}
      {!t.requiere_loto && t.estado === 'ENVIADO' && autorizado && t.orden_estado === 'PROGRAMADA' && <IniciarPortal />}
      {t.estado === 'EN_EJECUCION' && <FinalizarPortal t={t} />}
      {t.estado === 'FINALIZADO' && <div className="alerta ok" style={{ marginTop: 16 }}><b>Trabajo finalizado</b> el {fechaHora(t.finalizado_en)}. La planta inspeccionará el área y el equipo y registrará la recepción.</div>}
    </div>
  );
}

const personalDelTrabajo = (t: TrabajoPortal) => t.personal.filter((w) => t.asignados.includes(w.id));

/** 11.2 · Bloqueo LOTO: pedirlo, esperar a los técnicos de turno y registrar el candado de cada trabajador con su RUT. */
function BloqueoPortal({ t }: { t: TrabajoPortal }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ rut: '', candado: '' });
  const refrescar = () => void qc.invalidateQueries({ queryKey: ['portal'] });
  const pedir = useMutation({ mutationFn: () => api.post('/portal/trabajo/solicitar-bloqueo'), onSuccess: refrescar });
  const poner = useMutation({ mutationFn: () => api.post('/portal/candados', d), onSuccess: () => { setD({ rut: '', candado: '' }); refrescar(); } });
  const e = erroresDeCampo(poner.error);
  const l = t.loto && !t.loto.retiro_declarado_en ? t.loto : null;
  const mios = new Map((l?.candados ?? []).filter((c) => c.trabajador_contratista_id && !c.retirado_en).map((c) => [c.trabajador_contratista_id!, c]));
  return (
    <div className="tarjeta bloque-seguridad" style={{ marginTop: 16 }}>
      <h2 style={{ marginTop: 0 }}>4. Bloqueo LOTO y candados</h2>
      <MensajeError error={pedir.error} />
      {!l && t.orden_estado === 'PROGRAMADA' && (t.bloqueo_solicitado_en
        ? <p>Bloqueo pedido a la planta: {fechaHora(t.bloqueo_solicitado_en)}. Espere en el lugar a los técnicos de turno: <b>nadie interviene el equipo antes de la firma de prevención</b>.</p>
        : <><p>Cuando su personal esté en el lugar, pida el bloqueo. Lo realizan los técnicos eléctrico y mecánico de turno de la planta.</p>
          <button className="btn peligro grande" disabled={pedir.isPending} onClick={() => pedir.mutate()}>Solicitar bloqueo LOTO</button></>)}
      {l && !l.terminado_en && <p><b>Los técnicos de turno están bloqueando el equipo</b> ({l.codigo}, inició {l.iniciado_por}). Ponga su candado cuando terminen y dejen las llaves en la caja.{l.rechazado_en ? ` Prevención pidió corregir: ${l.motivo_rechazo}.` : ''}</p>}
      {l?.terminado_en && (
        <>
          <p>Bloqueo <b>{l.codigo}</b> terminado: las llaves están en la caja de bloqueo. {l.firmado_en ? <>Prevención firmó el bloqueo ({l.firmado_por}, {fechaHora(l.firmado_en)}).</> : 'Cada trabajador pone su candado personal en las argollas de la caja y lo registra aquí con su RUT. Luego prevención revisa los bloqueos en terreno, autoriza y firma.'}</p>
          <table className="tabla-simple"><tbody>
            {personalDelTrabajo(t).map((w) => (
              <tr key={w.id}><td>{w.nombres} {w.apellidos}</td><td>{mios.has(w.id) ? <span className="estado verde">Candado {mios.get(w.id)!.candado}</span> : <span className="estado rojo">Sin candado</span>}</td></tr>
            ))}
          </tbody></table>
          {!l.firmado_en && personalDelTrabajo(t).some((w) => !mios.has(w.id)) && (
            <form onSubmit={(x) => { x.preventDefault(); poner.mutate(); }} style={{ marginTop: 12 }}>
              <MensajeError error={poner.error} />
              <div className="rejilla-2">
                <div className="campo"><label htmlFor="cp-rut">Su RUT</label><input id="cp-rut" required autoComplete="off" value={d.rut} onChange={(x) => setD({ ...d, rut: x.target.value })} />{e.rut && <span className="error">{e.rut}</span>}</div>
                <div className="campo"><label htmlFor="cp-cand">N.º o marca de su candado</label><input id="cp-cand" required value={d.candado} onChange={(x) => setD({ ...d, candado: x.target.value })} /></div>
              </div>
              <button type="submit" className="btn" disabled={poner.isPending}>Registrar mi candado</button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

function IniciarPortal() {
  const qc = useQueryClient();
  const m = useMutation({ mutationFn: () => api.post('/portal/trabajo/iniciar'), onSuccess: () => void qc.invalidateQueries({ queryKey: ['portal'] }) });
  return (
    <div className="tarjeta" style={{ marginTop: 16 }}>
      <h2 style={{ marginTop: 0 }}>Iniciar el trabajo</h2>
      <MensajeError error={m.error} />
      <p>Prevención autorizó el permiso. Revise que su personal use el EPP indicado y que el área esté delimitada antes de comenzar.</p>
      <button className="btn exito grande" disabled={m.isPending} onClick={() => m.mutate()}>Iniciar trabajo</button>
    </div>
  );
}

/** 11.4 · Retiro de candados (cada uno con su RUT), evidencias y FINALIZAR TRABAJO. */
function FinalizarPortal({ t }: { t: TrabajoPortal }) {
  const qc = useQueryClient();
  const refrescar = () => void qc.invalidateQueries({ queryKey: ['portal'] });
  const [ret, setRet] = useState({ rut: '', confirma_retiro: false });
  const [ev, setEv] = useState<{ f: File | null; descripcion: string }>({ f: null, descripcion: '' });
  const [fin, setFin] = useState({ trabajo_realizado: '', observaciones: '', area_ordenada: false });
  const retirar = useMutation({ mutationFn: () => api.post('/portal/candados/retirar', ret), onSuccess: () => { setRet({ rut: '', confirma_retiro: false }); refrescar(); } });
  const subir = useMutation({
    mutationFn: async () => {
      const fd = new FormData(); fd.append('descripcion', ev.descripcion || 'Evidencia del trabajo'); fd.append('archivo', ev.f!);
      const r = await fetch('/api/portal/evidencias', { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'X-SIGI': '1' } });
      const j = await r.json();
      if (!r.ok) throw new ErrorApi(r.status, j.error?.codigo ?? 'ERROR', j.error?.mensaje ?? 'No se pudo subir el archivo');
      return j;
    },
    onSuccess: () => { setEv({ f: null, descripcion: '' }); refrescar(); },
  });
  const finalizar = useMutation({ mutationFn: () => api.post('/portal/trabajo/finalizar', { ...fin, observaciones: fin.observaciones || null }), onSuccess: refrescar });
  const e = erroresDeCampo(finalizar.error);
  const activos = (t.loto?.candados ?? []).filter((c) => c.trabajador_contratista_id && !c.retirado_en);
  return (
    <div style={{ marginTop: 16 }}>
      <div className="alerta ok"><b>Trabajo en ejecución</b> desde {fechaHora(t.iniciado_en)}.</div>
      {activos.length > 0 && (
        <form className="tarjeta bloque-seguridad" onSubmit={(x) => { x.preventDefault(); retirar.mutate(); }}>
          <h2 style={{ marginTop: 0 }}>Retiro de candados personales</h2>
          <p>Al terminar, <b>cada trabajador retira su propio candado</b> de la caja y lo declara con su RUT. Nadie retira el candado de otra persona. Con candados: {activos.map((c) => `${c.dueno} (${c.candado})`).join(', ')}.</p>
          <MensajeError error={retirar.error} />
          <div className="campo"><label htmlFor="rc-rut">Su RUT</label><input id="rc-rut" required autoComplete="off" value={ret.rut} onChange={(x) => setRet({ ...ret, rut: x.target.value })} /></div>
          <label className="casilla"><input type="checkbox" checked={ret.confirma_retiro} onChange={(x) => setRet({ ...ret, confirma_retiro: x.target.checked })} /> <span>Retiré mi candado personal de la caja de bloqueo</span></label>
          <button type="submit" className="btn" disabled={retirar.isPending || !ret.confirma_retiro}>Declarar retiro de mi candado</button>
        </form>
      )}
      <div className="tarjeta" style={{ marginTop: 16 }}>
        <h2 style={{ marginTop: 0 }}>Evidencias</h2>
        <MensajeError error={subir.error} />
        {t.evidencias.length > 0 && <ul>{t.evidencias.map((x) => <li key={x.archivo_id}><a href={`/api/portal/archivos/${x.archivo_id}`} target="_blank" rel="noreferrer">{x.descripcion}</a> · {fechaHora(x.agregado_en)}</li>)}</ul>}
        <div className="rejilla-2">
          <div className="campo"><label htmlFor="ev-arch">Foto o PDF</label><input id="ev-arch" type="file" accept="image/*,application/pdf" capture="environment" onChange={(x) => setEv({ ...ev, f: x.target.files?.[0] ?? null })} /></div>
          <div className="campo"><label htmlFor="ev-desc">Qué muestra</label><input id="ev-desc" value={ev.descripcion} onChange={(x) => setEv({ ...ev, descripcion: x.target.value })} /></div>
        </div>
        <button className="btn secundario" disabled={!ev.f || subir.isPending} onClick={() => subir.mutate()}>{subir.isPending ? 'Subiendo…' : 'Subir evidencia'}</button>
      </div>
      <form className="tarjeta" style={{ marginTop: 16 }} onSubmit={(x) => { x.preventDefault(); finalizar.mutate(); }}>
        <h2 style={{ marginTop: 0 }}>FINALIZAR TRABAJO</h2>
        <MensajeError error={finalizar.error} />
        <div className="campo"><label htmlFor="fn-trab">Trabajo realizado *</label><textarea id="fn-trab" required minLength={3} value={fin.trabajo_realizado} onChange={(x) => setFin({ ...fin, trabajo_realizado: x.target.value })} />{e.trabajo_realizado && <span className="error">{e.trabajo_realizado}</span>}</div>
        <div className="campo"><label htmlFor="fn-obs">Observaciones</label><textarea id="fn-obs" value={fin.observaciones} onChange={(x) => setFin({ ...fin, observaciones: x.target.value })} /></div>
        <label className="casilla" style={{ fontWeight: 600 }}><input type="checkbox" checked={fin.area_ordenada} onChange={(x) => setFin({ ...fin, area_ordenada: x.target.checked })} /> <span>Retiramos herramientas, materiales y residuos; el área queda ordenada para la inspección de la planta.</span></label>
        <button type="submit" className="btn exito grande" disabled={finalizar.isPending || !fin.area_ordenada || activos.length > 0}>FINALIZAR TRABAJO</button>
        {activos.length > 0 && <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Primero cada trabajador retira su candado personal.</p>}
      </form>
    </div>
  );
}
