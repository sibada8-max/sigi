import type { ColumnType, Generated } from 'kysely';

/** Tipos de las tablas de la base de datos (migración 001). Mantener sincronizado con db/migrations. */
type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
type TsNull = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Auto<T> = Generated<T>;

interface Maestro { id: Auto<string>; activo: Generated<boolean>; creado_en: Auto<Date>; actualizado_en: Auto<Date> }

export interface PlantaT extends Maestro { codigo: string; nombre: string; direccion: string | null; zona_horaria: Generated<string>;
  sap_centro: string | null; sap_grupo_planificacion: string | null; sap_clase_aviso_falla: Generated<string>;
  sap_clase_orden_correctiva: Generated<string>; sap_clase_orden_preventiva: Generated<string>; sap_clase_orden_programada: Generated<string>;
}
export interface NaveT extends Maestro { planta_id: string; codigo: string; nombre: string }
export interface AreaT extends Maestro { nave_id: string; codigo: string; nombre: string }
export interface DepartamentoT extends Maestro { planta_id: string; nombre: string }
export interface PuestoT extends Maestro { departamento_id: string; nombre: string; descripcion: string | null }
export interface EspecialidadT extends Maestro { codigo: string; nombre: string; sap_puesto_trabajo: string | null }
export interface TurnoT extends Maestro {
  planta_id: string; codigo: string; nombre: string; hora_inicio: string | null; hora_fin: string | null;
  cruza_medianoche: ColumnType<boolean | null, never, never>; rotativo: Generated<boolean>;
}
export interface HorarioTurnoT extends Maestro { planta_id: string; codigo: string; nombre: string; inicio_min: number; fin_min: number; orden: Generated<number> }
export interface RotacionTurnoT extends Maestro { planta_id: string; nombre: string; fecha_ancla: ColumnType<string, string, string>; largo_dias: number }
export interface RotacionDiaT { rotacion_id: string; dia: number; horario_id: string; turno_id: string }
export interface CalendarioCambioT {
  id: Auto<string>; planta_id: string; fecha: ColumnType<string, string, string>; horario_id: string; turno_id: string | null; motivo: string;
  creado_por: string; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface MaquinaT extends Maestro {
  area_id: string; codigo: string; nombre: string; ubicacion: string | null; fabricante: string | null;
  modelo: string | null; numero_serie: string | null; fecha_instalacion: ColumnType<string | null, string | null | undefined, string | null>;
  descripcion: string | null; produccion_por_gpm: Generated<boolean>;
  piezas_por_golpe: ColumnType<string, number | string | undefined, number | string>;
  sap_equipo: string | null; sap_ubicacion_tecnica: string | null; sap_centro_coste: string | null; sap_grupo_planificacion: string | null;
}
export interface PermisoT { codigo: string; modulo: string; descripcion: string; etapa: number }
export interface RolT extends Maestro { codigo: string; nombre: string; descripcion: string | null; es_sistema: Generated<boolean> }
export interface RolPermisoT { rol_id: string; permiso_codigo: string }
export interface UsuarioT extends Maestro {
  username: string; nombres: string; apellidos: string; identificacion: string | null; email: string | null;
  telefono: string | null; password_hash: string; debe_cambiar_password: Generated<boolean>;
  password_cambiada_en: TsNull; intentos_fallidos: Generated<number>; bloqueado_hasta: TsNull;
  departamento_id: string | null; puesto_trabajo_id: string | null; especialidad_id: string | null;
  ultimo_acceso_en: TsNull; pin_hash: string | null; pin_actualizado_en: TsNull;
  sap_numero_personal: string | null;
}
export interface UsuarioRolT { usuario_id: string; rol_id: string }
export interface UsuarioPermisoT { usuario_id: string; permiso_codigo: string; concedido: boolean }
export interface UsuarioAlcanceT {
  id: Auto<string>; usuario_id: string; planta_id: string; nave_id: string | null; area_id: string | null;
  turno_id: string | null; creado_en: Auto<Date>;
}
export interface ResponsabilidadT extends Maestro {
  usuario_id: string; tipo: string; planta_id: string; nave_id: string | null; area_id: string | null;
  maquina_id: string | null; turno_id: string | null; especialidad_id: string | null; descripcion: string | null;
}
export interface SesionT {
  id: Auto<string>; usuario_id: string; token_hash: string; creada_en: Auto<Date>; ultima_actividad: Ts;
  expira_en: Ts; ip: string | null; user_agent: string | null; revocada_en: TsNull; motivo_revocacion: string | null;
}
export interface EventoT {
  id: ColumnType<string, never, never>; ocurrido_en: ColumnType<Date, never, never>; tipo: string;
  usuario_id: string | null; entidad: string; entidad_id: string | null; maquina_id: string | null;
  solicitud_id: string | null; estado_anterior: string | null; estado_nuevo: string | null;
  observaciones: string | null; datos: ColumnType<unknown, string | undefined, never>; ip: string | null;
}
export interface AuditoriaT {
  id: ColumnType<string, never, never>; ocurrido_en: ColumnType<Date, never, never>; usuario_id: string | null;
  tabla: string; registro_id: string; operacion: string; antes: unknown; despues: unknown; cambios: string[] | null;
}

// ---- Etapa 2 ----
export interface TipoDetencionT extends Maestro {
  codigo: string; nombre: string; categoria: 'TECNICA' | 'OPERACIONAL'; especialidad_id: string | null;
  solicitud_modo: 'SIEMPRE' | 'NUNCA' | 'OPCIONAL'; orden: Generated<number>;
}
export interface ArchivoT {
  id: Auto<string>; nombre_original: string; tipo_mime: string; tamano_bytes: number; sha256: string; ruta: string;
  subido_por: string | null; subido_por_contratista: Generated<string | null>; subido_en: Auto<Date>;
}
type Num = ColumnType<string | null, number | string | null | undefined, number | string | null>;
export interface RegistroProduccionT {
  id: Auto<string>; maquina_id: string; turno_id: string | null; fecha_turno: ColumnType<string, string, string>;
  operador_id: string; hora_inicio: Ts; hora_fin: TsNull; contador_inicial: Num; contador_final: Num;
  volumen_producido: Num; unidad: Generated<string>; observaciones: string | null; origen_datos: Generated<string>;
  cerrado_por: string | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
  golpes_brutos: Num; produccion_bruta: Num; segundos_marcha: ColumnType<number | null, number | null | undefined, number | null>;
}
export interface RegistroGpmT {
  id: Auto<string>; registro_produccion_id: string; maquina_id: string; gpm: ColumnType<string, number | string, never>; piezas_por_golpe: ColumnType<string, number | string, never>; formato_id: string | null; color: string | null;
  desde: Ts; registrado_en: Auto<Date>; informado_por: string; observaciones: string | null;
}
export interface FormatoFabricacionT {
  id: Auto<string>; codigo: string; nombre: string; piezas_por_golpe: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  colores: ColumnType<string[], string[] | undefined, string[]>; descripcion: string | null; activo: Generated<boolean>; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface MaquinaFormatoT {
  id: Auto<string>; maquina_id: string; formato_id: string; color: string | null; desde: Auto<Date>; asignado_por: string; observaciones: string | null;
}
export interface DetencionT {
  id: Auto<string>; codigo: string; maquina_id: string; categoria: 'TECNICA' | 'OPERACIONAL'; inicio: Auto<Date>;
  fin: TsNull; periodo: ColumnType<string, never, never>; cerrada_por: string | null; motivo_cierre: string | null;
  creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface FallaT {
  id: Auto<string>; codigo: string; maquina_id: string; tipo_detencion_id: string; categoria: 'TECNICA' | 'OPERACIONAL';
  descripcion: string; prioridad: string; estado_maquina: string; observaciones: string | null; requiere_mantenimiento: boolean;
  foto_id: string | null; detencion_id: string | null; registro_produccion_id: string | null; turno_id: string | null;
  reportado_por: string; reportado_en: Auto<Date>;
}
export interface EstadoSolicitudT { codigo: string; nombre: string; orden: number; obligatorio: boolean; es_espera: boolean; es_final: boolean; activo: boolean; fase: string | null }
export interface TransicionEstadoT { desde: string; hasta: string }
export interface SolicitudT {
  id: Auto<string>; codigo: string; falla_id: string; maquina_id: string; prioridad: string; estado: string; descripcion: string;
  creada_por: string; creada_en: Auto<Date>; cerrada_en: TsNull; actualizado_en: Auto<Date>;
}
export interface SolicitudEspecialidadT { solicitud_id: string; especialidad_id: string }

export interface DB {
  planta: PlantaT; nave: NaveT; area: AreaT; departamento: DepartamentoT; puesto_trabajo: PuestoT;
  especialidad: EspecialidadT; turno: TurnoT; maquina: MaquinaT; registro_gpm: RegistroGpmT; formato_fabricacion: FormatoFabricacionT; maquina_formato: MaquinaFormatoT; formato_maquina: { formato_id: string; maquina_id: string }; permiso: PermisoT; rol: RolT;
  rol_permiso: RolPermisoT; usuario: UsuarioT; usuario_rol: UsuarioRolT; usuario_permiso: UsuarioPermisoT;
  usuario_alcance: UsuarioAlcanceT; responsabilidad: ResponsabilidadT; sesion: SesionT; evento: EventoT;
  auditoria: AuditoriaT;
  tipo_detencion: TipoDetencionT; archivo: ArchivoT; registro_produccion: RegistroProduccionT; detencion: DetencionT;
  falla: FallaT; estado_solicitud: EstadoSolicitudT; transicion_estado: TransicionEstadoT;
  solicitud_mantenimiento: SolicitudT; solicitud_especialidad: SolicitudEspecialidadT;
  solicitud_tramo: TramoT; intervencion: IntervencionT; solicitud_accion: AccionT; intervencion_archivo: IntervencionArchivoT;
  repuesto: RepuestoT; repuesto_usado: RepuestoUsadoT; permiso_loto: PermisoLotoT; configuracion_loto: ConfiguracionLotoT; politica_alerta: PoliticaAlertaT;
  notificacion: NotificacionT; notificacion_destinatario: NotificacionDestinatarioT; suscripcion_push: SuscripcionPushT;
  horario_turno: HorarioTurnoT; rotacion_turno: RotacionTurnoT; rotacion_dia: RotacionDiaT; calendario_cambio: CalendarioCambioT;
  maquina_lectura: MaquinaLecturaT; plan_preventivo: PlanPreventivoT; orden_trabajo: OrdenTrabajoT; orden_repuesto: OrdenRepuestoT; programa_mantencion: ProgramaMantencionT; carta_conocimiento: CartaConocimientoT;
  matriz_riesgo: MatrizRiesgoT; matriz_peligro: MatrizPeligroT; matriz_maquina: MatrizMaquinaT; procedimiento_trabajo: ProcedimientoTrabajoT;
  procedimiento_maquina: ProcedimientoMaquinaT; procedimiento_tipo_permiso: ProcedimientoTipoPermisoT; procedimiento_punto: ProcedimientoPuntoT;
  trabajo_contratista_tipo_permiso: TrabajoContratistaTipoPermisoT; maquina_ficha_loto: MaquinaFichaLotoT; punto_aislamiento: PuntoAislamientoT; orden_ejecutor: OrdenEjecutorT;
  loto_punto_bloqueo: LotoPuntoBloqueoT; loto_candado_personal: LotoCandadoPersonalT; loto_retiro_excepcional: LotoRetiroExcepcionalT; permiso_loto_orden: PermisoLotoOrdenT;
  tipo_permiso_trabajo: TipoPermisoTrabajoT; permiso_trabajo: PermisoTrabajoT; permiso_trabajo_archivo: PermisoTrabajoArchivoT; permiso_trabajo_trabajador: PermisoTrabajoTrabajadorT;
  permiso_trabajo_firma: PermisoTrabajoFirmaT; permiso_trabajo_medicion: PermisoTrabajoMedicionT; loto_firma: LotoFirmaT;
  empresa_contratista: EmpresaContratistaT; trabajador_contratista: TrabajadorContratistaT; empresa_contratista_documento: EmpresaContratistaDocumentoT;
  configuracion_recurrencia: ConfiguracionRecurrenciaT; recurrencia_grupo: RecurrenciaGrupoT; falla_recurrente: FallaRecurrenteT; falla_recurrente_falla: FallaRecurrenteFallaT;
  trabajo_contratista: TrabajoContratistaT; trabajo_contratista_trabajador: TrabajoContratistaTrabajadorT; sesion_contratista: SesionContratistaT; trabajo_contratista_archivo: TrabajoContratistaArchivoT;
}

export interface TramoT {
  id: Generated<string>; solicitud_id: string; maquina_id: string; estado: string; inicio: Ts; fin: TsNull; motivo: string | null; usuario_id: string | null;
}
export interface IntervencionT {
  id: Auto<string>; solicitud_id: string; tecnico_id: string; rol: 'PRINCIPAL' | 'APOYO'; aceptada_en: Auto<Date>; llegada_en: TsNull; finalizada_en: TsNull;
  diagnostico: string | null; causa: string | null; trabajo_realizado: string | null; observaciones: string | null; estado_final: string | null;
  creado_en: Auto<Date>; actualizado_en: Auto<Date>; reemplazada_en: TsNull; reemplazada_por: string | null; motivo_reemplazo: string | null;
  asignada_por: string | null;
}
export interface AccionT {
  id: Generated<string>; solicitud_id: string; tipo: 'RECHAZO' | 'APOYO' | 'DERIVACION'; usuario_id: string; especialidad_id: string | null; motivo: string; ocurrido_en: Auto<Date>;
}
export interface IntervencionArchivoT { intervencion_id: string; archivo_id: string }
export interface RepuestoT extends Maestro { codigo: string; nombre: string; unidad: Generated<string>; descripcion: string | null; sap_material: string | null }
export interface RepuestoUsadoT {
  id: Auto<string>; intervencion_id: string; repuesto_id: string | null; descripcion: string; cantidad: ColumnType<string, number | string, never>; unidad: string; registrado_en: Auto<Date>;
}
export interface PermisoLotoT {
  id: Auto<string>; codigo: string; solicitud_id: string | null; orden_id: string | null; maquina_id: string; iniciado_por: string; iniciado_en: Auto<Date>; terminado_en: TsNull;
  grupal: Generated<boolean>; programa_id: string | null; exige_supervisor: Generated<boolean>;
  candados: string | null; llaves_en_caja: Generated<boolean>; observaciones_tecnico: string | null; en_camino_por: string | null; en_camino_en: TsNull;
  firmado_por: string | null; firmado_en: TsNull; observaciones_prevencion: string | null; rechazado_en: TsNull; motivo_rechazo: string | null;
  retiro_declarado_por: string | null; retiro_declarado_en: TsNull; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
  modo: Generated<'PREVENCION' | 'AUTOVERIFICADO'>; prevencionistas_avisados: number | null; motivo_autoverificacion: string | null;
  revisado_por: string | null; revisado_en: TsNull; revision_resultado: 'CONFORME' | 'OBSERVADO' | null; revision_observaciones: string | null;
  area_solicitante: string | null; empresa: 'PLANTA' | 'EECC' | null;
  metodologia: ColumnType<RespuestaLoto[] | null, string | null, string | null>;
  cierre_respuestas: ColumnType<{ n: number; respuesta: 'SI' | 'NO' | 'NA'; informacion: string | null }[] | null, string | null, string | null>;
  cierre_por: string | null; cierre_en: TsNull; cierre_metodo: 'password' | 'pin' | null; cierre_observaciones: string | null;
}
export interface RespuestaLoto { n: number; respuesta: 'SI' | 'NO' | 'NA'; observacion: string | null }
export interface LotoFirmaT {
  permiso_loto_id: string; rol: 'SUPERVISOR_TRABAJO' | 'SOLICITANTE_SERVICIO'; usuario_id: string; firmado_en: Auto<Date>; metodo: 'password' | 'pin'; observaciones: string | null;
}
export interface ConfiguracionLotoT { id: Generated<boolean>; autoverificacion_activa: Generated<boolean>;
  prevencion_dias: Generated<number[]>; prevencion_desde: Generated<string>; prevencion_hasta: Generated<string>; actualizado_en: Auto<Date> }
export interface PoliticaAlertaT { prioridad: string; repetir_seg: number; escalar_seg: number; max_repeticiones: number; actualizado_en: Auto<Date> }
export interface NotificacionT {
  id: Auto<string>; tipo: string; solicitud_id: string | null; orden_id: string | null; maquina_id: string | null; prioridad: string; titulo: string; cuerpo: string;
  requiere_reconocimiento: Generated<boolean>; creada_en: Auto<Date>; permiso_trabajo_id: Generated<string | null>; trabajo_contratista_id: Generated<string | null>; falla_recurrente_id: Generated<string | null>;
}
export interface NotificacionDestinatarioT {
  id: Generated<string>; notificacion_id: string; usuario_id: string; motivo: string; enviada_en: Auto<Date>; push_enviado_en: TsNull; push_error: string | null;
  repeticiones: Generated<number>; ultima_repeticion_en: TsNull; vista_en: TsNull; reconocida_en: TsNull; escalada_en: TsNull;
}
export interface SuscripcionPushT {
  id: Auto<string>; usuario_id: string; endpoint: string; p256dh: string; auth: string; agente: string | null; creada_en: Auto<Date>; revocada_en: TsNull; ultimo_error: string | null;
}

export type Frecuencia = 'DIARIA' | 'SEMANAL' | 'MENSUAL' | 'TRIMESTRAL' | 'SEMESTRAL' | 'ANUAL' | 'HORAS' | 'CICLOS';
type Numero = ColumnType<string, number | string, number | string>;
type NumeroNull = ColumnType<string | null, number | string | null | undefined, number | string | null>;
export interface MaquinaLecturaT {
  id: Auto<string>; maquina_id: string; tipo: 'HORAS' | 'CICLOS'; valor: Numero; origen: Generated<string>; observaciones: string | null;
  registrada_por: string; registrada_en: Auto<Date>;
}
export interface PlanPreventivoT {
  id: Auto<string>; codigo: string; maquina_id: string; titulo: string; descripcion: string | null; especialidad_id: string | null; responsable_id: string | null;
  frecuencia: Frecuencia; intervalo: number; duracion_estimada_min: number; requiere_loto: boolean; proxima_fecha: ColumnType<string | null, string | null | undefined, string | null>;
  contador_base: NumeroNull; aviso_dias: Generated<number>; procedimiento_id: string | null; activo: Generated<boolean>; creado_por: string;
  creado_en: Auto<Date>; actualizado_en: Auto<Date>;
  matriz_familia_id: string | null; procedimiento_familia_id: string | null;
}
export type EstadoOrden = 'PROGRAMADA' | 'ESPERA_BLOQUEO' | 'EN_EJECUCION' | 'EJECUTADA' | 'INCUMPLIDA' | 'ANULADA';
export interface OrdenTrabajoT {
  id: Auto<string>; codigo: string; plan_id: string | null; maquina_id: string; tipo: Generated<'PREVENTIVA' | 'PROGRAMADA' | 'CONTRATISTA'>; titulo: string; descripcion: string | null;
  especialidad_id: string | null; responsable_id: string | null; fecha_programada: ColumnType<string, string, string>; duracion_estimada_min: number; requiere_loto: boolean;
  estado: Generated<EstadoOrden>; iniciada_por: string | null; iniciada_en: TsNull; ejecutada_por: string | null; ejecutada_en: TsNull;
  trabajo_realizado: string | null; observaciones: string | null; contador_valor: NumeroNull; motivo_cierre: string | null; cerrada_por: string | null;
  reprogramada_desde: string | null; aviso_proximo_en: TsNull; aviso_atraso_en: TsNull; creada_por: string | null; creada_en: Auto<Date>; actualizado_en: Auto<Date>;
  programa_id: string | null; equipo: string | null; ejecutores: string | null; hora_inicio: string | null; hora_fin: string | null;
  matriz_familia_id: string | null; procedimiento_familia_id: string | null; matriz_aplicada_id: string | null; procedimiento_aplicado_id: string | null;
  carta_fila: number | null;
}
export interface OrdenRepuestoT {
  id: Auto<string>; orden_id: string; repuesto_id: string | null; descripcion: string; cantidad: Numero; unidad: string; registrado_en: Auto<Date>;
}
export interface ProgramaMantencionT {
  id: Auto<string>; codigo: string; titulo: string; fecha: string; descripcion: string | null; requisitos_produccion: Generated<string[]>; archivo_id: string | null;
  creado_por: string; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}

export interface CartaConocimientoT {
  id: Auto<string>; planta_id: string; tipo: 'TAREA' | 'EQUIPO' | 'PERSONA'; contexto: Generated<string>; clave: string; maquina_id: string | null; usuario_id: string | null;
  veces: Generated<number>; activo: Generated<boolean>; aprendido_por: string; aprendido_en: Auto<Date>; actualizado_en: Auto<Date>;
  olvidado_por: string | null; olvidado_en: TsNull; ultimo_programa_id: string | null;
}

export type EstadoDocumento = 'BORRADOR' | 'VIGENTE' | 'OBSOLETA';
interface DocumentoVersionado {
  id: Auto<string>; familia_id: string; version: number; codigo: string; estado: Generated<EstadoDocumento>; motivo_cambio: string | null;
  creada_por: string; creada_en: Auto<Date>; aprobada_por: string | null; aprobada_en: Date | null; obsoleta_en: Date | null; actualizado_en: Auto<Date>;
}
export interface MatrizRiesgoT extends DocumentoVersionado { titulo: string; actividad: string | null; descripcion: string | null }
export interface MatrizPeligroT {
  id: Auto<string>; matriz_id: string; orden: number; peligro: string; riesgo: string; probabilidad: number; consecuencia: number;
  nivel: ColumnType<number, never, never>; controles: string; medidas_preventivas: string | null; responsable: string | null;
}
export interface MatrizMaquinaT { matriz_id: string; maquina_id: string }
export interface ProcedimientoTrabajoT extends DocumentoVersionado {
  nombre_actividad: string; descripcion: string | null; equipos: string | null; herramientas: string | null; riesgos: string | null; epp: string | null;
  secuencia: Generated<string[]>; medidas_preventivas: string | null; condiciones_seguridad: string | null; responsables: string | null;
  archivo_id: string | null; matriz_familia_id: string | null; energias: Generated<string[]>;
}
export interface ProcedimientoMaquinaT { procedimiento_id: string; maquina_id: string }
export interface ProcedimientoTipoPermisoT { procedimiento_id: string; tipo_permiso_id: string }
export interface ProcedimientoPuntoT { procedimiento_id: string; punto_id: string }
export interface TrabajoContratistaTipoPermisoT { trabajo_id: string; tipo_permiso_id: string; origen: Generated<'PROCEDIMIENTO' | 'SUPERVISOR'>; permiso_trabajo_id: string | null }
export interface MaquinaFichaLotoT {
  maquina_id: string; energias: Generated<string[]>; otras_energias: string | null; observaciones: string | null; obligatoria: Generated<boolean>;
  actualizada_por: string; revisada_por: string | null; revisada_en: Date | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface PuntoAislamientoT {
  id: Auto<string>; maquina_id: string; codigo: string; orden: Generated<number>; ubicacion: string; descripcion: string; tipo_energia: string; dispositivo: string;
  foto_id: string | null; instrucciones: string; metodo_verificacion: string; activo: Generated<boolean>; creado_por: string; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface OrdenEjecutorT { orden_id: string; usuario_id: string; asignado_por: string; asignado_en: Auto<Date> }

export interface LotoPuntoBloqueoT {
  permiso_loto_id: string; punto_id: string; candado: string; energia_cero: boolean; verificacion: string | null; foto_id: string | null;
  registrado_por: string; registrado_en: Auto<Date>;
}
export interface LotoCandadoPersonalT {
  id: Auto<string>; permiso_loto_id: string; usuario_id: string | null; trabajador_contratista_id: Generated<string | null>; candado: string; colocado_en: Auto<Date>; retirado_en: TsNull;
  retiro_modo: 'PROPIO' | 'EXCEPCIONAL' | null; retiro_excepcional_id: string | null; tipo: Generated<'PERSONAL' | 'SUPERVISOR'>; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface LotoRetiroExcepcionalT {
  id: Auto<string>; codigo: string; candado_id: string; solicitado_por: string; solicitado_en: Auto<Date>; motivo: string; intento_ubicacion: string;
  area_verificada: boolean; estado: Generated<'SOLICITADO' | 'APROBADO' | 'RECHAZADO' | 'EJECUTADO'>;
  aprobado_prevencion_por: string | null; aprobado_prevencion_en: TsNull; aprobado_supervision_por: string | null; aprobado_supervision_en: TsNull;
  rechazado_por: string | null; rechazado_en: TsNull; motivo_rechazo: string | null; ejecutado_por: string | null; ejecutado_en: TsNull;
  observaciones_ejecucion: string | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface PermisoLotoOrdenT { permiso_loto_id: string; orden_id: string; agregado_por: string; agregado_en: Auto<Date> }

export interface TipoPermisoTrabajoT {
  id: Generated<string>; codigo: string; nombre: string; descripcion: string | null; exige_loto: Generated<boolean>; requisitos: Generated<string[]>;
  documentos: Generated<string[]>; vigencia_horas: Generated<number>; activo: Generated<boolean>; creado_por: string | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
  formato: string | null; nota: string | null; examen_trabajador: string | null; declaracion_trabajador: string | null; mediciones_atmosfera: Generated<boolean>;
  vigilancia_minutos: number | null; firmas: ColumnType<FirmaFormato[], string | undefined, string>; cierre_preguntas: Generated<string[]>;
}
export interface FirmaFormato { rol: 'SOLICITANTE' | 'SUPERVISOR' | 'ENCARGADO_AREA'; etiqueta: string }
export interface RequisitoPermiso { requisito: string; cumple: boolean; respuesta?: 'SI' | 'NA' | null }
export interface PermisoTrabajoT {
  id: Generated<string>; codigo: string; tipo_id: string; maquina_id: string | null; solicitud_id: string | null; orden_id: string | null;
  descripcion: string; ubicacion: string | null; inicio_previsto: Date; fin_previsto: Date; requisitos: ColumnType<RequisitoPermiso[], string, string>;
  estado: Generated<'SOLICITADO' | 'CORRECCION' | 'AUTORIZADO' | 'RECHAZADO' | 'CERRADO' | 'ANULADO'>; solicitado_por: string; solicitado_en: Auto<Date>;
  correccion_motivo: string | null; correccion_por: string | null; correccion_en: TsNull; autorizado_por: string | null; autorizado_en: TsNull; autorizado_hasta: TsNull;
  observaciones_prevencion: string | null; rechazado_por: string | null; rechazado_en: TsNull; motivo_rechazo: string | null;
  cerrado_por: string | null; cerrado_en: TsNull; observaciones_cierre: string | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
  n_apts: string | null; departamento_solicitante: string | null; personal: Generated<'PROPIO' | 'CONTRATISTA'>; empresa_contratista: string | null; otra_medida: string | null;
  termino_faena: TsNull; vigilancia_inicio: TsNull; vigilancia_termino: TsNull;
  cierre_respuestas: ColumnType<{ pregunta: string; respuesta: 'SI' | 'NO' | 'NA' }[], string | undefined, string>;
}
export interface PermisoTrabajoFirmaT {
  id: Generated<string>; permiso_trabajo_id: string; rol: 'SOLICITANTE' | 'SUPERVISOR' | 'ENCARGADO_AREA'; usuario_id: string; firmado_en: Auto<Date>;
  metodo: 'password' | 'pin'; observaciones: string | null; anulada_en: TsNull; anulada_motivo: string | null;
}
export interface PermisoTrabajoMedicionT {
  id: Generated<string>; permiso_trabajo_id: string; medido_en: Date; o2: ColumnType<string, number, number>; lie: ColumnType<string, number, number>;
  co: ColumnType<string, number, number>; h2s: ColumnType<string, number, number>; otro: string | null; dentro_limites: ColumnType<boolean, never, never>;
  registrado_por: string; registrado_en: Auto<Date>;
}
export interface PermisoTrabajoArchivoT { permiso_trabajo_id: string; archivo_id: string; descripcion: string; agregado_por: string; agregado_en: Auto<Date> }
export interface PermisoTrabajoTrabajadorT {
  permiso_trabajo_id: string; usuario_id: string; examen: boolean | null; firmado_en: TsNull; firma_metodo: 'password' | 'pin' | null; declaracion_aceptada: Generated<boolean>;
}

export interface EmpresaContratistaT {
  id: Generated<string>; rut: string; razon_social: string; nombre_fantasia: string | null; giro: string | null; contacto_nombre: string;
  contacto_telefono: string | null; contacto_correo: string | null; estado: Generated<'PENDIENTE' | 'ACTIVA' | 'SUSPENDIDA'>; motivo_estado: string | null;
  observaciones: string | null; creada_por: string | null; aprobada_por: string | null; aprobada_en: TsNull; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface TrabajadorContratistaT {
  id: Generated<string>; empresa_id: string; rut: string; nombres: string; apellidos: string; cargo: string | null; telefono: string | null;
  induccion_vigente_hasta: ColumnType<string | null, string | null | undefined, string | null>; activo: Generated<boolean>; observaciones: string | null;
  creado_por: string | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface EmpresaContratistaDocumentoT {
  id: Generated<string>; empresa_id: string; trabajador_id: string | null; archivo_id: string; descripcion: string;
  vence_en: ColumnType<string | null, string | null | undefined, string | null>; agregado_por: string | null; agregado_en: Auto<Date>;
}
export type EstadoTrabajoContratista = 'PROGRAMADO' | 'ENVIADO' | 'EN_EJECUCION' | 'FINALIZADO' | 'CERRADO' | 'ANULADO';
export interface TrabajoContratistaT {
  id: Generated<string>; codigo: string; orden_id: string; empresa_id: string; responsable_id: string; tipo_permiso_id: string; ubicacion: string | null;
  inicio_previsto: Ts; fin_previsto: Ts; estado: Generated<EstadoTrabajoContratista>; token_hash: string; acceso_vence_en: Ts; acceso_generado_por: string;
  acceso_generado_en: Auto<Date>; acceso_intentos: Generated<number>; acceso_bloqueado_hasta: TsNull; enviado_en: TsNull; instruccion_declarada: Generated<boolean>;
  observaciones_contratista: string | null; permiso_trabajo_id: string | null; motivo_anulacion: string | null; creado_por: string; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
  bloqueo_solicitado_en: TsNull; iniciado_en: TsNull; iniciado_por_trabajador: string | null; finalizado_en: TsNull; finalizado_por_trabajador: string | null;
  trabajo_realizado: string | null; observaciones_cierre_contratista: string | null; area_recibida_por: string | null; area_recibida_en: TsNull; observaciones_recepcion: string | null;
}
export interface TrabajoContratistaArchivoT { trabajo_id: string; archivo_id: string; descripcion: string; agregado_en: Auto<Date> }
export interface TrabajoContratistaTrabajadorT { trabajo_id: string; trabajador_id: string; agregado_en: Auto<Date> }
export interface SesionContratistaT {
  id: Generated<string>; trabajo_id: string; trabajador_id: string; token_hash: string; expira_en: Ts; revocada_en: TsNull; ip: string | null; user_agent: string | null;
  creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}

/** Fallas recurrentes (migración 025, v0.14.0). */
export interface ConfiguracionRecurrenciaT {
  id: Generated<boolean>; activo: Generated<boolean>; ventana_horas: Generated<number>; repeticiones_permitidas: Generated<number>;
  palabras_ignoradas: Generated<string[]>; actualizado_por: string | null; actualizado_en: Auto<Date>;
}
export interface RecurrenciaGrupoT {
  id: Auto<string>; nombre: string; palabras: string[]; activo: Generated<boolean>; creado_por: string | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export type EstadoFallaRecurrente = 'ABIERTA' | 'EN_REVISION' | 'EN_CARTA_GANTT' | 'CERRADA' | 'DESCARTADA';
export interface FallaRecurrenteT {
  id: Auto<string>; codigo: string; maquina_id: string; especialidad_id: string | null; termino: string; nombre: string; palabras: Generated<string[]>;
  estado: Generated<EstadoFallaRecurrente>; cantidad: number; primera_en: Ts; ultima_en: Ts; ventana_horas: number; repeticiones_permitidas: number;
  orden_id: string | null; revisada_por: string | null; revisada_en: TsNull; nota_revision: string | null;
  cerrada_por: string | null; cerrada_en: TsNull; motivo_cierre: string | null; detectada_en: Auto<Date>; actualizado_en: Auto<Date>;
}
export interface FallaRecurrenteFallaT { falla_recurrente_id: string; falla_id: string; agregada_en: Auto<Date> }
