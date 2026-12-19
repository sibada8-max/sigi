import { CamposVerificador, metodologiaCuerpo, metodologiaVacia } from '../components/VerificadorLoto';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_FRECUENCIA, NOMBRES_ENERGIA } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { PermisosDelTrabajo } from './PermisosTrabajo';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';
import { CampoCredencial, type Credencial } from '../components/Credencial';
import { PasosLoto, type PermisoLoto } from './Atencion';

export const NOMBRES_ESTADO_ORDEN: Record<string, string> = {
  PROGRAMADA: 'Programada', ESPERA_BLOQUEO: 'Esperando LOTO', EN_EJECUCION: 'En ejecución', EJECUTADA: 'Ejecutada', INCUMPLIDA: 'Incumplida', ANULADA: 'Anulada',
};
export interface FilaOrden {
  trabajo_contratista: { id: string; codigo: string; estado: string; empresa: string } | null;
  id: string; codigo: string; tipo: string; titulo: string; descripcion: string | null; estado: string; fecha_programada: string; duracion_estimada_min: number;
  requiere_loto: boolean; plan_id: string | null; maquina_id: string; responsable_id: string | null; especialidad_id: string | null; maquina: string; area: string; nave: string;
  especialidad: string | null; plan_codigo: string | null; frecuencia: string | null; responsable: string | null; dias: number; loto: string | null;
  iniciada_en: string | null; ejecutada_en: string | null; motivo_cierre: string | null; reprogramada_desde: string | null;
  equipo?: string | null; ejecutores?: string | null; hora_inicio?: string | null; hora_fin?: string | null;
  ejecutores_nombres?: string | null; matriz_familia_id?: string | null; procedimiento_familia_id?: string | null;
}
export interface PeligroMatriz { id: string; orden: number; peligro: string; riesgo: string; probabilidad: number; consecuencia: number; nivel: number; controles: string; medidas_preventivas: string | null; responsable: string | null }
/** Nivel de riesgo (probabilidad × consecuencia, 1 a 25): bajo, medio, alto o crítico. */
export function NivelRiesgo({ nivel }: { nivel: number }) {
  const [clase, texto] = nivel >= 15 ? ['rojo', 'Crítico'] : nivel >= 10 ? ['rojo', 'Alto'] : nivel >= 5 ? ['amarillo', 'Medio'] : ['verde', 'Bajo'];
  return <span className={`estado ${clase}`}>{nivel} · {texto}</span>;
}
export function TablaPeligros({ peligros }: { peligros: PeligroMatriz[] }) {
  return (
    <div className="tabla-caja"><table>
      <thead><tr><th>Peligro</th><th>Riesgo</th><th>Nivel</th><th>Controles</th><th>Medidas preventivas</th></tr></thead>
      <tbody>{peligros.map((p) => <tr key={p.id}><td>{p.peligro}</td><td>{p.riesgo}</td><td><NivelRiesgo nivel={p.nivel} /></td><td>{p.controles}</td><td>{p.medidas_preventivas ?? '—'}{p.responsable ? ` · ${p.responsable}` : ''}</td></tr>)}</tbody>
    </table></div>
  );
}
interface DetalleOrden extends Omit<FilaOrden, 'loto'> {
  trabajo_realizado: string | null; observaciones: string | null; contador_valor: string | null; iniciada_por: string | null; ejecutada_por: string | null;
  creada_en: string; loto: PermisoOrden[]; soy_responsable: boolean; soy_ejecutor: boolean; inicio_loto_mio: boolean; soy_tecnico_turno: boolean; mi_candado_activo: boolean;
  ejecutores_lista: { id: string; nombre: string }[];
  matriz: { id: string; codigo: string; version: number; titulo: string; actividad: string | null; estado: string; peligros: PeligroMatriz[] } | null;
  procedimiento: { id: string; codigo: string; version: number; nombre_actividad: string; estado: string; epp: string | null; secuencia: string[];
    condiciones_seguridad: string | null; archivo_id: string | null; archivo_nombre: string | null } | null;
  tarea: { exige_loto: boolean; energias: string[]; puntos: { id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string }[];
    tipos_permiso: { id: string; nombre: string; exige_loto: boolean; permiso: { id: string; codigo: string; estado: string; vigente: boolean } | null }[] } | null;
  documentos_maquina: { matrices: { id: string; codigo: string; titulo: string }[]; procedimientos: { id: string; codigo: string; titulo: string }[] };
  plan: { id: string; codigo: string; frecuencia: string; intervalo: number; procedimiento_id: string | null; procedimiento_nombre: string | null } | null;
  repuestos: { id: string; descripcion: string; cantidad: string; unidad: string }[];
  eventos: { id: string; tipo: string; ocurrido_en: string; observaciones: string | null; usuario: string | null }[];
  bloqueo_pedido: BloqueoPedido | null;
}
type Esp = 'ELEC' | 'MEC';
interface BloqueoPedido {
  quien: string | null; empresa: string | null; pedido_en: string | null; contratista_codigo: string | null; personas: number | null; ubicacion: string | null;
  origen: 'PROCEDIMIENTO' | 'TECNICO'; mi_especialidad: Esp | null; solo_bloqueo: boolean; puede_registrar: boolean; caja_departamental: string | null;
  puntos: { id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string; especialidad: Esp; obligatorio: boolean; candado: string | null; registrado_por: string | null; parte: string | null; de_la_parte: boolean }[];
  partes: string[];
  registros: { especialidad: Esp; candados: string; registrado_en: string; tecnico: string; equipos: { equipo: string; candado: string }[]; pide_otra: boolean }[];
}
const NOMBRE_ESP: Record<Esp, string> = { ELEC: 'eléctrico', MEC: 'mecánico' };
interface PermisoOrden extends Omit<PermisoLoto, 'tecnico' | 'firmado_por' | 'en_camino_por'> { iniciado_por: string; tecnico: string; firmado_por_nombre: string | null; en_camino_por_nombre: string | null }

/** Marca de estado de la orden, con atraso visible. */
export function EstadoOrden({ o }: { o: Pick<FilaOrden, 'estado' | 'dias'> }) {
  const atrasada = ['PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION'].includes(o.estado) && o.dias < 0;
  const clase = o.estado === 'EJECUTADA' ? 'verde' : o.estado === 'INCUMPLIDA' || atrasada ? 'rojo' : o.estado === 'ANULADA' ? 'gris' : 'amarillo';
  return <span className={`estado ${clase}`}>{NOMBRES_ESTADO_ORDEN[o.estado] ?? o.estado}{atrasada ? ` · ${-o.dias} día(s) de atraso` : ''}</span>;
}

export const textoFrecuencia = (f: string | null, intervalo?: number) => {
  if (!f) return 'Orden puntual';
  const n = NOMBRES_FRECUENCIA[f as keyof typeof NOMBRES_FRECUENCIA] ?? f;
  if (f === 'HORAS') return `Cada ${intervalo ?? ''} horas de funcionamiento`;
  if (f === 'CICLOS') return `Cada ${intervalo ?? ''} ciclos`;
  return intervalo && intervalo > 1 ? `${n} (cada ${intervalo})` : n;
};

/** Diálogo con motivo obligatorio (incumplir, anular, pedir corrección de bloqueos). */
function DialogoMotivo({ titulo, ayuda, ruta, alListo, alCerrar }: { titulo: string; ayuda?: string; ruta: string; alListo: () => void; alCerrar: () => void }) {
  const [motivo, setMotivo] = useState('');
  const m = useMutation({ mutationFn: () => api.post(ruta, { motivo }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate(); }}>
        {ayuda && <p>{ayuda}</p>}
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="mot">Motivo *</label>
          <textarea id="mot" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} />{e.motivo && <span className="error">{e.motivo}</span>}</div>
        <button className="btn" type="submit" disabled={m.isPending}>Confirmar</button>
      </form>
    </Modal>
  );
}

export function SelectorTecnico({ maquinaId, valor, alCambiar, id = 'tec', vacio = 'Sin responsable (técnicos de la especialidad)' }: { maquinaId: string; valor: string; alCambiar: (v: string) => void; id?: string; vacio?: string }) {
  const q = useQuery({ queryKey: ['tecnicos-maquina', maquinaId], queryFn: () => api.get<{ id: string; nombres: string; apellidos: string; especialidad: string | null; turnos: string | null }[]>(`/maquinas/${maquinaId}/tecnicos`), enabled: !!maquinaId });
  return (
    <select id={id} value={valor} onChange={(x) => alCambiar(x.target.value)}>
      <option value="">{vacio}</option>
      {q.data?.map((t) => <option key={t.id} value={t.id}>{t.nombres} {t.apellidos}{t.especialidad ? ` · ${t.especialidad}` : ''}{t.turnos ? ` · ${t.turnos}` : ''}</option>)}
    </select>
  );
}

type Dialogo = null | 'terminar' | 'loto-iniciar' | 'loto-comenzar' | 'loto-candados' | 'loto-terminar' | 'loto-firmar' | 'loto-rechazar' | 'reprogramar' | 'incumplir' | 'anular' | 'asignar' | 'ejecutores' | 'documentos';

/** Detalle de una orden de trabajo: ejecución con LOTO completo, cierre con clave y gestión (reprogramar, incumplir, anular, asignar). */
export function DetalleOrden() {
  const { id } = useParams();
  const { puede, yo } = useSesion();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['orden', id], queryFn: () => api.get<DetalleOrden>(`/ordenes/${id}`), refetchInterval: 20_000 });
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const refrescar = () => { for (const k of ['orden', 'ordenes', 'panel-tecnico', 'planes', 'loto-pendientes', 'programa']) void qc.invalidateQueries({ queryKey: [k] }); };
  const simple = useMutation({ mutationFn: ({ ruta }: { ruta: string; ok: string }) => api.post(`/ordenes/${id}/${ruta}`), onSuccess: (_d, v) => { setAviso(v.ok); refrescar(); } });
  const hecho = (t: string) => { setDialogo(null); setAviso(t); refrescar(); };
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const o = q.data!;
  const loto = o.loto.find((p) => !p.retiro_declarado_en) ?? null;
  const ejecutor = puede('orden.ejecutar');
  const gestor = puede('preventivo.gestionar');
  const botones: ReactNode[] = [];
  const b = (k: string, t: string, f: () => void, c = 'btn') => botones.push(<button key={k} className={c} disabled={simple.isPending} onClick={() => { setAviso(null); f(); }}>{t}</button>);
  // Trabajo de contratista: lo inicia y finaliza la empresa desde el portal; la planta mantiene el LOTO y la autorización.
  const contratista = o.tipo === 'CONTRATISTA';
  if (ejecutor && o.estado === 'PROGRAMADA' && !loto && !contratista) {
    if (o.requiere_loto) b('lini', o.soy_tecnico_turno ? 'Comenzar bloqueos LOTO' : 'Pedir bloqueo LOTO a técnicos de turno', () => setDialogo('loto-iniciar'), 'btn peligro grande');
    else {
      b('ini', 'Iniciar trabajo', () => simple.mutate({ ruta: 'iniciar', ok: 'Trabajo iniciado.' }), 'btn exito grande');
      if (puede('loto.ejecutar')) b('lini', o.soy_tecnico_turno ? 'Comenzar bloqueos LOTO (intervendré el equipo)' : 'Pedir bloqueo LOTO (intervendré el equipo)', () => setDialogo('loto-iniciar'), 'btn peligro');
    }
  }
  // Bloqueo pedido por la contratista (v0.16.0): el técnico de turno comienza (avisa a prevención) y registra solo sus candados.
  const bp = o.bloqueo_pedido;
  if (contratista && bp && o.soy_tecnico_turno && puede('loto.ejecutar') && o.estado === 'PROGRAMADA' && !loto) b('lini', 'Comenzar bloqueos', () => setDialogo('loto-comenzar'), 'btn peligro grande');
  if (bp?.puede_registrar) b('lcand', 'Registrar mis candados', () => setDialogo('loto-candados'), 'btn peligro grande');
  // Los bloqueos los hace y declara el técnico eléctrico o mecánico de turno (decisión de planta). Si además ejecuta el trabajo, formulario completo.
  if (o.soy_tecnico_turno && loto && !loto.firmado_en && !loto.terminado_en && !bp?.solo_bloqueo) b('lter', 'Terminé los bloqueos', () => setDialogo('loto-terminar'), 'btn peligro');
  if (ejecutor && o.estado === 'EN_EJECUCION' && !contratista) b('fin', 'Trabajo finalizado', () => setDialogo('terminar'), 'btn exito grande');
  if (puede('loto.autorizar') && loto && !loto.firmado_en) {
    if (!loto.en_camino_en) b('pcam', 'Voy en camino (prevención)', () => simple.mutate({ ruta: 'loto/en-camino', ok: 'Registrado: prevención en camino.' }));
    if (loto.terminado_en) {
      b('firm', 'Firmar permiso LOTO', () => setDialogo('loto-firmar'), 'btn exito');
      b('pcorr', 'Pedir corrección de bloqueos', () => setDialogo('loto-rechazar'), 'btn secundario');
    }
  }
  if (gestor && o.estado === 'PROGRAMADA' && !contratista) {
    b('asig', o.responsable ? 'Cambiar responsable' : 'Asignar responsable', () => setDialogo('asignar'), 'btn secundario');
    b('ejec', 'Ejecutores', () => setDialogo('ejecutores'), 'btn secundario');
    b('docs', 'Matriz y procedimiento', () => setDialogo('documentos'), 'btn secundario');
    b('rep', 'Reprogramar', () => setDialogo('reprogramar'), 'btn secundario');
    b('inc', 'Registrar incumplimiento', () => setDialogo('incumplir'), 'btn secundario');
    b('anu', 'Anular', () => setDialogo('anular'), 'btn secundario');
  }
  const paso = contratista && bp && o.estado === 'PROGRAMADA' && !loto && o.soy_tecnico_turno ? 'presione "Comenzar bloqueos" (se avisa a prevención) y bloquee los equipos indicados.'
    : contratista && o.estado !== 'ESPERA_BLOQUEO' ? null : o.estado === 'PROGRAMADA' ? (o.requiere_loto ? 'esta orden interviene el equipo: comience los bloqueos LOTO; prevención debe revisar y firmar antes de iniciar.' : 'cuando comience, presione "Iniciar trabajo".')
    : o.estado === 'ESPERA_BLOQUEO' ? (!loto?.terminado_en
      ? (bp?.solo_bloqueo ? (bp.puede_registrar ? 'instale los candados en los equipos de su especialidad, verifique energía cero, deje las llaves en la caja y registre los números de candado.' : 'su parte está registrada; falta la otra especialidad o la revisión de prevención.')
        : o.soy_tecnico_turno ? 'bloquee los puntos de su especialidad (eléctrico o mecánico de turno), deje las llaves en la caja y declare los bloqueos.' : 'los técnicos de turno están bloqueando la máquina. Cuando terminen, ponga su candado personal en la caja.')
      : contratista ? 'el personal contratista registra su candado personal y el supervisor el suyo; luego prevención revisa los bloqueos en terreno, autoriza el permiso y firma.'
      : 'cada ejecutor pone su candado personal en la caja y el supervisor el suyo; luego prevención revisa y firma.')
    : o.estado === 'EN_EJECUCION' ? 'al terminar, presione "Trabajo finalizado" y confirme con su clave.' : null;
  return (
    <div>
      <div className="cabecera">
        <div><h1 style={{ marginBottom: 2 }}>Orden {o.codigo}</h1><div>{o.titulo}</div></div>
        <EstadoOrden o={o} />
      </div>
      <div className={`panel-accion ${o.estado === 'ESPERA_BLOQUEO' ? 'loto' : ''}`}>
        <h2 style={{ marginTop: 0 }}>Acciones</h2>
        {aviso && <div className="alerta ok">{aviso}</div>}
        <MensajeError error={simple.error} />
        {o.trabajo_contratista && <div className="alerta aviso">Trabajo de la empresa contratista {o.trabajo_contratista.empresa} (<Link to={`/app/contratistas/trabajos/${o.trabajo_contratista.id}`}>{o.trabajo_contratista.codigo}</Link>): lo inicia y lo finaliza la empresa desde el portal de contratistas, con la autorización de prevención.</div>}
        {bp && <BloqueoPedidoTarjeta bp={bp} titulo={o.titulo} codigo={o.codigo} maquina={o.maquina} />}
        {paso && <p style={{ margin: '0 0 8px' }}><b>Siguiente paso:</b> {paso}</p>}
        {botones.length ? <div className="acciones">{botones}</div> : <p style={{ color: 'var(--gris-3)', margin: 0 }}>No hay acciones disponibles para usted en este estado.</p>}
      </div>
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Trabajo</h2>
          <p><b>Máquina:</b> <Link to={`/app/maquinas/${o.maquina_id}`}>{o.maquina}</Link> ({o.nave} · {o.area}){o.equipo ? ` · ${o.equipo}` : ''}</p>
          <p><b>Fecha programada:</b> {o.fecha_programada}{o.hora_inicio ? ` · ${o.hora_inicio}–${o.hora_fin ?? ''}` : ''} · {o.duracion_estimada_min} min estimados</p>
          <p><b>Responsable:</b> {o.responsable ?? 'Sin asignar'}{o.especialidad ? ` · ${o.especialidad}` : ''}{o.ejecutores ? ` · Programa: ${o.ejecutores}` : ''}</p>
          {o.ejecutores_lista.length > 0 && <p><b>Ejecutores:</b> {o.ejecutores_lista.map((e) => e.nombre).join(', ')}</p>}
          <p><b>LOTO:</b> {o.requiere_loto ? 'Obligatorio (procedimiento completo con firma de prevención)' : 'No requerido por el plan'}</p>
          {o.plan && <p><b>Plan:</b> {o.plan.codigo} · {textoFrecuencia(o.plan.frecuencia, o.plan.intervalo)}
            {o.plan.procedimiento_id && <> · <a href={`/api/archivos/${o.plan.procedimiento_id}`} target="_blank" rel="noreferrer">Procedimiento: {o.plan.procedimiento_nombre}</a></>}</p>}
          {o.descripcion && <p style={{ whiteSpace: 'pre-wrap' }}>{o.descripcion}</p>}
          {o.motivo_cierre && <div className="alerta aviso">{o.motivo_cierre}</div>}
          {o.reprogramada_desde && <p style={{ fontSize: '0.85rem' }}>Reprogramada desde <Link to={`/app/ordenes/${o.reprogramada_desde}`}>la orden anterior</Link>.</p>}
        </div>
        <div className="tarjeta">
          <h2>Ejecución</h2>
          <p>Inicio: {fechaHora(o.iniciada_en)} · Término: {fechaHora(o.ejecutada_en)}</p>
          {o.trabajo_realizado && <p><b>Trabajo realizado:</b> {o.trabajo_realizado}</p>}
          {o.observaciones && <p><b>Observaciones:</b> {o.observaciones}</p>}
          {o.contador_valor && <p><b>Lectura al terminar:</b> {o.contador_valor}</p>}
          {o.repuestos.length > 0 && <><b>Repuestos</b><ul>{o.repuestos.map((r) => <li key={r.id}>{r.descripcion}: {Number(r.cantidad)} {r.unidad}</li>)}</ul></>}
        </div>
      </div>
      <SeguridadOrden o={o} />
      <PermisosDelTrabajo ordenId={o.id} maquinaId={o.maquina_id} puedeSolicitar={!contratista && !bp?.solo_bloqueo} />
      {o.loto.length > 0 && (
        <div className="tarjeta"><h2>Permiso LOTO</h2>
          {o.loto.map((p) => <PasosLoto key={p.id} p={{ ...p, tecnico: p.tecnico, firmado_por: p.firmado_por_nombre, en_camino_por: p.en_camino_por_nombre, autoverificacion_disponible: false } as PermisoLoto} />)}
        </div>
      )}
      <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
        <thead><tr><th>Fecha y hora</th><th>Evento</th><th>Responsable</th><th>Observaciones</th></tr></thead>
        <tbody>{o.eventos.map((e) => <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td><td>{e.usuario ?? 'SIGI'}</td><td>{e.observaciones ?? '—'}</td></tr>)}</tbody>
      </table></div>

      {dialogo === 'terminar' && <DialogoTerminar o={o} lotoFirmado={!!loto?.firmado_en && o.mi_candado_activo} alListo={(sig, adv) => hecho(`Orden ejecutada.${sig ? ' Se generó la siguiente orden del plan.' : ''}${adv ? ` ${adv}` : ''}`)} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-iniciar' && <DialogoSimple titulo={o.soy_tecnico_turno ? 'Comenzar bloqueos LOTO' : 'Pedir bloqueo LOTO'} ruta={`/ordenes/${id}/loto/iniciar`} campo={{ id: 'lobs', etiqueta: 'Equipos a bloquear (opcional)', clave: 'observaciones' }}
        ayuda="Se avisa al técnico eléctrico y al mecánico de turno (bloquean según la energía de cada punto) y a prevención para que vaya a revisar. El trabajo no puede iniciar hasta que el prevencionista firme."
        alListo={() => hecho('Bloqueo LOTO pedido: se avisó a los técnicos de turno y a prevención.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-comenzar' && <DialogoComenzar ruta={`/ordenes/${id}/loto/iniciar`} alListo={() => hecho('Bloqueos comenzados: se avisó a prevención. Al terminar, registre sus candados.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-candados' && bp && <DialogoCandadosBloqueo ruta={`/ordenes/${id}/loto/candados-bloqueo`} bp={bp}
        alListo={(r) => hecho(r.terminado ? 'Candados registrados: bloqueos terminados. Se avisó a prevención para que revise en terreno y autorice.' : `Candados registrados. Falta el técnico ${r.pendientes.map((x) => NOMBRE_ESP[x]).join(' y ')} de turno.`)}
        alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-terminar' && <DialogoBloqueos ruta={`/ordenes/${id}/loto/terminar`} caja={loto?.caja_departamental ?? null} alListo={() => hecho('Bloqueos terminados: se avisó a prevención y a los ejecutores para que pongan su candado personal.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-firmar' && <DialogoFirma ruta={`/ordenes/${id}/loto/firmar`} alListo={() => hecho('Permiso LOTO firmado: la orden quedó en ejecución.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'loto-rechazar' && <DialogoMotivo titulo="Pedir corrección de bloqueos" ruta={`/ordenes/${id}/loto/rechazar`} alListo={() => hecho('Corrección solicitada.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'incumplir' && <DialogoMotivo titulo="Registrar incumplimiento" ayuda="La orden queda incumplida y el plan continúa con el periodo siguiente." ruta={`/ordenes/${id}/incumplir`} alListo={() => hecho('Incumplimiento registrado.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'anular' && <DialogoMotivo titulo="Anular orden" ruta={`/ordenes/${id}/anular`} alListo={() => hecho('Orden anulada.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'reprogramar' && <DialogoReprogramar id={o.id} atrasada={o.dias < 0} alListo={() => hecho('Orden reprogramada.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'ejecutores' && <DialogoEjecutores o={o} alListo={() => hecho('Ejecutores actualizados; los nuevos fueron notificados.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'documentos' && <DialogoDocumentos o={o} alListo={() => hecho('Matriz y procedimiento actualizados.')} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'asignar' && <DialogoAsignar o={o} alListo={() => hecho('Responsable asignado y notificado.')} alCerrar={() => setDialogo(null)} />}
    </div>
  );
}

/** Lo que pidió la contratista (o el ejecutor de día): quién, para qué trabajo y qué equipos bloquear, con lo ya registrado. */
function BloqueoPedidoTarjeta({ bp, titulo, codigo, maquina }: { bp: BloqueoPedido; titulo: string; codigo: string; maquina: string }) {
  const proc = bp.origen === 'PROCEDIMIENTO';
  const grupos = (['ELEC', 'MEC'] as const).map((e) => ({ e, puntos: proc ? bp.puntos.filter((p) => p.especialidad === e) : bp.puntos.filter((p) => p.especialidad === e && (p.candado || p.de_la_parte)),
    reg: bp.registros.find((r) => r.especialidad === e) }))
    .filter((g) => g.puntos.length || g.reg);
  return (
    <div className="alerta aviso" style={{ marginBottom: 10 }}>
      <b>Bloqueo pedido{bp.quien ? ` por ${bp.quien}` : ''}</b>{bp.pedido_en ? ` · ${fechaHora(bp.pedido_en)}` : ''}
      <div>Trabajo: "{titulo}" ({codigo}{bp.contratista_codigo ? ` · ${bp.contratista_codigo}` : ''}) en {maquina}{bp.ubicacion ? ` · ${bp.ubicacion}` : ''}{bp.personas ? ` · ${bp.personas} persona(s)` : ''}</div>
      <div><b>Caja departamental de este trabajo:</b> {bp.caja_departamental ?? 'la indica el primer técnico que registra sus candados'}</div>
      {grupos.length > 0 ? grupos.map((g) => (
        <div key={g.e} style={{ marginTop: 6 }}>
          <b>Técnico {NOMBRE_ESP[g.e]} de turno{bp.mi_especialidad === g.e ? ' (usted)' : ''}:</b>{g.reg ? <> registrado por {g.reg.tecnico} ({fechaHora(g.reg.registrado_en)})</> : ' pendiente'}
          <ul style={{ margin: '2px 0 0' }}>{g.puntos.map((p) => <li key={p.id}><b className="mono">{p.codigo}</b> {p.descripcion}{p.ubicacion ? ` · ${p.ubicacion}` : ''}{p.dispositivo ? ` (${p.dispositivo})` : ''}
            {p.candado ? <span className="estado verde" style={{ marginLeft: 6 }}>Candado {p.candado}</span> : null}</li>)}</ul>
          {g.reg && g.reg.equipos.length > 0 && <ul style={{ margin: '2px 0 0' }}>{g.reg.equipos.map((x, i) => <li key={i}>{x.equipo} <span className="estado verde" style={{ marginLeft: 6 }}>Candado {x.candado}</span></li>)}</ul>}
          {g.reg?.pide_otra && <div>Pidió que también bloquee el técnico {NOMBRE_ESP[g.e === 'ELEC' ? 'MEC' : 'ELEC']} de turno.</div>}
        </div>
      )) : null}
      {proc ? <div style={{ marginTop: 6, fontSize: '0.9rem' }}>Un candado por cada equipo, según el procedimiento de prevención.</div>
        : <div style={{ marginTop: 6 }}><b>Sin procedimiento con los equipos a bloquear:</b> {bp.partes.length ? <>se interviene solo <b>{bp.partes.join(' y ')}</b>: se bloquean los puntos de esa parte{bp.puntos.some((p) => p.obligatorio) ? ' (obligatorios por la ficha de prevención)' : ''}, no la máquina entera. </> : null}El técnico de turno indica qué bloquea, con un candado por cada equipo, y prevención lo revisa en terreno al autorizar.</div>}
    </div>
  );
}

function DialogoComenzar({ ruta, alListo, alCerrar }: { ruta: string; alListo: () => void; alCerrar: () => void }) {
  const m = useMutation({ mutationFn: () => api.post(ruta, {}), onSuccess: alListo });
  return (
    <Modal titulo="Comenzar bloqueos" alCerrar={alCerrar}>
      <p>Se avisa a prevención que comenzó a bloquear, para que vaya en camino a revisar. Luego instale sus candados y regístrelos.</p>
      <MensajeError error={m.error} />
      <button className="btn peligro" disabled={m.isPending} onClick={() => m.mutate()}>Comenzar bloqueos</button>
    </Modal>
  );
}

/**
 * El técnico de turno que solo bloquea anota un número de candado por equipo. Con procedimiento, los equipos los indica
 * prevención; sin procedimiento, él indica qué bloqueó (puede marcar los de la ficha o agregar otros).
 */
function DialogoCandadosBloqueo({ ruta, bp, alListo, alCerrar }: { ruta: string; bp: BloqueoPedido; alListo: (r: { terminado: boolean; pendientes: Esp[] }) => void; alCerrar: () => void }) {
  const proc = bp.origen === 'PROCEDIMIENTO';
  const mios = bp.puntos.filter((p) => p.especialidad === bp.mi_especialidad);
  const otra: Esp = bp.mi_especialidad === 'ELEC' ? 'MEC' : 'ELEC';
  const [cand, setCand] = useState<Record<string, string>>(Object.fromEntries(mios.map((p) => [p.id, p.candado ?? ''])));
  const [equipos, setEquipos] = useState<{ equipo: string; candado: string }[]>(proc || mios.length ? [] : [{ equipo: '', candado: '' }]);
  const [otraEsp, setOtraEsp] = useState(false); const [ok, setOk] = useState(false); const [caja, setCaja] = useState(bp.caja_departamental ?? '');
  const m = useMutation({ mutationFn: () => api.post<{ terminado: boolean; pendientes: Esp[] }>(ruta, { puntos: mios.map((p) => ({ punto_id: p.id, candado: cand[p.id] ?? '' })),
    equipos, otra_especialidad: otraEsp, caja_departamental: caja || undefined, confirmado: ok }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Registrar mis candados" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <p style={{ marginTop: 0 }}>{proc ? 'Un candado por cada equipo que indica el procedimiento de prevención. Anote el número del candado que instaló en cada uno.'
          : 'No hay procedimiento con los equipos a bloquear: indique cada equipo que bloqueó y el número de su candado (un candado por equipo). Prevención lo revisará al autorizar.'}</p>
        {!proc && bp.partes.length > 0 && <div className="alerta info">Se interviene solo <b>{bp.partes.join(' y ')}</b>: bloquee esa parte, no la máquina entera. Las demás partes solo si también las afecta el trabajo.</div>}
        {mios.length > 0 && !proc && <b>Equipos de la ficha de la máquina (anote candado solo en los que bloqueó)</b>}
        {mios.map((p, i) => (
          <div key={p.id}>
            {!proc && bp.partes.length > 0 && !p.de_la_parte && (i === 0 || mios[i - 1]!.de_la_parte) && <b style={{ display: 'block', margin: '6px 0' }}>Otras partes de la máquina (solo si también las interviene)</b>}
            <div className="campo"><label htmlFor={`c-${p.id}`}>{p.codigo} {p.descripcion}{p.parte ? ` · ${p.parte}` : ''}{p.ubicacion ? ` · ${p.ubicacion}` : ''}{proc || p.obligatorio ? ' *' : ''}</label>
              <input id={`c-${p.id}`} inputMode="numeric" placeholder="N.º de candado" required={proc || p.obligatorio} value={cand[p.id] ?? ''} onChange={(x) => setCand({ ...cand, [p.id]: x.target.value })} /></div>
          </div>
        ))}
        {!proc && (
          <fieldset className="campo"><legend>{mios.length ? 'Otros equipos que bloqueó' : 'Equipos que bloqueó'}</legend>
            {equipos.map((q, i) => (
              <div key={i} className="rejilla-2" style={{ marginBottom: 6 }}>
                <input aria-label={`Equipo ${i + 1}`} placeholder="Equipo (ej.: bomba de pasta B-1)" value={q.equipo} onChange={(x) => setEquipos(equipos.map((y, j) => (j === i ? { ...y, equipo: x.target.value } : y)))} />
                <input aria-label={`Candado del equipo ${i + 1}`} inputMode="numeric" placeholder="N.º de candado" value={q.candado} onChange={(x) => setEquipos(equipos.map((y, j) => (j === i ? { ...y, candado: x.target.value } : y)))} />
              </div>
            ))}
            <button type="button" className="btn secundario" onClick={() => setEquipos([...equipos, { equipo: '', candado: '' }])}>Agregar equipo</button>
            {e.equipos && <span className="error">{e.equipos}</span>}
          </fieldset>
        )}
        {e.puntos && <span className="error">{e.puntos}</span>}
        {!proc && !bp.registros.some((r) => r.especialidad === otra) && (
          <label className="casilla"><input type="checkbox" checked={otraEsp} onChange={(x) => setOtraEsp(x.target.checked)} /> También debe bloquear el técnico {NOMBRE_ESP[otra]} de turno</label>
        )}
        <CampoCaja valor={caja} alCambiar={setCaja} error={e.caja_departamental} />
        <label className="casilla"><input type="checkbox" checked={ok} onChange={(x) => setOk(x.target.checked)} required /> Verifiqué energía cero y dejé las llaves en la caja de bloqueo departamental</label>
        <button className="btn peligro" type="submit" disabled={m.isPending || !ok}>Registrar candados</button>
      </form>
    </Modal>
  );
}

function DialogoSimple({ titulo, ruta, ayuda, campo, alListo, alCerrar }: { titulo: string; ruta: string; ayuda: string; campo: { id: string; etiqueta: string; clave: string }; alListo: () => void; alCerrar: () => void }) {
  const [v, setV] = useState('');
  const m = useMutation({ mutationFn: () => api.post(ruta, { [campo.clave]: v || null }), onSuccess: alListo });
  return (
    <Modal titulo={titulo} alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <p>{ayuda}</p><MensajeError error={m.error} />
        <div className="campo"><label htmlFor={campo.id}>{campo.etiqueta}</label><textarea id={campo.id} value={v} onChange={(x) => setV(x.target.value)} /></div>
        <button className="btn peligro" type="submit" disabled={m.isPending}>Confirmar</button>
      </form>
    </Modal>
  );
}

/** Caja de bloqueo departamental del trabajo (v0.17.0): cada trabajo de la carta Gantt usa la suya. */
function CampoCaja({ valor, alCambiar, error }: { valor: string; alCambiar: (v: string) => void; error?: string }) {
  return (
    <div className="campo"><label htmlFor="caja-dep">Caja departamental de este trabajo *</label>
      <input id="caja-dep" required maxLength={100} placeholder="Ej.: Caja 3 · tablero moldeadora" value={valor} onChange={(x) => alCambiar(x.target.value)} />
      {error && <span className="error">{error}</span>}
      <small style={{ color: 'var(--gris-3)' }}>Cada trabajo lleva su propio bloqueo y su propia caja: anote el número o la ubicación para que los ejecutores, el supervisor y prevención sepan dónde poner su candado.</small></div>
  );
}

function DialogoBloqueos({ ruta, caja: cajaInicial, alListo, alCerrar }: { ruta: string; caja: string | null; alListo: () => void; alCerrar: () => void }) {
  const [candados, setCandados] = useState(''); const [llaves, setLlaves] = useState(false); const [personal, setPersonal] = useState(''); const [caja, setCaja] = useState(cajaInicial ?? '');
  const [metodologia, setMetodologia] = useState(metodologiaVacia()); const [area, setArea] = useState(''); const [empresa, setEmpresa] = useState('PLANTA');
  const m = useMutation({ mutationFn: () => api.post(ruta, { candados, candado_personal: personal || undefined, llaves_en_caja: llaves, caja_departamental: caja || undefined,
    metodologia: metodologiaCuerpo(metodologia), area_solicitante: area || null, empresa: empresa || null }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Bloqueos terminados" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="cand">Candados colocados *</label><input id="cand" required value={candados} onChange={(x) => setCandados(x.target.value)} />{e.candados && <span className="error">{e.candados}</span>}</div>
        <div className="campo"><label htmlFor="cand-personal">Su candado personal (solo si usted también trabaja en la orden)</label><input id="cand-personal" value={personal} onChange={(x) => setPersonal(x.target.value)} />
          {e.candado_personal && <span className="error">{e.candado_personal}</span>}
          <small style={{ color: 'var(--gris-3)' }}>Las llaves de sus bloqueos quedan dentro de la caja. Los ejecutores ponen su candado personal en las argollas.</small></div>
        <CampoCaja valor={caja} alCambiar={setCaja} error={e.caja_departamental} />
        <label className="casilla"><input type="checkbox" checked={llaves} onChange={(x) => setLlaves(x.target.checked)} required /> Dejé las llaves en la caja de bloqueo departamental</label>
        <CamposVerificador metodologia={metodologia} alCambiar={setMetodologia} area={area} alCambiarArea={setArea} empresa={empresa} alCambiarEmpresa={setEmpresa} error={e.metodologia} />
        <button className="btn peligro" type="submit" disabled={m.isPending}>Declarar bloqueos terminados</button>
      </form>
    </Modal>
  );
}

function DialogoFirma({ ruta, alListo, alCerrar }: { ruta: string; alListo: () => void; alCerrar: () => void }) {
  const [rev, setRev] = useState(false); const [obs, setObs] = useState(''); const [cred, setCred] = useState<Credencial>({});
  const m = useMutation({ mutationFn: () => api.post(ruta, { credencial: cred, bloqueos_revisados: rev, observaciones: obs || null }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Firmar permiso LOTO" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <label className="casilla"><input type="checkbox" checked={rev} onChange={(x) => setRev(x.target.checked)} required /> Revisé en terreno los bloqueos, candados y llaves en la caja</label>
        <div className="campo"><label htmlFor="fobs">Observaciones</label><textarea id="fobs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>Firmar</button>
      </form>
    </Modal>
  );
}

function DialogoReprogramar({ id, atrasada, alListo, alCerrar }: { id: string; atrasada: boolean; alListo: () => void; alCerrar: () => void }) {
  const [f, setF] = useState(''); const [motivo, setMotivo] = useState('');
  const m = useMutation({ mutationFn: () => api.post(`/ordenes/${id}/reprogramar`, { fecha_programada: f, motivo }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Reprogramar orden" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        {atrasada && <div className="alerta aviso">La orden está atrasada: quedará registrada como incumplida y se creará una nueva orden para la nueva fecha.</div>}
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="rf">Nueva fecha *</label><input id="rf" type="date" required value={f} onChange={(x) => setF(x.target.value)} />{e.fecha_programada && <span className="error">{e.fecha_programada}</span>}</div>
        <div className="campo"><label htmlFor="rm">Motivo *</label><textarea id="rm" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} /></div>
        <button className="btn" type="submit" disabled={m.isPending}>Reprogramar</button>
      </form>
    </Modal>
  );
}

function DialogoAsignar({ o, alListo, alCerrar }: { o: Pick<FilaOrden, 'id' | 'maquina_id' | 'responsable_id'>; alListo: () => void; alCerrar: () => void }) {
  const [t, setT] = useState(o.responsable_id ?? '');
  const m = useMutation({ mutationFn: () => api.post(`/ordenes/${o.id}/asignar`, { responsable_id: t }), onSuccess: alListo });
  return (
    <Modal titulo="Responsable de la orden" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="asg">Técnico *</label><SelectorTecnico id="asg" maquinaId={o.maquina_id} valor={t} alCambiar={setT} vacio="Elija un técnico" /></div>
        <button className="btn" type="submit" disabled={m.isPending || !t}>Asignar y notificar</button>
      </form>
    </Modal>
  );
}

interface RepuestoCat { id: string; codigo: string; nombre: string; unidad: string }
function DialogoTerminar({ o, lotoFirmado, alListo, alCerrar }: { o: DetalleOrden; lotoFirmado: boolean; alListo: (siguiente: boolean, advertencia: string | null) => void; alCerrar: () => void }) {
  const cat = useQuery({ queryKey: ['repuestos'], queryFn: () => api.get<RepuestoCat[]>('/repuestos') });
  const [trabajo, setTrabajo] = useState(''); const [obs, setObs] = useState(''); const [contador, setContador] = useState('');
  const [reps, setReps] = useState<{ repuesto_id: string; descripcion: string; cantidad: string }[]>([]);
  const [retiro, setRetiro] = useState(false); const [cred, setCred] = useState<Credencial>({});
  const porContador = o.plan?.frecuencia === 'HORAS' || o.plan?.frecuencia === 'CICLOS';
  const m = useMutation({
    mutationFn: () => api.post<{ siguiente: string | null; advertencia: string | null }>(`/ordenes/${o.id}/terminar`, {
      credencial: cred, trabajo_realizado: trabajo, observaciones: obs || null, contador_valor: contador === '' ? null : Number(contador),
      repuestos: reps.map((r) => ({ repuesto_id: r.repuesto_id || null, descripcion: r.descripcion || undefined, cantidad: r.cantidad })), retiro_candados: lotoFirmado ? retiro : undefined,
    }),
    onSuccess: (r) => alListo(!!r.siguiente, r.advertencia),
  });
  const e = erroresDeCampo(m.error);
  const enviar = (ev: FormEvent) => { ev.preventDefault(); m.mutate(); };
  return (
    <Modal titulo="Trabajo finalizado" alCerrar={alCerrar}>
      <form onSubmit={enviar}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="ot-trab">Trabajo realizado *</label><textarea id="ot-trab" required minLength={3} value={trabajo} onChange={(x) => setTrabajo(x.target.value)} />{e.trabajo_realizado && <span className="error">{e.trabajo_realizado}</span>}</div>
        {porContador && <div className="campo"><label htmlFor="ot-cont">Lectura del {o.plan?.frecuencia === 'HORAS' ? 'horómetro' : 'contador de ciclos'} *</label>
          <input id="ot-cont" type="number" min="0" step="any" required value={contador} onChange={(x) => setContador(x.target.value)} />{e.contador_valor && <span className="error">{e.contador_valor}</span>}</div>}
        <div className="campo"><label>Repuestos utilizados</label>
          {reps.map((r, i) => (
            <div key={i} className="acciones" style={{ marginBottom: 6 }}>
              <select aria-label="Repuesto" value={r.repuesto_id} onChange={(x) => setReps(reps.map((y, j) => (j === i ? { ...y, repuesto_id: x.target.value } : y)))} style={{ flex: 2 }}>
                <option value="">Otro (describir)</option>{cat.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre} ({c.codigo})</option>)}
              </select>
              {!r.repuesto_id && <input aria-label="Descripción" placeholder="Descripción" value={r.descripcion} onChange={(x) => setReps(reps.map((y, j) => (j === i ? { ...y, descripcion: x.target.value } : y)))} style={{ flex: 2 }} />}
              <input aria-label="Cantidad" type="number" min="0.001" step="any" value={r.cantidad} onChange={(x) => setReps(reps.map((y, j) => (j === i ? { ...y, cantidad: x.target.value } : y)))} style={{ width: 90 }} />
              <button type="button" className="btn secundario chico" onClick={() => setReps(reps.filter((_y, j) => j !== i))}>Quitar</button>
            </div>
          ))}
          <button type="button" className="btn secundario chico" onClick={() => setReps([...reps, { repuesto_id: '', descripcion: '', cantidad: '1' }])}>Agregar repuesto</button>
        </div>
        <div className="campo"><label htmlFor="ot-obs">Observaciones</label><textarea id="ot-obs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        {lotoFirmado && <label className="casilla"><input type="checkbox" checked={retiro} onChange={(x) => setRetiro(x.target.checked)} required /> Retiré mi candado personal de la caja según el procedimiento LOTO (cada persona retira solo el suyo)</label>}
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>{m.isPending ? 'Guardando…' : 'Confirmar trabajo finalizado'}</button>
      </form>
    </Modal>
  );
}

/** Seguridad del trabajo: matriz de riesgo y procedimiento que publicó prevención (pedido de planta). */
function SeguridadOrden({ o }: { o: DetalleOrden }) {
  const aplicada = !!o.iniciada_en;
  const otros = o.documentos_maquina.matrices.length + o.documentos_maquina.procedimientos.length;
  return (
    <div className="tarjeta">
      <h2>Seguridad del trabajo</h2>
      {!o.matriz && !o.procedimiento && <p className="vacio">Esta orden no tiene matriz de riesgo ni procedimiento asociados.</p>}
      {o.matriz && (
        <>
          <h3 style={{ marginBottom: 4 }}>Matriz de riesgo: <Link to={`/app/prevencion/matrices/${o.matriz.id}`}>{o.matriz.codigo} v{o.matriz.version}</Link> · {o.matriz.titulo}</h3>
          <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)', margin: '0 0 6px' }}>{aplicada ? 'Versión vigente al iniciar el trabajo' : 'Versión vigente'}{o.matriz.estado !== 'VIGENTE' ? ` (hoy ${o.matriz.estado.toLowerCase()})` : ''}</p>
          <TablaPeligros peligros={o.matriz.peligros} />
        </>
      )}
      {o.tarea && (o.tarea.tipos_permiso.length > 0 || o.tarea.energias.length > 0 || o.tarea.puntos.length > 0) && (
        <div className="tarjeta bloque-seguridad">
          <h3 style={{ marginTop: 0 }}>Lo que exige prevención para este trabajo</h3>
          {o.tarea.tipos_permiso.length > 0 && <><b>Permisos de trabajo</b> (el trabajo no inicia sin todos autorizados)
            <ul>{o.tarea.tipos_permiso.map((t) => <li key={t.id}>{t.nombre}: {t.permiso
              ? <><Link className="mono" to={`/app/permisos-trabajo/${t.permiso.id}`}>{t.permiso.codigo}</Link> {t.permiso.vigente ? 'autorizado' : t.permiso.estado.toLowerCase()}</>
              : <span style={{ color: 'var(--rojo, #c0392b)' }}>falta solicitarlo</span>}</li>)}</ul></>}
          {o.tarea.energias.length > 0 && <p><b>Energías a bloquear:</b> {o.tarea.energias.map((x) => NOMBRES_ENERGIA[x as keyof typeof NOMBRES_ENERGIA] ?? x).join(', ')}</p>}
          {o.tarea.puntos.length > 0 && <><b>Puntos que se deben bloquear</b><ul>{o.tarea.puntos.map((x) => <li key={x.id}><span className="mono">{x.codigo}</span> · {NOMBRES_ENERGIA[x.tipo_energia as keyof typeof NOMBRES_ENERGIA] ?? x.tipo_energia} · {x.descripcion} ({x.ubicacion}) · {x.dispositivo}</li>)}</ul></>}
        </div>
      )}
      {o.procedimiento && (
        <>
          <h3 style={{ marginBottom: 4 }}>Procedimiento: <Link to={`/app/prevencion/procedimientos/${o.procedimiento.id}`}>{o.procedimiento.codigo} v{o.procedimiento.version}</Link> · {o.procedimiento.nombre_actividad}</h3>
          {o.procedimiento.epp && <p><b>Elementos de protección personal:</b> {o.procedimiento.epp}</p>}
          {o.procedimiento.condiciones_seguridad && <p><b>Condiciones de seguridad:</b> {o.procedimiento.condiciones_seguridad}</p>}
          {o.procedimiento.secuencia.length > 0 && <><b>Secuencia de trabajo</b><ol>{o.procedimiento.secuencia.map((p, i) => <li key={i}>{p}</li>)}</ol></>}
          {o.procedimiento.archivo_id && <p><a className="btn secundario" href={`/api/archivos/${o.procedimiento.archivo_id}`} target="_blank" rel="noreferrer">Ver procedimiento en PDF ({o.procedimiento.archivo_nombre})</a></p>}
        </>
      )}
      {otros > 0 && (
        <p style={{ fontSize: '0.9rem' }}><b>Otros documentos vigentes de la máquina:</b>{' '}
          {[...o.documentos_maquina.matrices.map((m) => <Link key={m.id} to={`/app/prevencion/matrices/${m.id}`}>{m.codigo} {m.titulo}</Link>),
            ...o.documentos_maquina.procedimientos.map((p) => <Link key={p.id} to={`/app/prevencion/procedimientos/${p.id}`}>{p.codigo} {p.titulo}</Link>)]
            .flatMap((x, i) => (i ? [<span key={`s${i}`}> · </span>, x] : [x]))}
        </p>
      )}
    </div>
  );
}

function DialogoEjecutores({ o, alListo, alCerrar }: { o: DetalleOrden; alListo: () => void; alCerrar: () => void }) {
  const q = useQuery({ queryKey: ['tecnicos-maquina', o.maquina_id], queryFn: () => api.get<{ id: string; nombres: string; apellidos: string; especialidad: string | null }[]>(`/maquinas/${o.maquina_id}/tecnicos`) });
  const [sel, setSel] = useState<string[]>(o.ejecutores_lista.map((e) => e.id));
  const m = useMutation({ mutationFn: () => api.put(`/ordenes/${o.id}/ejecutores`, { ejecutores_ids: sel }), onSuccess: alListo });
  return (
    <Modal titulo="Ejecutores del trabajo" alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <p>Los ejecutores ven esta orden como propia, reciben el aviso y ven la matriz de riesgo y el procedimiento.</p>
        <MensajeError error={m.error} />
        {q.data?.filter((t) => t.id !== o.responsable_id).map((t) => (
          <label key={t.id} className="casilla"><input type="checkbox" checked={sel.includes(t.id)} onChange={(e) => setSel(e.target.checked ? [...sel, t.id] : sel.filter((x) => x !== t.id))} />
            {t.nombres} {t.apellidos}{t.especialidad ? ` · ${t.especialidad}` : ''}</label>
        ))}
        <button className="btn" type="submit" disabled={m.isPending}>Guardar y notificar</button>
      </form>
    </Modal>
  );
}

interface DocVigente { id: string; familia_id: string; codigo: string; estado: string; maquinas: string | null }
function DialogoDocumentos({ o, alListo, alCerrar }: { o: DetalleOrden; alListo: () => void; alCerrar: () => void }) {
  const mats = useQuery({ queryKey: ['matrices', 'vigentes'], queryFn: () => api.get<(DocVigente & { titulo: string })[]>('/matrices') });
  const procs = useQuery({ queryKey: ['procedimientos', 'vigentes'], queryFn: () => api.get<(DocVigente & { nombre_actividad: string })[]>('/procedimientos') });
  const [d, setD] = useState({ matriz_familia_id: o.matriz_familia_id ?? '', procedimiento_familia_id: o.procedimiento_familia_id ?? '' });
  const m = useMutation({ mutationFn: () => api.put(`/ordenes/${o.id}/seguridad`, { matriz_familia_id: d.matriz_familia_id || null, procedimiento_familia_id: d.procedimiento_familia_id || null }), onSuccess: alListo });
  const orden = <T extends DocVigente>(xs: T[] = []) => xs.filter((x) => x.estado === 'VIGENTE')
    .sort((a, b) => Number(!(a.maquinas ?? '').includes(o.maquina)) - Number(!(b.maquinas ?? '').includes(o.maquina)));
  return (
    <Modal titulo="Matriz de riesgo y procedimiento" alCerrar={alCerrar}>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <p>Solo se pueden asociar documentos publicados por prevención. Al iniciar el trabajo queda registrada la versión vigente.</p>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="doc-mat">Matriz de riesgo</label>
          <select id="doc-mat" value={d.matriz_familia_id} onChange={(e) => setD({ ...d, matriz_familia_id: e.target.value })}>
            <option value="">Sin matriz</option>{orden(mats.data).map((x) => <option key={x.id} value={x.familia_id}>{x.codigo} · {x.titulo}{x.maquinas ? ` (${x.maquinas})` : ''}</option>)}
          </select></div>
        <div className="campo"><label htmlFor="doc-proc">Procedimiento de trabajo</label>
          <select id="doc-proc" value={d.procedimiento_familia_id} onChange={(e) => setD({ ...d, procedimiento_familia_id: e.target.value })}>
            <option value="">Sin procedimiento</option>{orden(procs.data).map((x) => <option key={x.id} value={x.familia_id}>{x.codigo} · {x.nombre_actividad}{x.maquinas ? ` (${x.maquinas})` : ''}</option>)}
          </select></div>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}
