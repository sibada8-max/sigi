import { Link } from 'react-router-dom';
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_ENERGIA } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { CampoCredencial, type Credencial } from './Credencial';
import { MensajeError, Modal, erroresDeCampo } from './ui';
import { subirDocumento } from '../pages/Preventivo';

interface Punto { id: string; codigo: string; especialidad_requerida: 'ELEC' | 'MEC'; descripcion: string; ubicacion: string; tipo_energia: keyof typeof NOMBRES_ENERGIA; dispositivo: string; instrucciones: string;
  metodo_verificacion: string; candado: string | null; verificacion: string | null; bloqueo_foto_id: string | null; registrado_en: string | null; registrado_por: string | null; exigido_procedimiento?: boolean }
interface Candado { id: string; usuario_id: string; trabajador: string; especialidad: string | null; candado: string; tipo: 'PERSONAL' | 'SUPERVISOR'; colocado_en: string; retirado_en: string | null; retiro_modo: 'PROPIO' | 'EXCEPCIONAL' | null }
interface Retiro { id: string; codigo: string; candado_id: string; estado: 'SOLICITADO' | 'APROBADO' | 'RECHAZADO' | 'EJECUTADO'; motivo: string; intento_ubicacion: string;
  solicitado_por: string; solicitado_en: string; prevencion: string | null; aprobado_prevencion_en: string | null; supervision: string | null; aprobado_supervision_en: string | null;
  rechazado_por: string | null; motivo_rechazo: string | null; ejecutado_por: string | null; ejecutado_en: string | null; observaciones_ejecucion: string | null; aprobe: boolean }
interface Detalle {
  permiso: { id: string; terminado_en: string | null; firmado_en: string | null; retiro_declarado_en: string | null; grupal: boolean; solicitud_id: string | null; caja_departamental: string | null };
  caja: { lista: boolean; faltan: string[]; avisada_en: string | null };
  ordenes: { id: string; codigo: string; titulo: string; estado: string }[];
  ficha: { obligatoria: boolean } | null; puntos: Punto[]; candados: Candado[]; retiros: Retiro[];
  yo: { trabajador: boolean; candado_activo: string | null; puede_bloquear_puntos: boolean; puede_poner_candado: boolean; puede_poner_supervisor: boolean;
    aprueba_prevencion: boolean; aprueba_supervision: boolean; especialidad: string | null; exige_supervisor: boolean };
}
type Dialogo = { t: 'punto'; p: Punto } | { t: 'poner' } | { t: 'supervisor' } | { t: 'retirar' } | { t: 'solicitar'; c: Candado } | { t: 'aprobar' | 'ejecutar' | 'rechazar'; r: Retiro } | null;

const ESPECIALIDAD_PUNTO = { ELEC: 'eléctrico de turno', MEC: 'mecánico de turno' };

const NOMBRE_ESTADO_RETIRO = { SOLICITADO: 'Esperando aprobaciones', APROBADO: 'Aprobado: falta registrar el retiro', RECHAZADO: 'Rechazado', EJECUTADO: 'Candado retirado' };

/**
 * Puntos de aislamiento, candados personales y retiros excepcionales de un permiso LOTO (etapa 5).
 * Cada trabajador pone y retira solo su propio candado; un candado ajeno se retira solo con dos aprobaciones y registro del retiro hecho.
 */
export function PanelCandados({ permisoId, alCambiar }: { permisoId: string; alCambiar?: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['loto-candados', permisoId], queryFn: () => api.get<Detalle>(`/loto/${permisoId}/candados`), refetchInterval: 15_000 });
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const listo = () => { setDialogo(null); void qc.invalidateQueries({ queryKey: ['loto-candados', permisoId] }); alCambiar?.(); };
  if (!q.data) return <MensajeError error={q.error} />;
  const { permiso: p, ficha, puntos, candados, retiros, yo } = q.data;
  const gestionaRetiro = yo.aprueba_prevencion || yo.aprueba_supervision;
  const abierto = (c: Candado) => retiros.find((r) => r.candado_id === c.id && (r.estado === 'SOLICITADO' || r.estado === 'APROBADO'));
  const faltan = puntos.filter((x) => !x.candado).length;
  const activos = candados.filter((c) => !c.retirado_en);
  const supervisorPuesto = activos.some((c) => c.tipo === 'SUPERVISOR');
  const personales = activos.filter((c) => c.tipo === 'PERSONAL').length;
  const caja = q.data.caja;
  return (
    <div className="panel-candados">
      <div className="acciones" style={{ marginBottom: 8 }}><Link className="btn secundario chico" to={`/app/loto/${permisoId}/verificador`}>Ver verificador LOTO (formato de prevención)</Link></div>
      {q.data.ordenes.length > 1 && (
        <div className="alerta info">Bloqueo grupal: cubre {q.data.ordenes.length} trabajos ({q.data.ordenes.map((o) => `${o.codigo} ${o.titulo}`).join(' · ')}). Prevención firma una vez y el permiso se cierra cuando todos terminan y no queda candado en la caja.</div>
      )}
      {!p.firmado_en && yo.exige_supervisor && !supervisorPuesto && (
        <div className="alerta aviso">Falta el candado del supervisor de electrocontrol o mecánico en las argollas de la caja departamental: sin él prevención no puede firmar.</div>
      )}
      {p.firmado_en && !p.retiro_declarado_en && supervisorPuesto && personales === 0 && (
        <div className="alerta aviso">Ya no quedan candados personales: el supervisor retira su candado (último en sacar) y se cierra el permiso.</div>
      )}
      <h4>Puntos de aislamiento</h4>
      {puntos.length === 0
        ? <div className="alerta aviso">La máquina no tiene ficha de puntos de aislamiento: el bloqueo se registra sin puntos. Prevención puede crear la ficha en la pantalla de la máquina.</div>
        : (
          <>
            {!p.terminado_en && faltan > 0 && <div className={`alerta ${ficha?.obligatoria ? "error" : "aviso"}`}>{ficha?.obligatoria ? 'Ficha obligatoria: ' : ''}faltan {faltan} de {puntos.length} puntos por registrar.</div>}
            <div className="tabla-caja"><table>
              <thead><tr><th>Punto</th><th>Energía (bloquea)</th><th>Cómo aislar y verificar</th><th>Bloqueo</th>{yo.puede_bloquear_puntos && <th />}</tr></thead>
              <tbody>{puntos.map((x) => (
                <tr key={x.id}>
                  <td><span className="mono">{x.codigo}</span>{x.exigido_procedimiento && <span className="estado rojo" style={{ marginLeft: 6 }} title="Lo exige el procedimiento de prevención">Obligatorio</span>}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{x.descripcion} · {x.ubicacion}</div></td>
                  <td>{NOMBRES_ENERGIA[x.tipo_energia]}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{ESPECIALIDAD_PUNTO[x.especialidad_requerida]}</div></td>
                  <td style={{ fontSize: '0.85rem' }}>{x.instrucciones}<div style={{ color: 'var(--gris-3)' }}>Verificar: {x.metodo_verificacion}</div></td>
                  <td>{x.candado
                    ? <><span className="estado verde">Bloqueado · energía cero</span><div style={{ fontSize: '0.8rem' }}>{x.candado} · {x.registrado_por} · {fechaHora(x.registrado_en)}{x.verificacion ? ` · ${x.verificacion}` : ''}</div>
                        {x.bloqueo_foto_id && <a href={`/api/archivos/${x.bloqueo_foto_id}`} target="_blank" rel="noreferrer">Ver foto</a>}</>
                    : <span className="estado amarillo">Sin registrar</span>}</td>
                  {yo.puede_bloquear_puntos && <td>{yo.especialidad === x.especialidad_requerida
                    ? <button className="btn secundario chico" onClick={() => setDialogo({ t: 'punto', p: x })}>{x.candado ? 'Corregir' : 'Registrar bloqueo'}</button>
                    : <span style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>Lo bloquea el {ESPECIALIDAD_PUNTO[x.especialidad_requerida]}</span>}</td>}
                </tr>
              ))}</tbody>
            </table></div>
          </>
        )}
      <h4>Candados en la caja departamental{p.caja_departamental ? ` · ${p.caja_departamental}` : ''}</h4>
      <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Dentro de la caja: las llaves de los bloqueos de los técnicos de turno. En las argollas: el candado personal de cada persona que trabaja y el del supervisor (primero en poner, último en sacar{yo.exige_supervisor ? '' : '; en fallas es opcional'}).</p>
      {candados.length === 0 ? <p className="vacio">Aún no hay candados en la caja. Cada persona que trabaja pone el suyo.</p> : (
        <ul className="lista-limpia">{candados.map((c) => {
          const r = abierto(c);
          return (
            <li key={c.id}>
              {c.tipo === 'SUPERVISOR' && <span className="estado azul">Supervisor</span>} <b>{c.trabajador}</b>{c.especialidad ? ` (${c.especialidad})` : ''} · candado <span className="mono">{c.candado}</span> · puesto {fechaHora(c.colocado_en)}{' '}
              {c.retirado_en
                ? <span className={`estado ${c.retiro_modo === 'EXCEPCIONAL' ? 'rojo' : 'gris'}`}>{c.retiro_modo === 'EXCEPCIONAL' ? 'Retiro excepcional' : 'Retirado por su dueño'} · {fechaHora(c.retirado_en)}</span>
                : <span className="estado amarillo">Puesto</span>}
              {!c.retirado_en && c.id === yo.candado_activo && (p.firmado_en || c.tipo === 'SUPERVISOR') && (c.tipo === 'PERSONAL' || personales === 0) && <> <button className="btn secundario chico" onClick={() => setDialogo({ t: 'retirar' })}>Retiré mi candado</button></>}
              {!c.retirado_en && c.id === yo.candado_activo && c.tipo === 'SUPERVISOR' && personales > 0 && <span style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}> · se retira al final, cuando no quede ningún candado personal</span>}
              {!c.retirado_en && c.tipo === 'PERSONAL' && c.id !== yo.candado_activo && gestionaRetiro && !r && <> <button className="btn peligro chico" onClick={() => setDialogo({ t: 'solicitar', c })}>Solicitar retiro excepcional</button></>}
            </li>
          );
        })}</ul>
      )}
      <div className="acciones">
        {yo.puede_poner_candado && <button className="btn secundario chico" onClick={() => setDialogo({ t: 'poner' })}>Poner mi candado personal</button>}
        {yo.puede_poner_supervisor && <button className="btn secundario chico" onClick={() => setDialogo({ t: 'supervisor' })}>Poner candado de supervisor{yo.exige_supervisor ? '' : ' (opcional)'}</button>}
      </div>
      {p.terminado_en && !p.firmado_en && !p.retiro_declarado_en && (caja.lista
        ? (
          <div className="alerta ok" data-caja="lista">
            <b>Todo listo para la firma de prevención.</b> Los bloqueos están terminados y todos los candados están en la caja.{' '}
            {caja.avisada_en ? `Prevención fue avisada a las ${fechaHora(caja.avisada_en)}.` : 'Avise a prevención para que revise en terreno y firme.'}
            {!yo.aprueba_prevencion && <div className="acciones" style={{ marginTop: 6 }}><AvisarPrevencion permisoId={permisoId} otraVez={!!caja.avisada_en} alListo={listo} /></div>}
          </div>
        )
        : caja.faltan.length > 0 && <div className="alerta info" data-caja="incompleta">Para avisar a prevención que está todo listo falta {caja.faltan.join(', ')}.</div>)}
      {retiros.length > 0 && (
        <>
          <h4>Retiros excepcionales</h4>
          {retiros.map((r) => {
            const c = candados.find((k) => k.id === r.candado_id);
            const puedeAprobar = r.estado === 'SOLICITADO' && !r.aprobe && c?.usuario_id !== undefined && c.id !== yo.candado_activo
              && ((yo.aprueba_prevencion && !r.aprobado_prevencion_en) || (yo.aprueba_supervision && !r.aprobado_supervision_en));
            return (
              <div key={r.id} className="tarjeta retiro" data-retiro={r.codigo}>
                <b>{r.codigo}</b> · candado <span className="mono">{c?.candado}</span> de {c?.trabajador} · <span className={`estado ${r.estado === 'EJECUTADO' ? 'rojo' : r.estado === 'RECHAZADO' ? 'gris' : 'amarillo'}`}>{NOMBRE_ESTADO_RETIRO[r.estado]}</span>
                <div style={{ fontSize: '0.85rem' }}>
                  <div>Solicitó {r.solicitado_por} · {fechaHora(r.solicitado_en)} · Motivo: {r.motivo}</div>
                  <div>Intento de ubicar al trabajador: {r.intento_ubicacion} · Área verificada</div>
                  <div>Prevención: {r.prevencion ? `${r.prevencion} · ${fechaHora(r.aprobado_prevencion_en)}` : 'pendiente'} · Supervisor de especialidad: {r.supervision ? `${r.supervision} · ${fechaHora(r.aprobado_supervision_en)}` : 'pendiente'}</div>
                  {r.rechazado_por && <div>Rechazado por {r.rechazado_por}: {r.motivo_rechazo}</div>}
                  {r.ejecutado_por && <div>Retiro registrado por {r.ejecutado_por} · {fechaHora(r.ejecutado_en)}{r.observaciones_ejecucion ? ` · ${r.observaciones_ejecucion}` : ''}</div>}
                </div>
                <div className="acciones" style={{ marginTop: 6 }}>
                  {puedeAprobar && <button className="btn chico" onClick={() => setDialogo({ t: 'aprobar', r })}>Aprobar retiro</button>}
                  {r.estado === 'APROBADO' && r.aprobe && <button className="btn peligro chico" onClick={() => setDialogo({ t: 'ejecutar', r })}>Registrar retiro hecho</button>}
                  {(r.estado === 'SOLICITADO' || r.estado === 'APROBADO') && gestionaRetiro && <button className="btn secundario chico" onClick={() => setDialogo({ t: 'rechazar', r })}>Rechazar</button>}
                </div>
              </div>
            );
          })}
        </>
      )}
      {dialogo?.t === 'punto' && <DialogoPunto permisoId={permisoId} p={dialogo.p} alListo={listo} alCerrar={() => setDialogo(null)} />}
      {dialogo?.t === 'poner' && (
        <Formulario titulo="Poner mi candado personal" ruta={`/loto/${permisoId}/candados`} alListo={listo} alCerrar={() => setDialogo(null)} boton="Registrar mi candado"
          texto="Coloque su candado personal en la caja de bloqueo departamental. Solo usted puede declarar su retiro."
          campos={(v, s) => <div className="campo"><label htmlFor="cp-cand">Identificación de su candado *</label><input id="cp-cand" required value={v.candado ?? ''} onChange={(x) => s({ ...v, candado: x.target.value })} /></div>}
          cuerpo={(v) => ({ candado: v.candado })} />
      )}
      {dialogo?.t === 'supervisor' && (
        <Formulario titulo="Candado de supervisor" ruta={`/loto/${permisoId}/candado-supervisor`} alListo={listo} alCerrar={() => setDialogo(null)} boton="Registrar candado de supervisor"
          texto={yo.exige_supervisor
            ? 'Coloque su candado en las argollas de la caja departamental. Es el primero en ponerse (sin él prevención no firma) y el último en sacarse.'
            : 'En fallas es opcional: regístrelo si está presente y lo colocó en las argollas de la caja. Desde ahora será el último en sacarse y la máquina no se entrega hasta que lo retire.'}
          campos={(v, s) => <div className="campo"><label htmlFor="cs-cand">Identificación de su candado *</label><input id="cs-cand" required value={v.candado ?? ''} onChange={(x) => s({ ...v, candado: x.target.value })} /></div>}
          cuerpo={(v) => ({ candado: v.candado })} />
      )}
      {dialogo?.t === 'retirar' && (
        <Formulario titulo="Retiré mi candado personal" ruta={`/loto/${permisoId}/candados/retirar`} alListo={listo} alCerrar={() => setDialogo(null)} boton="Declarar retiro" credencial
          texto="Declare el retiro solo después de sacar físicamente su candado de la caja. Esta declaración queda registrada con su identificación."
          campos={(v, s) => <label className="casilla"><input type="checkbox" required checked={v.confirma === 'si'} onChange={(x) => s({ ...v, confirma: x.target.checked ? 'si' : '' })} /> Retiré mi candado personal de la caja de bloqueo</label>}
          cuerpo={(v) => ({ confirma_retiro: v.confirma === 'si' })} />
      )}
      {dialogo?.t === 'solicitar' && (
        <Formulario titulo={`Retiro excepcional del candado de ${dialogo.c.trabajador}`} ruta={`/loto/candados/${dialogo.c.id}/retiro-excepcional`} alListo={listo} alCerrar={() => setDialogo(null)}
          boton="Solicitar retiro" texto="El candado sigue puesto. El retiro necesita la aprobación de prevención y del supervisor de la especialidad (dos personas distintas) y luego el registro del retiro hecho."
          campos={(v, s) => <>
            <div className="campo"><label htmlFor="rx-mot">Motivo *</label><textarea id="rx-mot" required value={v.motivo ?? ''} onChange={(x) => s({ ...v, motivo: x.target.value })} /></div>
            <div className="campo"><label htmlFor="rx-ubi">Cómo se intentó ubicar al trabajador *</label><textarea id="rx-ubi" required value={v.intento ?? ''} onChange={(x) => s({ ...v, intento: x.target.value })} /></div>
            <label className="casilla"><input type="checkbox" required checked={v.area === 'si'} onChange={(x) => s({ ...v, area: x.target.checked ? 'si' : '' })} /> Se verificó el área: no hay personas expuestas en la máquina</label>
          </>}
          cuerpo={(v) => ({ motivo: v.motivo, intento_ubicacion: v.intento, area_verificada: v.area === 'si' })} />
      )}
      {dialogo?.t === 'aprobar' && (
        <Formulario titulo={`Aprobar ${dialogo.r.codigo}`} ruta={`/loto/retiros/${dialogo.r.id}/aprobar`} alListo={listo} alCerrar={() => setDialogo(null)} boton="Aprobar" credencial
          texto={`Motivo: ${dialogo.r.motivo}. Intento de ubicarlo: ${dialogo.r.intento_ubicacion}.`}
          campos={(v, s) => <div className="campo"><label htmlFor="rx-obs">Observaciones</label><textarea id="rx-obs" value={v.obs ?? ''} onChange={(x) => s({ ...v, obs: x.target.value })} /></div>}
          cuerpo={(v) => ({ observaciones: v.obs || null })} />
      )}
      {dialogo?.t === 'ejecutar' && (
        <Formulario titulo={`Registrar retiro hecho · ${dialogo.r.codigo}`} ruta={`/loto/retiros/${dialogo.r.id}/ejecutar`} alListo={listo} alCerrar={() => setDialogo(null)} boton="Registrar retiro" credencial
          texto="Registre solo cuando el candado ya fue retirado físicamente de la caja. SIGI no retira candados por sí solo."
          campos={(v, s) => <>
            <label className="casilla"><input type="checkbox" required checked={v.ok === 'si'} onChange={(x) => s({ ...v, ok: x.target.checked ? 'si' : '' })} /> El candado fue retirado físicamente</label>
            <div className="campo"><label htmlFor="rx-eobs">Observaciones</label><textarea id="rx-eobs" value={v.obs ?? ''} onChange={(x) => s({ ...v, obs: x.target.value })} /></div>
          </>}
          cuerpo={(v) => ({ retiro_confirmado: v.ok === 'si', observaciones: v.obs || null })} />
      )}
      {dialogo?.t === 'rechazar' && (
        <Formulario titulo={`Rechazar ${dialogo.r.codigo}`} ruta={`/loto/retiros/${dialogo.r.id}/rechazar`} alListo={listo} alCerrar={() => setDialogo(null)} boton="Rechazar"
          campos={(v, s) => <div className="campo"><label htmlFor="rx-rmot">Motivo *</label><textarea id="rx-rmot" required value={v.motivo ?? ''} onChange={(x) => s({ ...v, motivo: x.target.value })} /></div>}
          cuerpo={(v) => ({ motivo: v.motivo })} />
      )}
    </div>
  );
}

type Valores = Record<string, string>;
function Formulario({ titulo, ruta, texto, campos, cuerpo, boton, credencial, alListo, alCerrar }: {
  titulo: string; ruta: string; texto?: string; boton: string; credencial?: boolean; alListo: () => void; alCerrar: () => void;
  campos: (v: Valores, s: (v: Valores) => void) => ReactNode; cuerpo: (v: Valores) => Record<string, unknown>;
}) {
  const [v, setV] = useState<Valores>({});
  const [cred, setCred] = useState<Credencial>({});
  const m = useMutation({ mutationFn: () => api.post(ruta, { ...cuerpo(v), ...(credencial ? { credencial: cred } : {}) }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        {texto && <p>{texto}</p>}
        <MensajeError error={m.error} />
        {campos(v, setV)}
        {credencial && <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />}
        <button className="btn" type="submit" disabled={m.isPending}>{boton}</button>
      </form>
    </Modal>
  );
}

function DialogoPunto({ permisoId, p, alListo, alCerrar }: { permisoId: string; p: Punto; alListo: () => void; alCerrar: () => void }) {
  const [d, setD] = useState({ candado: p.candado ?? '', verificacion: p.verificacion ?? '', energia: false });
  const [foto, setFoto] = useState<File | null>(null);
  const m = useMutation({
    mutationFn: async () => api.post(`/loto/${permisoId}/puntos`, { punto_id: p.id, candado: d.candado, energia_cero: d.energia, verificacion: d.verificacion || null,
      foto_id: foto ? await subirDocumento(foto) : p.bloqueo_foto_id }),
    onSuccess: alListo,
  });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={`Bloqueo del punto ${p.codigo}`} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <p><b>{p.descripcion}</b> · {p.ubicacion} · {p.dispositivo}</p>
        <p style={{ fontSize: '0.9rem' }}>Cómo aislar: {p.instrucciones}<br />Cómo verificar: {p.metodo_verificacion}</p>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="pb-cand">Candado o dispositivo colocado *</label><input id="pb-cand" required value={d.candado} onChange={(x) => setD({ ...d, candado: x.target.value })} />{e.candado && <span className="error">{e.candado}</span>}</div>
        <label className="casilla"><input type="checkbox" checked={d.energia} onChange={(x) => setD({ ...d, energia: x.target.checked })} /> Verifiqué energía cero en este punto</label>
        {e.energia_cero && <span className="error">{e.energia_cero}</span>}
        <div className="campo"><label htmlFor="pb-ver">Resultado de la verificación</label><input id="pb-ver" value={d.verificacion} onChange={(x) => setD({ ...d, verificacion: x.target.value })} placeholder="Ej.: 0 V entre fases" /></div>
        <div className="campo"><label htmlFor="pb-foto">Foto (opcional)</label><input id="pb-foto" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(x) => setFoto(x.target.files?.[0] ?? null)} /></div>
        <button className="btn" type="submit" disabled={m.isPending}>Registrar bloqueo</button>
      </form>
    </Modal>
  );
}

/** Botón "Avisar a prevención": con la caja completa, avisa (otra vez) que puede revisar en terreno y firmar. */
function AvisarPrevencion({ permisoId, otraVez, alListo }: { permisoId: string; otraVez: boolean; alListo: () => void }) {
  const m = useMutation({ mutationFn: () => api.post(`/loto/${permisoId}/avisar-prevencion`, {}), onSuccess: alListo });
  return (
    <>
      <button className="btn chico" disabled={m.isPending} onClick={() => m.mutate()}>{otraVez ? 'Volver a avisar a prevención' : 'Avisar a prevención: todo listo'}</button>
      {m.isSuccess && <span style={{ fontSize: '0.85rem' }}> Aviso enviado a prevención.</span>}
      <MensajeError error={m.error} />
    </>
  );
}
