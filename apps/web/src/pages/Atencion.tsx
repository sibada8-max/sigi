import { CamposVerificador, metodologiaCuerpo, metodologiaVacia } from '../components/VerificadorLoto';
import { PanelCandados } from '../components/PanelCandados';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ESTADOS_FINALES, NOMBRES_ESTADO_FINAL, NOMBRES_PRIORIDAD } from '@sigi/shared';
import { api, ErrorApi, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Catalogo } from '../lib/tipos';
import { MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { CampoCredencial, type Credencial } from '../components/Credencial';

export interface Intervencion {
  id: string; tecnico_id: string; rol: 'PRINCIPAL' | 'APOYO'; aceptada_en: string; llegada_en: string | null; finalizada_en: string | null;
  diagnostico: string | null; causa: string | null; trabajo_realizado: string | null; observaciones: string | null; estado_final: string | null;
  nombres: string; apellidos: string; especialidad: string | null; reemplazada_en: string | null; motivo_reemplazo: string | null; asignada_por?: string | null;
}
export interface PermisoLoto {
  id: string; codigo: string; iniciado_en: string; terminado_en: string | null; candados: string | null; llaves_en_caja: boolean;
  en_camino_en: string | null; firmado_en: string | null; rechazado_en: string | null; motivo_rechazo: string | null; retiro_declarado_en: string | null;
  observaciones_tecnico: string | null; observaciones_prevencion: string | null; tecnico: string; firmado_por: string | null; en_camino_por: string | null;
  modo: 'PREVENCION' | 'AUTOVERIFICADO'; motivo_autoverificacion: string | null; revisado_en: string | null; revision_resultado: 'CONFORME' | 'OBSERVADO' | null;
  revision_observaciones: string | null; autoverificacion_disponible: boolean; caja_departamental?: string | null;
}
export interface Accion { id: string; tipo: 'RECHAZO' | 'APOYO' | 'DERIVACION'; motivo: string; ocurrido_en: string; usuario_id: string; nombres: string; apellidos: string; especialidad: string | null }

/** Datos de la solicitud que necesita el panel de acciones. */
export interface DatosAtencion {
  id: string; codigo: string; estado: string; prioridad?: keyof typeof NOMBRES_PRIORIDAD; maquina_id: string; cerrada_en: string | null;
  maquina: { nombre: string; codigo: string; area: string; ubicacion: string | null };
  intervenciones: Intervencion[]; acciones: Accion[]; loto: PermisoLoto[];
  mi_intervencion: Intervencion | null; rechazada_por_mi: boolean; responsable_sin_llegar?: boolean;
}

const ANTES_DE_ASIGNAR = ['FALLA_REPORTADA', 'TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA'];
const PUEDE_INICIAR_LOTO = ['TECNICO_EN_LUGAR', 'DIAGNOSTICO', 'TRABAJO_EN_EJECUCION', 'ESPERA_REPUESTOS', 'ESPERA_AUTORIZACION'];

type Dialogo = null | 'autoverificar' | 'rechazar' | 'derivar' | 'apoyo' | 'llegada' | 'espera-rep' | 'espera-aut' | 'loto-iniciar' | 'loto-terminar' | 'loto-firmar'
  | 'loto-rechazar' | 'finalizar' | 'entregar' | 'puesta' | 'tomar' | 'asignar' | 'prioridad';

/**
 * Acciones disponibles sobre una solicitud según su estado, el papel del usuario en ella y sus permisos.
 * Solo se muestran las acciones que la API aceptará; la API vuelve a validar todo.
 */
export function AccionesSolicitud({ s }: { s: DatosAtencion }) {
  const { puede, yo } = useSesion();
  const qc = useQueryClient();
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const refrescar = () => {
    for (const k of ['solicitud', 'solicitudes', 'panel-tecnico', 'loto-pendientes', 'notificaciones', 'panel']) void qc.invalidateQueries({ queryKey: [k] });
  };
  const simple = useMutation({
    mutationFn: ({ ruta, cuerpo }: { ruta: string; cuerpo?: unknown; ok?: string }) => api.post(`/solicitudes/${s.id}/${ruta}`, cuerpo ?? {}),
    onSuccess: (_d, v) => { setAviso(v.ok ?? null); refrescar(); },
  });
  const hecho = (texto: string) => { setDialogo(null); setAviso(texto); refrescar(); };

  if (s.cerrada_en) return null;
  const atiende = puede('solicitud.atender');
  const mia = s.mi_intervencion;
  const principal = mia?.rol === 'PRINCIPAL';
  const loto = s.loto.find((p) => !p.retiro_declarado_en) ?? null;
  const pideApoyo = s.acciones.some((a) => a.tipo === 'APOYO');
  const botones: ReactNode[] = [];
  const b = (clave: string, texto: string, onClick: () => void, clase = 'btn') =>
    botones.push(<button key={clave} className={clase} disabled={simple.isPending} onClick={() => { setAviso(null); onClick(); }}>{texto}</button>);

  if (atiende && !mia) {
    if (ANTES_DE_ASIGNAR.includes(s.estado) && !s.rechazada_por_mi) {
      if (s.estado !== 'SOLICITUD_RECONOCIDA') b('rec', 'Reconocer alerta', () => simple.mutate({ ruta: 'reconocer', ok: 'Alerta reconocida.' }), 'btn secundario');
      b('acep', 'Aceptar e iniciar reparación', () => simple.mutate({ ruta: 'aceptar', cuerpo: { iniciar: true }, ok: 'Solicitud aceptada: su tiempo de reparación comenzó. Al terminar presione "Trabajo finalizado".' }), 'btn exito grande');
      b('acep2', 'Solo aceptar (aún no estoy en la máquina)', () => simple.mutate({ ruta: 'aceptar', ok: 'Solicitud aceptada: usted es el técnico responsable. Registre su llegada al estar en la máquina.' }), 'btn secundario');
      b('rech', 'Rechazar', () => setDialogo('rechazar'), 'btn secundario');
      b('der', 'Derivar a otra especialidad', () => setDialogo('derivar'), 'btn secundario');
    } else if (s.responsable_sin_llegar && ['TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'].includes(s.estado)) {
      b('tomar', 'Tomar la solicitud e iniciar reparación', () => setDialogo('tomar'), 'btn exito grande');
    } else if (!ANTES_DE_ASIGNAR.includes(s.estado) && pideApoyo) {
      b('unir', 'Sumarme como apoyo', () => simple.mutate({ ruta: 'unirse', ok: 'Se sumó como técnico de apoyo.' }), 'btn exito');
    }
  }
  if (mia && !mia.finalizada_en) {
    if (principal && !mia.llegada_en && ['TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'].includes(s.estado)) {
      b('inic', 'Iniciar reparación (estoy en la máquina)', () => simple.mutate({ ruta: 'iniciar', ok: 'Su tiempo de reparación comenzó. Al terminar presione "Trabajo finalizado".' }), 'btn exito grande');
    }
    if (principal && s.estado === 'TECNICO_ASIGNADO') b('cam', 'Voy en camino', () => simple.mutate({ ruta: 'en-camino', ok: 'Registrado: en camino.' }), 'btn secundario');
    if (!mia.llegada_en) b('lleg', principal ? 'Registrar llegada con clave' : 'Registrar llegada', () => setDialogo('llegada'), principal ? 'btn secundario' : 'btn exito');
    if (mia.llegada_en && principal) {
      if (['TECNICO_EN_LUGAR', 'ESPERA_REPUESTOS', 'ESPERA_AUTORIZACION'].includes(s.estado)) b('diag', 'Diagnóstico', () => simple.mutate({ ruta: 'estado', cuerpo: { estado: 'DIAGNOSTICO' }, ok: 'Estado: diagnóstico.' }));
      if (loto?.firmado_en && ['TECNICO_EN_LUGAR', 'DIAGNOSTICO', 'ESPERA_REPUESTOS', 'ESPERA_AUTORIZACION'].includes(s.estado)) {
        b('trab', 'Trabajo en ejecución', () => simple.mutate({ ruta: 'estado', cuerpo: { estado: 'TRABAJO_EN_EJECUCION' }, ok: 'Estado: trabajo en ejecución.' }));
      }
      if (['DIAGNOSTICO', 'TRABAJO_EN_EJECUCION'].includes(s.estado)) {
        b('erep', 'Espera de repuestos', () => setDialogo('espera-rep'), 'btn secundario');
        b('eaut', 'Espera de autorización', () => setDialogo('espera-aut'), 'btn secundario');
      }
      if (!loto && PUEDE_INICIAR_LOTO.includes(s.estado)) b('loto', 'Comenzar bloqueos LOTO', () => setDialogo('loto-iniciar'), 'btn peligro');
      if (!['ESPERA_BLOQUEO'].includes(s.estado)) b('apoyo', 'Pedir apoyo', () => setDialogo('apoyo'), 'btn secundario');
    }
    if (loto && !loto.firmado_en && !loto.terminado_en && puede('solicitud.atender')) b('lterm', 'Terminé los bloqueos', () => setDialogo('loto-terminar'), 'btn peligro');
    if (loto && !loto.firmado_en && loto.terminado_en && loto.autoverificacion_disponible && puede('loto.ejecutar')) {
      b('auto', 'Autorizar el trabajo sin prevencionista', () => setDialogo('autoverificar'), 'btn peligro');
    }
    if (mia.llegada_en && (principal ? ['TECNICO_EN_LUGAR', 'DIAGNOSTICO', 'TRABAJO_EN_EJECUCION'].includes(s.estado) : true)) b('fin', principal ? 'Trabajo finalizado' : 'Finalizar mi parte', () => setDialogo('finalizar'), 'btn exito grande');
  }
  if (principal && s.estado === 'REPARACION_TERMINADA') b('ent', 'Entregar a producción', () => setDialogo('entregar'), 'btn exito');
  if (loto && !loto.firmado_en && puede('loto.autorizar')) {
    if (!loto.en_camino_en) b('pcam', 'Voy en camino (prevención)', () => simple.mutate({ ruta: 'loto/en-camino', ok: 'Registrado: prevención en camino.' }));
    if (loto.terminado_en) {
      b('firm', 'Firmar permiso LOTO', () => setDialogo('loto-firmar'), 'btn exito');
      b('pcorr', 'Pedir corrección de bloqueos', () => setDialogo('loto-rechazar'), 'btn secundario');
    }
  }
  if (puede('solicitud.asignar')) {
    const responsable = s.intervenciones.find((i) => i.rol === 'PRINCIPAL' && !i.reemplazada_en);
    if (ANTES_DE_ASIGNAR.includes(s.estado) || (responsable && !responsable.llegada_en && ['TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'].includes(s.estado) && responsable.tecnico_id !== yo?.id)) {
      b('asig', responsable ? 'Reasignar técnico (supervisión)' : 'Asignar técnico (supervisión)', () => setDialogo('asignar'), 'btn secundario');
    }
    b('prio', 'Cambiar prioridad', () => setDialogo('prioridad'), 'btn secundario');
  }
  if (s.estado === 'PENDIENTE_PUESTA_EN_MARCHA' && puede('puesta_marcha.confirmar')) b('pm', 'Confirmar puesta en marcha', () => setDialogo('puesta'), 'btn exito');

  const nombreYo = yo ? `${yo.nombres} ${yo.apellidos}` : '';
  return (
    <div className={`panel-accion ${s.estado === 'ESPERA_BLOQUEO' ? 'loto' : ''}`}>
      <h2 style={{ marginTop: 0 }}>Acciones</h2>
      {aviso && <div className="alerta ok">{aviso}</div>}
      <MensajeError error={simple.error} />
      {s.estado === 'ESPERA_BLOQUEO' && loto && (
        <div className="alerta error">
          Trabajo detenido hasta la firma del permiso LOTO {loto.codigo}.{' '}
          {!loto.terminado_en ? 'Los bloqueos están en curso.' : 'Bloqueos terminados: falta la revisión y firma de prevención.'}
          {loto.autoverificacion_disponible && mia && ' No hay prevencionista activo en la planta: al terminar los bloqueos, el técnico puede autorizar el trabajo dejando constancia.'}
        </div>
      )}
      {mia && principal && !loto && ['TECNICO_EN_LUGAR', 'DIAGNOSTICO'].includes(s.estado) && (
        <p style={{ fontSize: '0.9rem' }}>Para iniciar el trabajo, comience los bloqueos LOTO: prevención recibe el aviso de inmediato y debe firmar antes de ejecutar.</p>
      )}
      {mia && principal && mia.llegada_en && !mia.finalizada_en && <TiempoReparacion desde={mia.llegada_en} />}
      {s.responsable_sin_llegar && !mia && atiende && (() => {
        const r = s.intervenciones.find((i) => i.rol === 'PRINCIPAL' && !i.reemplazada_en);
        return r ? <p style={{ fontSize: '0.9rem' }}>{r.nombres} {r.apellidos} {r.asignada_por ? 'fue asignado por supervisión' : 'aceptó esta solicitud'} el {fechaHora(r.aceptada_en)} pero aún no registra su llegada. Si usted la atenderá, puede tomarla indicando el motivo.</p> : null;
      })()}
      {siguientePaso(s, atiende, puede) && <p style={{ margin: '0 0 8px' }}><b>Siguiente paso:</b> {siguientePaso(s, atiende, puede)}</p>}
      {botones.length ? <div className="acciones">{botones}</div> : <p style={{ color: 'var(--gris-3)', margin: 0 }}>No hay acciones disponibles para usted en este estado.</p>}

      {dialogo === 'autoverificar' && loto && <DialogoAutoverificar id={s.id} loto={loto} nombre={nombreYo} alListo={() => hecho('Trabajo autorizado con LOTO autoverificado. Prevención lo revisará después.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'rechazar' && <DialogoMotivo titulo="Rechazar solicitud" ruta="rechazar" id={s.id} ayuda="No volverá a recibir la alerta de esta solicitud." alListo={() => hecho('Solicitud rechazada.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'derivar' && <DialogoEspecialidad titulo="Derivar a otra especialidad" ruta="derivar" id={s.id} obligatoria alListo={() => hecho('Solicitud derivada: se alertó a la especialidad elegida.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'apoyo' && <DialogoEspecialidad titulo="Pedir apoyo" ruta="apoyo" id={s.id} alListo={() => hecho('Apoyo solicitado: se avisó a los técnicos.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'espera-rep' && <DialogoMotivo titulo="Espera de repuestos" ruta="estado" extra={{ estado: 'ESPERA_REPUESTOS' }} id={s.id} ayuda="El tiempo de espera se registra aparte del tiempo de reparación." alListo={() => hecho('Estado: espera de repuestos.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'espera-aut' && <DialogoMotivo titulo="Espera de autorización" ruta="estado" extra={{ estado: 'ESPERA_AUTORIZACION' }} id={s.id} ayuda="El tiempo de espera se registra aparte del tiempo de reparación." alListo={() => hecho('Estado: espera de autorización.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'llegada' && <DialogoLlegada s={s} alListo={() => hecho('Llegada registrada.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-iniciar' && <DialogoLotoIniciar id={s.id} alListo={(n, auto) => hecho(auto
        ? 'Bloqueos LOTO iniciados. No hay prevencionista activo en la planta: al terminar los bloqueos podrá autorizar el trabajo usted mismo.'
        : `Bloqueos LOTO iniciados. Se avisó a ${n} prevencionista(s).`)} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-terminar' && loto && <DialogoLotoTerminar id={s.id} loto={loto} alListo={() => hecho('Bloqueos terminados: prevención fue notificada para revisar y firmar.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-firmar' && loto && <DialogoLotoFirmar id={s.id} loto={loto} nombre={nombreYo} alListo={() => hecho('Permiso LOTO firmado: el trabajo puede comenzar y se notificó a los ejecutores.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-rechazar' && <DialogoMotivo titulo="Pedir corrección de bloqueos" ruta="loto/rechazar" id={s.id} ayuda="Los técnicos recibirán el motivo y deberán declarar de nuevo el término de los bloqueos." alListo={() => hecho('Corrección solicitada a los técnicos.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'asignar' && <DialogoAsignarTecnico id={s.id} reasignar={s.intervenciones.some((i) => i.rol === 'PRINCIPAL' && !i.reemplazada_en)} alListo={() => hecho('Técnico asignado: recibió la alerta.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'prioridad' && <DialogoPrioridad id={s.id} actual={s.prioridad ?? 'MEDIA'} alListo={() => hecho('Prioridad actualizada y notificada.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'tomar' && <DialogoMotivo titulo="Tomar la solicitud" ruta="tomar" extra={{ iniciar: true }} id={s.id}
        ayuda="El técnico que la aceptó queda registrado como reemplazado y recibe un aviso. Usted pasa a ser el responsable y su tiempo de reparación comienza ahora."
        alListo={() => hecho('Usted tomó la solicitud: su tiempo de reparación comenzó. Al terminar presione "Trabajo finalizado".')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'finalizar' && mia && <DialogoFinalizar s={s} principal={principal} lotoFirmado={!!loto?.firmado_en} alListo={(ent, adv) => hecho(!principal ? 'Su parte quedó finalizada.'
        : adv ? `Reparación terminada. ${adv}` : ent ? 'Trabajo finalizado y entregado a producción: se pidió confirmar la puesta en marcha.' : 'Reparación terminada. Falta entregar a producción.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'entregar' && <DialogoEntregar id={s.id} alListo={() => hecho('Entregada a producción: se pidió confirmar la puesta en marcha.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'puesta' && <DialogoPuesta id={s.id} alListo={(det) => hecho(`Puesta en marcha confirmada. Solicitud cerrada.${det ? ` Detención ${det} terminada.` : ''}`)} alCerrar={() => setDialogo(null)} />}
    </div>
  );
}

/** Tiempo transcurrido desde el inicio de la reparación (llegada), actualizado cada 30 segundos. */
function TiempoReparacion({ desde }: { desde: string }) {
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setAhora(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const min = Math.max(0, Math.floor((ahora - new Date(desde).getTime()) / 60_000));
  return <p style={{ margin: '0 0 8px' }}><b>Reparación en curso</b> desde {fechaHora(desde)} · {min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`}</p>;
}

/** Explicación breve de qué hacer ahora, para que el flujo sea evidente en terreno. */
function siguientePaso(s: DatosAtencion, atiende: boolean, puede: (...p: string[]) => boolean): string | null {
  const mia = s.mi_intervencion;
  const loto = s.loto.find((p) => !p.retiro_declarado_en) ?? null;
  if (s.estado === 'PENDIENTE_PUESTA_EN_MARCHA') return puede('puesta_marcha.confirmar') ? 'confirme la puesta en marcha cuando la máquina esté produciendo.' : 'producción debe confirmar la puesta en marcha.';
  if (!atiende) return null;
  if (!mia) {
    if (ANTES_DE_ASIGNAR.includes(s.estado)) return s.rechazada_por_mi ? null : 'presione "Aceptar e iniciar reparación" cuando comience a atender la máquina.';
    return s.responsable_sin_llegar ? 'si usted atenderá la máquina, tome la solicitud.' : null;
  }
  if (mia.finalizada_en) return null;
  if (!mia.llegada_en) return mia.rol === 'PRINCIPAL' ? 'cuando esté en la máquina, presione "Iniciar reparación".' : 'cuando esté en la máquina, registre su llegada.';
  if (mia.rol === 'APOYO') return 'al terminar su parte, presione "Finalizar mi parte".';
  if (s.estado === 'REPARACION_TERMINADA') return 'entregue la máquina a producción.';
  if (s.estado === 'ESPERA_BLOQUEO' && loto) return !loto.terminado_en ? 'termine de colocar los candados y declare los bloqueos.' : loto.autoverificacion_disponible ? 'autorice el trabajo (no hay prevencionista activo) o espere la firma.' : 'espere la firma de prevención.';
  if (s.estado === 'TRABAJO_EN_EJECUCION') return 'al terminar, presione "Trabajo finalizado" y confirme con su clave.';
  return 'al terminar, presione "Trabajo finalizado" y confirme con su clave. Si debe intervenir el equipo (abrir tableros, desarmar), primero comience los bloqueos LOTO.';
}

function usePost<T = unknown>(ruta: string, alListo: (r: T) => void) {
  return useMutation({ mutationFn: (cuerpo: unknown) => api.post<T>(ruta, cuerpo), onSuccess: alListo });
}

function Errores({ error, campos }: { error: unknown; campos: string[] }) {
  const e = erroresDeCampo(error);
  if (!error) return null;
  const otros = campos.some((c) => e[c]);
  return otros ? null : <MensajeError error={error} />;
}

function DialogoMotivo({ titulo, ruta, id, ayuda, extra, alListo, alCerrar }: { titulo: string; ruta: string; id: string; ayuda?: string; extra?: Record<string, unknown>; alListo: () => void; alCerrar: () => void }) {
  const [motivo, setMotivo] = useState('');
  const m = usePost(`/solicitudes/${id}/${ruta}`, alListo);
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ ...extra, motivo }); }}>
        {ayuda && <p>{ayuda}</p>}
        <Errores error={m.error} campos={['motivo']} />
        <div className="campo"><label htmlFor="mot">Motivo *</label>
          <textarea id="mot" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} />
          {e.motivo && <span className="error">{e.motivo}</span>}</div>
        <button className="btn" type="submit" disabled={m.isPending}>Confirmar</button>
      </form>
    </Modal>
  );
}

function DialogoEspecialidad({ titulo, ruta, id, obligatoria, alListo, alCerrar }: { titulo: string; ruta: string; id: string; obligatoria?: boolean; alListo: () => void; alCerrar: () => void }) {
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const [esp, setEsp] = useState('');
  const [motivo, setMotivo] = useState('');
  const m = usePost(`/solicitudes/${id}/${ruta}`, alListo);
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ motivo, especialidad_id: esp || null }); }}>
        <Errores error={m.error} campos={['motivo', 'especialidad_id']} />
        <div className="campo"><label htmlFor="esp">Especialidad{obligatoria ? ' *' : ' (opcional)'}</label>
          <select id="esp" required={obligatoria} value={esp} onChange={(x) => setEsp(x.target.value)}>
            <option value="">{obligatoria ? 'Seleccione…' : 'Cualquier especialidad'}</option>
            {cat.data?.especialidades.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </select>{e.especialidad_id && <span className="error">{e.especialidad_id}</span>}</div>
        <div className="campo"><label htmlFor="mot2">Motivo *</label>
          <textarea id="mot2" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} />
          {e.motivo && <span className="error">{e.motivo}</span>}</div>
        <button className="btn" type="submit" disabled={m.isPending}>Confirmar</button>
      </form>
    </Modal>
  );
}

function DialogoLlegada({ s, alListo, alCerrar }: { s: DatosAtencion; alListo: () => void; alCerrar: () => void }) {
  const [cred, setCred] = useState<Credencial>({});
  const [confirma, setConfirma] = useState(false);
  const m = usePost(`/solicitudes/${s.id}/llegada`, alListo);
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Registrar llegada" alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ credencial: cred, maquina_id: s.maquina_id, confirma_ubicacion: confirma }); }}>
        <p>Confirme que está en <b>{s.maquina.nombre}</b> ({s.maquina.codigo}) · {s.maquina.area}{s.maquina.ubicacion ? ` · ${s.maquina.ubicacion}` : ''}, solicitud <b>{s.codigo}</b>.</p>
        <Errores error={m.error} campos={['credencial', 'confirma_ubicacion']} />
        <label className="casilla"><input type="checkbox" checked={confirma} onChange={(x) => setConfirma(x.target.checked)} required />
          Estoy en la máquina y la ubicación indicadas</label>
        {e.confirma_ubicacion && <span className="error">{e.confirma_ubicacion}</span>}
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>Registrar llegada</button>
      </form>
    </Modal>
  );
}

function DialogoLotoIniciar({ id, alListo, alCerrar }: { id: string; alListo: (n: number, auto: boolean) => void; alCerrar: () => void }) {
  const [obs, setObs] = useState('');
  const m = usePost<{ prevencionistas_notificados: number; autoverificacion_disponible: boolean }>(`/solicitudes/${id}/loto/iniciar`, (r) => alListo(r.prevencionistas_notificados, r.autoverificacion_disponible));
  return (
    <Modal titulo="Comenzar bloqueos LOTO" alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ observaciones: obs || null }); }}>
        <p>Al confirmar se crea el permiso LOTO de este trabajo y <b>se avisa de inmediato a prevención de riesgos</b> para que vaya en camino mientras usted coloca los candados.</p>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="lobs">Puntos a bloquear u observaciones (opcional)</label>
          <textarea id="lobs" value={obs} onChange={(x) => setObs(x.target.value)} placeholder="Ej.: tablero TG-3, válvula neumática principal" /></div>
        <button className="btn peligro" type="submit" disabled={m.isPending}>Comenzar bloqueos y avisar a prevención</button>
      </form>
    </Modal>
  );
}

function DialogoLotoTerminar({ id, loto, alListo, alCerrar }: { id: string; loto: PermisoLoto; alListo: () => void; alCerrar: () => void }) {
  const [candados, setCandados] = useState(loto.candados ?? '');
  const [personal, setPersonal] = useState('');
  const [llaves, setLlaves] = useState(false);
  const [obs, setObs] = useState('');
  const [metodologia, setMetodologia] = useState(metodologiaVacia());
  const [area, setArea] = useState(''); const [empresa, setEmpresa] = useState('PLANTA');
  const m = usePost(`/solicitudes/${id}/loto/terminar`, alListo);
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={`Terminar bloqueos · ${loto.codigo}`} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ candados, candado_personal: personal, llaves_en_caja: llaves, observaciones: obs || null,
        metodologia: metodologiaCuerpo(metodologia), area_solicitante: area || null, empresa: empresa || null }); }}>
        {loto.motivo_rechazo && <div className="alerta error">Prevención pidió corregir: {loto.motivo_rechazo}</div>}
        <Errores error={m.error} campos={['candados', 'candado_personal', 'llaves_en_caja', 'metodologia']} />
        <div className="campo"><label htmlFor="cand">Candados colocados *</label>
          <input id="cand" required value={candados} onChange={(x) => setCandados(x.target.value)} placeholder="Ej.: C-12, C-13" />
          {e.candados && <span className="error">{e.candados}</span>}</div>
        <div className="campo"><label htmlFor="cand-personal">Su candado personal *</label>
          <input id="cand-personal" required value={personal} onChange={(x) => setPersonal(x.target.value)} placeholder="Ej.: candado rojo 07" />
          {e.candado_personal && <span className="error">{e.candado_personal}</span>}
          <small style={{ color: 'var(--gris-3)' }}>Cada persona que trabaje pone su propio candado; los demás lo registran en el permiso.</small></div>
        <label className="casilla"><input type="checkbox" checked={llaves} onChange={(x) => setLlaves(x.target.checked)} required />
          Dejé las llaves en la caja de bloqueo departamental</label>
        {e.llaves_en_caja && <span className="error">{e.llaves_en_caja}</span>}
        <CamposVerificador metodologia={metodologia} alCambiar={setMetodologia} area={area} alCambiarArea={setArea} empresa={empresa} alCambiarEmpresa={setEmpresa} error={e.metodologia} />
        <div className="campo"><label htmlFor="tobs">Observaciones</label><textarea id="tobs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Esta declaración no da por bloqueado el equipo: el trabajo comienza solo cuando prevención revisa en terreno y firma.</p>
        <button className="btn peligro" type="submit" disabled={m.isPending}>Declarar bloqueos terminados</button>
      </form>
    </Modal>
  );
}

function DialogoLotoFirmar({ id, loto, nombre, alListo, alCerrar }: { id: string; loto: PermisoLoto; nombre: string; alListo: () => void; alCerrar: () => void }) {
  const [cred, setCred] = useState<Credencial>({});
  const [revisado, setRevisado] = useState(false);
  const [obs, setObs] = useState('');
  const m = usePost(`/solicitudes/${id}/loto/firmar`, alListo);
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={`Firmar permiso LOTO · ${loto.codigo}`} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ credencial: cred, bloqueos_revisados: revisado, observaciones: obs || null }); }}>
        <p>Bloqueos de <b>{loto.tecnico}</b>. Candados: <b>{loto.candados}</b>. Llaves declaradas en la caja departamental.</p>
        <Errores error={m.error} campos={['credencial', 'bloqueos_revisados']} />
        <label className="casilla"><input type="checkbox" checked={revisado} onChange={(x) => setRevisado(x.target.checked)} required />
          Revisé en terreno que están los bloqueos correspondientes</label>
        {e.bloqueos_revisados && <span className="error">{e.bloqueos_revisados}</span>}
        <div className="campo"><label htmlFor="fobs">Observaciones</label><textarea id="fobs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <p style={{ fontSize: '0.85rem' }}>Firma como <b>{nombre}</b>. La firma inicia el trabajo y avisa a los ejecutores.</p>
        <button className="btn exito" type="submit" disabled={m.isPending}>Firmar y autorizar el trabajo</button>
      </form>
    </Modal>
  );
}

function DialogoAutoverificar({ id, loto, nombre, alListo, alCerrar }: { id: string; loto: PermisoLoto; nombre: string; alListo: () => void; alCerrar: () => void }) {
  const [cred, setCred] = useState<Credencial>({});
  const [verificado, setVerificado] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [obs, setObs] = useState('');
  const m = usePost(`/solicitudes/${id}/loto/autoverificar`, alListo);
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={`Autorizar sin prevencionista · ${loto.codigo}`} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ credencial: cred, motivo, bloqueos_verificados: verificado, observaciones: obs || null }); }}>
        <div className="alerta error">No hay prevencionista activo en la planta. Usted asume la verificación de los bloqueos: el permiso quedará marcado como <b>autoverificado</b> y prevención lo revisará después.</div>
        <p>Candados declarados: <b>{loto.candados}</b>. Llaves en la caja de bloqueo departamental.</p>
        <Errores error={m.error} campos={['credencial', 'motivo', 'bloqueos_verificados']} />
        <div className="campo"><label htmlFor="av-mot">Motivo *</label>
          <input id="av-mot" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} placeholder="Ej.: turno de noche, sin prevencionista en planta" />
          {e.motivo && <span className="error">{e.motivo}</span>}</div>
        <label className="casilla"><input type="checkbox" checked={verificado} onChange={(x) => setVerificado(x.target.checked)} required />
          Verifiqué personalmente que todas las energías están bloqueadas con candado y probé que el equipo no arranca</label>
        {e.bloqueos_verificados && <span className="error">{e.bloqueos_verificados}</span>}
        <div className="campo"><label htmlFor="av-obs">Observaciones</label><textarea id="av-obs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <p style={{ fontSize: '0.85rem' }}>Autoriza como <b>{nombre}</b>.</p>
        <button className="btn peligro" type="submit" disabled={m.isPending}>Autorizar el trabajo</button>
      </form>
    </Modal>
  );
}

interface RepuestoCat { id: string; codigo: string; nombre: string; unidad: string }
interface FilaRepuesto { repuesto_id: string; descripcion: string; cantidad: string; unidad: string }

function DialogoFinalizar({ s, principal, lotoFirmado, alListo, alCerrar }: { s: DatosAtencion; principal: boolean; lotoFirmado: boolean; alListo: (entregada: boolean, advertencia?: string) => void; alCerrar: () => void }) {
  const cat = useQuery({ queryKey: ['repuestos'], queryFn: () => api.get<RepuestoCat[]>('/repuestos') });
  const [f, setF] = useState({ diagnostico: '', causa: '', trabajo_realizado: '', observaciones: '', estado_final: 'REPARADA' });
  const [reps, setReps] = useState<FilaRepuesto[]>([]);
  const [fotos, setFotos] = useState<File[]>([]);
  const [retiro, setRetiro] = useState(false);
  const [entregar, setEntregar] = useState(true);
  const [cred, setCred] = useState<Credencial>({});
  const m = useMutation({
    mutationFn: async () => {
      const ids: string[] = [];
      for (const foto of fotos) {
        const fd = new FormData(); fd.append('archivo', foto);
        const r = await fetch('/api/archivos', { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'X-SIGI': '1' } });
        const j = await r.json();
        if (!r.ok) throw new ErrorApi(r.status, j.error?.codigo ?? 'ERROR', j.error?.mensaje ?? 'No se pudo subir la fotografía');
        ids.push(j.id);
      }
      return api.post<{ advertencia?: string }>(`/solicitudes/${s.id}/finalizar`, {
        credencial: cred, ...f, observaciones: f.observaciones || null, fotos: ids,
        repuestos: reps.map((r) => ({ repuesto_id: r.repuesto_id || null, descripcion: r.descripcion || undefined, cantidad: r.cantidad, unidad: r.unidad || undefined })),
        retiro_candados: lotoFirmado ? retiro : undefined,
        entregar: principal && entregar,
      });
    },
    onSuccess: (r) => alListo(principal && entregar && !r.advertencia, r.advertencia),
  });
  const e = erroresDeCampo(m.error);
  const campo = (k: 'diagnostico' | 'causa' | 'trabajo_realizado', etiqueta: string) => (
    <div className="campo"><label htmlFor={`fin-${k}`}>{etiqueta} *</label>
      <textarea id={`fin-${k}`} required minLength={3} value={f[k]} onChange={(x) => setF({ ...f, [k]: x.target.value })} />
      {e[k] && <span className="error">{e[k]}</span>}</div>
  );
  const enviar = (ev: FormEvent) => { ev.preventDefault(); m.mutate(); };
  return (
    <Modal titulo={principal ? 'Trabajo finalizado' : 'Finalizar mi parte (apoyo)'} alCerrar={alCerrar}>
      <form onSubmit={enviar}>
        <Errores error={m.error} campos={['diagnostico', 'causa', 'trabajo_realizado', 'credencial', 'retiro_candados']} />
        {campo('diagnostico', 'Diagnóstico')}
        {campo('causa', 'Causa')}
        {campo('trabajo_realizado', 'Trabajo realizado')}
        <div className="campo"><label>Repuestos utilizados</label>
          {reps.map((r, i) => (
            <div key={i} className="acciones" style={{ marginBottom: 6 }}>
              <select value={r.repuesto_id} aria-label="Repuesto" onChange={(x) => setReps(reps.map((y, j) => (j === i ? { ...y, repuesto_id: x.target.value } : y)))} style={{ flex: 2 }}>
                <option value="">Otro (describir)</option>
                {cat.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre} ({c.codigo})</option>)}
              </select>
              {!r.repuesto_id && <input placeholder="Descripción" aria-label="Descripción" value={r.descripcion} onChange={(x) => setReps(reps.map((y, j) => (j === i ? { ...y, descripcion: x.target.value } : y)))} style={{ flex: 2 }} />}
              <input type="number" min="0.001" step="any" aria-label="Cantidad" value={r.cantidad} onChange={(x) => setReps(reps.map((y, j) => (j === i ? { ...y, cantidad: x.target.value } : y)))} style={{ width: 90 }} />
              <button type="button" className="btn secundario chico" onClick={() => setReps(reps.filter((_y, j) => j !== i))}>Quitar</button>
            </div>
          ))}
          <button type="button" className="btn secundario chico" onClick={() => setReps([...reps, { repuesto_id: '', descripcion: '', cantidad: '1', unidad: '' }])}>Agregar repuesto</button>
        </div>
        <div className="campo"><label htmlFor="fin-ef">Estado final *</label>
          <select id="fin-ef" value={f.estado_final} onChange={(x) => setF({ ...f, estado_final: x.target.value })}>
            {ESTADOS_FINALES.map((x) => <option key={x} value={x}>{NOMBRES_ESTADO_FINAL[x]}</option>)}
          </select></div>
        <div className="campo"><label htmlFor="fin-obs">Observaciones</label><textarea id="fin-obs" value={f.observaciones} onChange={(x) => setF({ ...f, observaciones: x.target.value })} /></div>
        <div className="campo"><label htmlFor="fin-fotos">Fotografías (opcional, hasta 10)</label>
          <input id="fin-fotos" type="file" multiple accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(x) => setFotos(Array.from(x.target.files ?? []).slice(0, 10))} /></div>
        {lotoFirmado && (
          <>
            <label className="casilla"><input type="checkbox" checked={retiro} onChange={(x) => setRetiro(x.target.checked)} required />
              Retiré mis candados según el procedimiento LOTO (cada persona retira solo su propio candado)</label>
            {e.retiro_candados && <span className="error">{e.retiro_candados}</span>}
          </>
        )}
        {principal && (
          <label className="casilla"><input type="checkbox" checked={entregar} onChange={(x) => setEntregar(x.target.checked)} />
            Entregar la máquina a producción ahora (producción confirma la puesta en marcha)</label>
        )}
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>Su clave o PIN confirma que usted terminó el trabajo. La producción se reanuda cuando producción confirma la puesta en marcha.</p>
        <button className="btn exito" type="submit" disabled={m.isPending}>{m.isPending ? 'Guardando…' : 'Confirmar trabajo finalizado'}</button>
      </form>
    </Modal>
  );
}

function DialogoEntregar({ id, alListo, alCerrar }: { id: string; alListo: () => void; alCerrar: () => void }) {
  const [cred, setCred] = useState<Credencial>({});
  const [obs, setObs] = useState('');
  const m = usePost(`/solicitudes/${id}/entregar`, alListo);
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Entregar a producción" alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ credencial: cred, observaciones: obs || null }); }}>
        <p>Producción recibirá el aviso para confirmar la puesta en marcha.</p>
        <Errores error={m.error} campos={['credencial']} />
        <div className="campo"><label htmlFor="eobs">Observaciones para producción</label><textarea id="eobs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>Entregar</button>
      </form>
    </Modal>
  );
}

export function DialogoPuesta({ id, alListo, alCerrar }: { id: string; alListo: (detencion: string | null) => void; alCerrar: () => void }) {
  const [obs, setObs] = useState('');
  const m = usePost<{ detencion_cerrada: string | null }>(`/solicitudes/${id}/puesta-en-marcha`, (r) => alListo(r.detencion_cerrada));
  return (
    <Modal titulo="Confirmar puesta en marcha" alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate({ observaciones: obs || null }); }}>
        <p>Confirme solo cuando la máquina esté produciendo. Se cierra la solicitud y, si no hay otra solicitud abierta en la máquina, termina la detención.</p>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="pobs">Observaciones</label><textarea id="pobs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <button className="btn exito" type="submit" disabled={m.isPending}>Confirmar puesta en marcha</button>
      </form>
    </Modal>
  );
}

/** Pasos del permiso LOTO de un trabajo, con responsables y horas del servidor. */
export function PasosLoto({ p }: { p: PermisoLoto }) {
  const paso = (ok: boolean, texto: ReactNode) => <div className="paso-loto"><span className={ok ? 'marca-ok' : 'marca-no'}>{ok ? '✓' : '○'}</span><span>{texto}</span></div>;
  return (
    <div style={{ marginBottom: 10 }}>
      <b>{p.codigo}</b>
      {paso(true, <>Bloqueos iniciados por {p.tecnico} · {fechaHora(p.iniciado_en)}{p.observaciones_tecnico ? ` · ${p.observaciones_tecnico}` : ''}</>)}
      {paso(!!p.en_camino_en, p.en_camino_en ? <>Prevención en camino: {p.en_camino_por} · {fechaHora(p.en_camino_en)}</> : 'Prevención aún no confirma que va en camino')}
      {p.rechazado_en && !p.terminado_en && paso(false, <>Corrección pedida por prevención: {p.motivo_rechazo} · {fechaHora(p.rechazado_en)}</>)}
      {paso(!!p.terminado_en, p.terminado_en ? <>Bloqueos terminados · candados {p.candados} · llaves en caja departamental{p.caja_departamental ? ` ${p.caja_departamental}` : ''} · {fechaHora(p.terminado_en)}</> : 'Bloqueos en curso')}
      {p.modo === 'AUTOVERIFICADO'
        ? <>
            {paso(true, <><span className="estado amarillo">Autoverificado sin prevencionista</span> por {p.firmado_por} · {fechaHora(p.firmado_en)} · motivo: {p.motivo_autoverificacion}{p.observaciones_prevencion ? ` · ${p.observaciones_prevencion}` : ''}</>)}
            {paso(!!p.revisado_en, p.revisado_en
              ? <>Revisado por prevención: {p.revision_resultado === 'CONFORME' ? 'conforme' : 'con observaciones'} · {fechaHora(p.revisado_en)}{p.revision_observaciones ? ` · ${p.revision_observaciones}` : ''}</>
              : 'Pendiente de revisión por prevención')}
          </>
        : paso(!!p.firmado_en, p.firmado_en ? <>Firmado por {p.firmado_por} · {fechaHora(p.firmado_en)}{p.observaciones_prevencion ? ` · ${p.observaciones_prevencion}` : ''}</> : 'Pendiente de firma de prevención')}
      {paso(!!p.retiro_declarado_en, p.retiro_declarado_en ? <>Retiro de candados declarado · {fechaHora(p.retiro_declarado_en)}</> : 'Retiro de candados pendiente (al finalizar)')}
      <PanelCandados permisoId={p.id} />
    </div>
  );
}

interface Candidato { id: string; nombres: string; apellidos: string; especialidad: string | null; turnos: string | null; en_turno: boolean; disponible: boolean; especialidad_requerida: boolean;
  trabajo: { codigo: string; maquina: string }[] }

/** Supervisión (etapa 4): asignar o reasignar el técnico responsable de una solicitud. */
export function DialogoAsignarTecnico({ id, reasignar, alListo, alCerrar }: { id: string; reasignar: boolean; alListo: () => void; alCerrar: () => void }) {
  const cand = useQuery({ queryKey: ['candidatos', id], queryFn: () => api.get<Candidato[]>(`/solicitudes/${id}/candidatos`) });
  const [tec, setTec] = useState(''); const [motivo, setMotivo] = useState('');
  const m = useMutation({ mutationFn: () => api.post(`/solicitudes/${id}/asignar`, { tecnico_id: tec, motivo: motivo || undefined }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={reasignar ? 'Reasignar técnico' : 'Asignar técnico'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        {cand.isLoading ? <p>Cargando técnicos…</p> : (
          <div className="campo"><label>Técnico *</label>
            {cand.data?.length === 0 && <p className="vacio">No hay técnicos con alcance sobre esta máquina.</p>}
            {cand.data?.map((t) => (
              <label key={t.id} className="casilla">
                <input type="radio" name="tec" value={t.id} checked={tec === t.id} onChange={() => setTec(t.id)} />
                <span><b>{t.nombres} {t.apellidos}</b> · {t.especialidad ?? 'sin especialidad'}{t.turnos ? ` · ${t.turnos}` : ''}{' '}
                  <span className={`estado ${t.disponible ? 'verde' : t.en_turno ? 'amarillo' : 'gris'}`}>{t.disponible ? 'Disponible' : t.en_turno ? `Ocupado (${t.trabajo.map((w) => w.maquina).join(', ')})` : 'Fuera de turno'}</span>
                  {!t.especialidad_requerida && <span className="estado gris" style={{ marginLeft: 4 }}>Otra especialidad</span>}</span>
              </label>
            ))}
            {e.tecnico_id && <span className="error">{e.tecnico_id}</span>}
          </div>
        )}
        <div className="campo"><label htmlFor="as-mot">Motivo{reasignar ? ' *' : ' (opcional)'}</label><textarea id="as-mot" required={reasignar} minLength={reasignar ? 3 : undefined} value={motivo} onChange={(x) => setMotivo(x.target.value)} />{e.motivo && <span className="error">{e.motivo}</span>}</div>
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>El técnico recibe una alerta que se repite hasta que la reconoce. Queda registrado quién asignó.</p>
        <button className="btn" type="submit" disabled={m.isPending || !tec}>{reasignar ? 'Reasignar' : 'Asignar'}</button>
      </form>
    </Modal>
  );
}

/** Supervisión (etapa 4): priorizar una solicitud con motivo. */
export function DialogoPrioridad({ id, actual, alListo, alCerrar }: { id: string; actual: string; alListo: () => void; alCerrar: () => void }) {
  const [p, setP] = useState(actual); const [motivo, setMotivo] = useState('');
  const m = useMutation({ mutationFn: () => api.post(`/solicitudes/${id}/prioridad`, { prioridad: p, motivo }), onSuccess: alListo });
  return (
    <Modal titulo="Cambiar prioridad" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="pr-p">Prioridad *</label>
          <select id="pr-p" value={p} onChange={(x) => setP(x.target.value)}>{Object.entries(NOMBRES_PRIORIDAD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="campo"><label htmlFor="pr-m">Motivo *</label><textarea id="pr-m" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} /></div>
        <button className="btn" type="submit" disabled={m.isPending || p === actual}>Guardar</button>
      </form>
    </Modal>
  );
}
