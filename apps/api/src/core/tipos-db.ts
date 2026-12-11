import type { ColumnType, Generated } from 'kysely';

/** Tipos de las tablas de la base de datos (migración 001). Mantener sincronizado con db/migrations. */
type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
type TsNull = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Auto<T> = Generated<T>;

interface Maestro { id: Auto<string>; activo: Generated<boolean>; creado_en: Auto<Date>; actualizado_en: Auto<Date> }

export interface PlantaT extends Maestro { codigo: string; nombre: string; direccion: string | null; zona_horaria: Generated<string> }
export interface NaveT extends Maestro { planta_id: string; codigo: string; nombre: string }
export interface AreaT extends Maestro { nave_id: string; codigo: string; nombre: string }
export interface DepartamentoT extends Maestro { planta_id: string; nombre: string }
export interface PuestoT extends Maestro { departamento_id: string; nombre: string; descripcion: string | null }
export interface EspecialidadT extends Maestro { codigo: string; nombre: string }
export interface TurnoT extends Maestro {
  planta_id: string; codigo: string; nombre: string; hora_inicio: string; hora_fin: string;
  cruza_medianoche: ColumnType<boolean, never, never>;
}
export interface MaquinaT extends Maestro {
  area_id: string; codigo: string; nombre: string; ubicacion: string | null; fabricante: string | null;
  modelo: string | null; numero_serie: string | null; fecha_instalacion: ColumnType<string | null, string | null | undefined, string | null>;
  descripcion: string | null;
}
export interface PermisoT { codigo: string; modulo: string; descripcion: string; etapa: number }
export interface RolT extends Maestro { codigo: string; nombre: string; descripcion: string | null; es_sistema: Generated<boolean> }
export interface RolPermisoT { rol_id: string; permiso_codigo: string }
export interface UsuarioT extends Maestro {
  username: string; nombres: string; apellidos: string; identificacion: string | null; email: string | null;
  telefono: string | null; password_hash: string; debe_cambiar_password: Generated<boolean>;
  password_cambiada_en: TsNull; intentos_fallidos: Generated<number>; bloqueado_hasta: TsNull;
  departamento_id: string | null; puesto_trabajo_id: string | null; especialidad_id: string | null;
  ultimo_acceso_en: TsNull;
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
  subido_por: string; subido_en: Auto<Date>;
}
type Num = ColumnType<string | null, number | string | null | undefined, number | string | null>;
export interface RegistroProduccionT {
  id: Auto<string>; maquina_id: string; turno_id: string | null; fecha_turno: ColumnType<string, string, string>;
  operador_id: string; hora_inicio: Ts; hora_fin: TsNull; contador_inicial: Num; contador_final: Num;
  volumen_producido: Num; unidad: Generated<string>; observaciones: string | null; origen_datos: Generated<string>;
  cerrado_por: string | null; creado_en: Auto<Date>; actualizado_en: Auto<Date>;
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
export interface EstadoSolicitudT { codigo: string; nombre: string; orden: number; obligatorio: boolean; es_espera: boolean; es_final: boolean; activo: boolean }
export interface TransicionEstadoT { desde: string; hasta: string }
export interface SolicitudT {
  id: Auto<string>; codigo: string; falla_id: string; maquina_id: string; prioridad: string; estado: string; descripcion: string;
  creada_por: string; creada_en: Auto<Date>; cerrada_en: TsNull; actualizado_en: Auto<Date>;
}
export interface SolicitudEspecialidadT { solicitud_id: string; especialidad_id: string }

export interface DB {
  planta: PlantaT; nave: NaveT; area: AreaT; departamento: DepartamentoT; puesto_trabajo: PuestoT;
  especialidad: EspecialidadT; turno: TurnoT; maquina: MaquinaT; permiso: PermisoT; rol: RolT;
  rol_permiso: RolPermisoT; usuario: UsuarioT; usuario_rol: UsuarioRolT; usuario_permiso: UsuarioPermisoT;
  usuario_alcance: UsuarioAlcanceT; responsabilidad: ResponsabilidadT; sesion: SesionT; evento: EventoT;
  auditoria: AuditoriaT;
  tipo_detencion: TipoDetencionT; archivo: ArchivoT; registro_produccion: RegistroProduccionT; detencion: DetencionT;
  falla: FallaT; estado_solicitud: EstadoSolicitudT; transicion_estado: TransicionEstadoT;
  solicitud_mantenimiento: SolicitudT; solicitud_especialidad: SolicitudEspecialidadT;
}
