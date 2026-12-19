import { z } from 'zod';
import { CODIGOS_PERMISO } from './permisos';

/** Esquemas de validación compartidos entre la API y las pantallas. */

const texto = (max: number) => z.string().trim().min(1, 'Campo obligatorio').max(max, `Máximo ${max} caracteres`);
const textoOpcional = (max: number) =>
  z.string().trim().max(max, `Máximo ${max} caracteres`).transform((v) => (v === '' ? null : v)).nullable().optional();
const codigo = (max = 20) =>
  z.string().trim().toUpperCase().regex(new RegExp(`^[A-Z0-9_-]{1,${max}}$`), `Solo letras, números, guion y guion bajo (máx. ${max})`);
const uuid = z.string().uuid('Identificador inválido');
const uuidOpcional = uuid.nullable().optional();
const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Formato HH:MM');

export const esquemaPassword = z
  .string()
  .min(10, 'La contraseña debe tener al menos 10 caracteres')
  .max(128, 'Máximo 128 caracteres')
  .regex(/[A-Za-z]/, 'Debe incluir al menos una letra')
  .regex(/\d/, 'Debe incluir al menos un número');

export const esquemaLogin = z.object({
  username: z.string().trim().toLowerCase().min(1, 'Ingrese su usuario').max(40),
  password: z.string().min(1, 'Ingrese su contraseña').max(128),
});

export const esquemaCambioPassword = z.object({
  actual: z.string().min(1).max(128),
  nueva: esquemaPassword,
});

/** Código SAP opcional: vacío = sin código. Se guarda tal cual (SAP distingue el formato que use la planta). */
const codigoSap = (patron: RegExp, mensaje: string) =>
  z.string().trim().regex(patron, mensaje).nullable().optional().or(z.literal('').transform(() => null));
/** Clase SAP: vacío = la estándar; sin enviar (instalación sin SAP) = se conserva la guardada. */
const claseSap = (largo: number, porDefecto: string) =>
  z.preprocess((v) => (v === '' || v === null ? porDefecto : v),
    z.string().trim().toUpperCase().regex(new RegExp(`^[A-Z0-9]{1,${largo}}$`), `Clase SAP: letras o números (máx. ${largo})`)).optional();

export const esquemaPlanta = z.object({
  codigo: codigo(),
  nombre: texto(120),
  direccion: textoOpcional(200),
  zona_horaria: z.string().trim().min(1).max(60).default('America/Santiago'),
  sap_centro: codigoSap(/^[A-Za-z0-9]{1,4}$/, 'Centro SAP: hasta 4 letras o números'),
  sap_grupo_planificacion: codigoSap(/^[A-Za-z0-9]{1,3}$/, 'Grupo de planificación SAP: hasta 3 letras o números'),
  sap_clase_aviso_falla: claseSap(2, 'M1'),
  sap_clase_orden_correctiva: claseSap(4, 'PM01'),
  sap_clase_orden_preventiva: claseSap(4, 'PM02'),
  sap_clase_orden_programada: claseSap(4, 'PM03'),
  /** Tiempo planificado del OEE: 24 h menos paradas planificadas (CALENDARIO) o solo con registro de producción abierto (REGISTRO). */
  oee_base: z.preprocess((v) => (v === '' || v === null ? 'CALENDARIO' : v), z.enum(['CALENDARIO', 'REGISTRO'])).default('CALENDARIO'),
});

export const esquemaNave = z.object({ planta_id: uuid, codigo: codigo(), nombre: texto(120), orden: z.coerce.number().int().min(0).max(9999).default(100) });
export const esquemaArea = z.object({ nave_id: uuid, codigo: codigo(), nombre: texto(120) });
export const esquemaDepartamento = z.object({ planta_id: uuid, nombre: texto(120) });
export const esquemaPuesto = z.object({ departamento_id: uuid, nombre: texto(120), descripcion: textoOpcional(500) });
export const esquemaEspecialidad = z.object({
  codigo: codigo(), nombre: texto(80),
  sap_puesto_trabajo: codigoSap(/^[A-Za-z0-9._-]{1,8}$/, 'Puesto de trabajo SAP: hasta 8 caracteres'),
});

export const esquemaTurno = z.object({
  planta_id: uuid,
  codigo: codigo(),
  nombre: texto(80),
  rotativo: z.preprocess((v) => (v === 'true' ? true : v === 'false' || v === '' ? false : v), z.boolean()).default(false),
  hora_inicio: hora.nullable().optional().or(z.literal('').transform(() => null)),
  hora_fin: hora.nullable().optional().or(z.literal('').transform(() => null)),
}).refine((t) => t.rotativo || (!!t.hora_inicio && !!t.hora_fin), { message: 'Un turno de horario fijo requiere hora de inicio y fin', path: ['hora_inicio'] })
  .refine((t) => !t.hora_inicio || t.hora_inicio !== t.hora_fin, { message: 'La hora de inicio y fin no pueden ser iguales', path: ['hora_fin'] })
  .transform((t) => (t.rotativo ? { ...t, hora_inicio: null, hora_fin: null } : t));

export const esquemaMaquina = z.object({
  area_id: uuid,
  codigo: codigo(30),
  nombre: texto(120),
  ubicacion: textoOpcional(200),
  fabricante: textoOpcional(120),
  modelo: textoOpcional(120),
  numero_serie: textoOpcional(120),
  fecha_instalacion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato AAAA-MM-DD').nullable().optional()
    .or(z.literal('').transform(() => null)),
  descripcion: textoOpcional(1000),
  // Producción bruta por golpes por minuto (Hartmann, Keyes): el operador informa los GPM y sus cambios.
  produccion_por_gpm: z.preprocess((v) => (v === 'true' ? true : v === 'false' || v === '' ? false : v), z.boolean()).default(false),
  /** Moldes: bandejas (piezas) que salen en cada golpe. Producción bruta en bandejas = golpes × moldes. */
  piezas_por_golpe: z.preprocess((v) => (v === '' || v === null || v === undefined ? 1 : v),
    z.coerce.number({ invalid_type_error: 'Ingrese un número' }).positive('Debe ser mayor que cero').max(10000)).default(1),
  /** Velocidad nominal (GPM estándar) para el rendimiento del OEE. Vacío = sin rendimiento ni OEE. */
  gpm_nominal: z.preprocess((v) => (v === '' || v === undefined ? null : v),
    z.coerce.number({ invalid_type_error: 'Ingrese un número' }).positive('Debe ser mayor que cero').max(1000, 'Máximo 1000 golpes por minuto').nullable()).default(null),
  /** Unidad de la velocidad: golpes por minuto (Hartmann, Keyes) o ciclos por minuto (TPM). */
  unidad_velocidad: z.preprocess((v) => (v === '' || v == null ? 'GOLPES' : v), z.enum(['GOLPES', 'CICLOS'])).default('GOLPES'),
  // Códigos SAP PM (exportación a SAP, v0.10.0).
  sap_equipo: codigoSap(/^[A-Za-z0-9._-]{1,18}$/, 'Equipo SAP: hasta 18 letras o números'),
  sap_ubicacion_tecnica: codigoSap(/^[A-Za-z0-9._\/-]{1,40}$/, 'Ubicación técnica SAP: hasta 40 caracteres (letras, números, - . /)'),
  sap_centro_coste: codigoSap(/^[A-Za-z0-9]{1,10}$/, 'Centro de coste SAP: hasta 10 letras o números'),
  sap_grupo_planificacion: codigoSap(/^[A-Za-z0-9]{1,3}$/, 'Grupo de planificación SAP: hasta 3 letras o números'),
});

/** Vinculación en bloque de máquinas con ubicaciones técnicas SAP (exportación IH06). */
export const esquemaAplicarUbicacionesSap = z.object({
  centro: codigoSap(/^[A-Za-z0-9]{1,4}$/, 'Centro SAP: hasta 4 letras o números'),
  asignaciones: z.array(z.object({
    maquina_id: uuid,
    ubicacion_tecnica: z.string().trim().regex(/^[A-Za-z0-9._\/-]{1,40}$/, 'Ubicación técnica inválida'),
    centro_coste: codigoSap(/^[A-Za-z0-9]{1,10}$/, 'Centro de coste inválido'),
    grupo_planificacion: codigoSap(/^[A-Za-z0-9]{1,3}$/, 'Grupo de planificación inválido'),
  })).min(1, 'Elija al menos una máquina').max(500),
});

export const TIPOS_RESPONSABILIDAD = [
  'SUPERVISOR_TURNO', 'SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO',
  'TECNICO_ELECTRICO', 'TECNICO_MECANICO', 'PREVENCIONISTA', 'RESPONSABLE_AREA',
] as const;

export const NOMBRES_RESPONSABILIDAD: Record<(typeof TIPOS_RESPONSABILIDAD)[number], string> = {
  SUPERVISOR_TURNO: 'Supervisor de turno',
  SUPERVISOR_ELECTRICO: 'Supervisor de electrocontrol',
  SUPERVISOR_MECANICO: 'Supervisor mecánico',
  TECNICO_ELECTRICO: 'Técnico eléctrico',
  TECNICO_MECANICO: 'Técnico mecánico',
  PREVENCIONISTA: 'Prevencionista',
  RESPONSABLE_AREA: 'Responsable de área',
};

export const esquemaResponsabilidad = z.object({
  usuario_id: uuid,
  tipo: z.enum(TIPOS_RESPONSABILIDAD),
  planta_id: uuid,
  nave_id: uuidOpcional,
  area_id: uuidOpcional,
  maquina_id: uuidOpcional,
  turno_id: uuidOpcional,
  especialidad_id: uuidOpcional,
  descripcion: textoOpcional(500),
});

export const esquemaAlcance = z.object({
  planta_id: uuid,
  nave_id: uuidOpcional,
  area_id: uuidOpcional,
  turno_id: uuidOpcional,
});

const usuarioBase = {
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, 'Usuario: 3 a 40 caracteres (letras minúsculas, números, punto, guion)'),
  nombres: texto(80),
  apellidos: texto(80),
  identificacion: textoOpcional(30),
  email: z.string().trim().email('Correo inválido').max(160).nullable().optional().or(z.literal('').transform(() => null)),
  telefono: textoOpcional(30),
  departamento_id: uuidOpcional,
  puesto_trabajo_id: uuidOpcional,
  especialidad_id: uuidOpcional,
  sap_numero_personal: codigoSap(/^[0-9]{1,8}$/, 'N° de personal SAP: hasta 8 dígitos'),
  roles: z.array(uuid).min(1, 'Asigne al menos un perfil'),
  alcances: z.array(esquemaAlcance).default([]),
};

export const esquemaUsuarioNuevo = z.object({ ...usuarioBase, password: esquemaPassword });
export const esquemaUsuarioEdicion = z.object(usuarioBase);

export const esquemaRol = z.object({
  codigo: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,40}$/, 'Código: 2 a 40 letras mayúsculas, números o guion bajo'),
  nombre: texto(80),
  descripcion: textoOpcional(300),
  permisos: z.array(z.enum(CODIGOS_PERMISO as [string, ...string[]])).default([]),
});

export const esquemaPermisosUsuario = z.object({
  permisos: z.array(z.object({
    codigo: z.enum(CODIGOS_PERMISO as [string, ...string[]]),
    concedido: z.boolean(),
  })),
});

export const esquemaActivo = z.object({ activo: z.boolean() });

export type Login = z.infer<typeof esquemaLogin>;

// ---------------------------------------------------------------------
// Etapa 2: producción, fallas y detenciones
// ---------------------------------------------------------------------
export const PRIORIDADES = ['BAJA', 'MEDIA', 'ALTA', 'CRITICA'] as const;
export const NOMBRES_PRIORIDAD: Record<(typeof PRIORIDADES)[number], string> = { BAJA: 'Baja', MEDIA: 'Media', ALTA: 'Alta', CRITICA: 'Crítica' };
export const ESTADOS_MAQUINA_REPORTE = ['DETENIDA', 'OPERANDO_RESTRINGIDA', 'OPERANDO'] as const;
export const NOMBRES_ESTADO_REPORTE: Record<(typeof ESTADOS_MAQUINA_REPORTE)[number], string> = {
  DETENIDA: 'Detenida', OPERANDO_RESTRINGIDA: 'Operando con restricción', OPERANDO: 'Operando normalmente',
};

const numeroContador = z.coerce.number().min(0, 'No puede ser negativo').max(999_999_999_999, 'Valor demasiado grande');

export const esquemaTipoDetencion = z.object({
  codigo: codigo(),
  nombre: texto(80),
  categoria: z.enum(['TECNICA', 'OPERACIONAL']),
  especialidad_id: uuidOpcional,
  solicitud_modo: z.enum(['SIEMPRE', 'NUNCA', 'OPCIONAL']),
  orden: z.coerce.number().int().min(0).max(9999).default(100),
  /** Detención planificada: no resta disponibilidad en el OEE (sale del tiempo planificado). Solo operacionales. */
  planificada: z.preprocess((v) => (v === 'true' ? true : v === 'false' || v === '' ? false : v), z.boolean()).default(false),
}).refine((t) => t.categoria === 'OPERACIONAL' || t.solicitud_modo !== 'NUNCA', {
  message: 'Una falla técnica debe poder generar solicitud de mantenimiento', path: ['solicitud_modo'],
}).refine((t) => !t.planificada || t.categoria === 'OPERACIONAL', {
  message: 'Una falla técnica nunca es una detención planificada', path: ['planificada'],
});

export const esquemaInicioProduccion = z.object({
  maquina_id: uuid,
  hora_inicio: z.string().datetime({ offset: true, message: 'Fecha y hora inválida' }).optional(),
  contador_inicial: numeroContador.nullable().optional(),
  unidad: z.string().trim().min(1).max(30).default('unidades'),
  observaciones: textoOpcional(1000),
  /** Golpes por minuto al iniciar: obligatorio en máquinas con producción por GPM. */
  gpm: z.coerce.number({ invalid_type_error: 'Ingrese los golpes por minuto' }).positive('Los golpes por minuto deben ser mayores que cero')
    .max(1000, 'Máximo 1000 golpes por minuto').nullable().optional(),
});

/**
 * Formato de fabricación (Tapa 20, Ovo 30, MZ calibre X, Bandeja palta...). Lo crean y asignan los jefes de turno.
 * Bandejas por golpe vacío = rigen los moldes de cada máquina. Colores: los que se pueden elegir al asignarlo.
 */
export const esquemaFormatoFabricacion = z.object({
  codigo: z.preprocess((v) => (v === '' ? undefined : v), codigo(30).optional()),
  nombre: texto(120),
  piezas_por_golpe: z.preprocess((v) => (v === '' ? null : v),
    z.coerce.number({ invalid_type_error: 'Ingrese un número' }).positive('Debe ser mayor que cero').max(10000, 'Máximo 10000').nullable().optional()),
  /** Velocidad nominal propia del formato (GPM). Vacío = rige la de la máquina. */
  gpm_nominal: z.preprocess((v) => (v === '' || v === undefined ? null : v),
    z.coerce.number({ invalid_type_error: 'Ingrese un número' }).positive('Debe ser mayor que cero').max(1000, 'Máximo 1000 golpes por minuto').nullable()).optional(),
  colores: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  maquinas: z.array(uuid).max(200).default([]),
  descripcion: textoOpcional(500),
  activo: z.boolean().default(true),
});

export const esquemaAsignarFormato = z.object({
  formato_id: uuid,
  color: z.string().trim().max(40).nullable().optional().transform((v) => v || null),
  observaciones: textoOpcional(500),
});

/** Cambio de golpes por minuto durante el registro. `desde` vacío = ahora (hora del servidor). */
export const esquemaCambioGpm = z.object({
  gpm: z.coerce.number({ invalid_type_error: 'Ingrese los golpes por minuto' }).positive('Los golpes por minuto deben ser mayores que cero')
    .max(1000, 'Máximo 1000 golpes por minuto'),
  desde: z.string().datetime({ offset: true, message: 'Fecha y hora inválida' }).optional(),
  observaciones: textoOpcional(500),
});

export const esquemaCierreProduccion = z.object({
  contador_final: numeroContador.nullable().optional(),
  volumen_producido: numeroContador.nullable().optional(),
  observaciones: textoOpcional(1000),
});

/** Rechazo de un registro de producción (bandejas o unidades no conformes). Lo registra solo control de calidad; da la calidad del OEE. */
export const esquemaRechazoCalidad = z.object({
  piezas_rechazadas: z.coerce.number({ invalid_type_error: 'Ingrese el rechazo' }).min(0, 'No puede ser negativo').max(999_999_999_999, 'Valor demasiado grande'),
  causa_rechazo: textoOpcional(300),
});

export const esquemaFalla = z.object({
  maquina_id: uuid,
  tipo_detencion_id: uuid,
  descripcion: z.string().trim().min(3, 'Describa la falla (mínimo 3 caracteres)').max(2000),
  prioridad: z.enum(PRIORIDADES),
  estado_maquina: z.enum(ESTADOS_MAQUINA_REPORTE),
  observaciones: textoOpcional(1000),
  requiere_mantenimiento: z.boolean().optional(),
  foto_id: uuidOpcional,
});

export const esquemaReanudar = z.object({
  observaciones: textoOpcional(500),
});

// ---------------------------------------------------------------------
// Etapa 3: mantenimiento
// ---------------------------------------------------------------------
const motivo = z.string().trim().min(3, 'Indique el motivo (mínimo 3 caracteres)').max(500);

/** PIN individual: 4 a 8 dígitos, no trivial. */
export const esquemaPin = z.string().regex(/^\d{4,8}$/, 'El PIN debe tener entre 4 y 8 dígitos')
  .refine((p) => !/^(\d)\1+$/.test(p), 'El PIN no puede repetir un solo dígito')
  .refine((p) => !'0123456789'.includes(p) && !'9876543210'.includes(p), 'El PIN no puede ser una secuencia');
export const esquemaDefinirPin = z.object({ password: z.string().min(1, 'Ingrese su contraseña').max(128), pin: esquemaPin });

/** Identificación del técnico en la máquina (6.4 / 6.5): contraseña o PIN. */
export const esquemaCredencial = z.object({
  password: z.string().max(128).optional(),
  pin: z.string().max(8).optional(),
}).refine((c) => !!c.password || !!c.pin, { message: 'Identifíquese con su contraseña o PIN', path: ['credencial'] });

export const esquemaMotivo = z.object({ motivo });
export const esquemaApoyo = z.object({ motivo, especialidad_id: uuidOpcional });
export const esquemaDerivar = z.object({ motivo, especialidad_id: uuid });
/** Aceptar: con iniciar=true el técnico queda en el lugar y comienza el tiempo de reparación (diagnóstico) en el mismo paso. */
export const esquemaAceptar = z.object({ iniciar: z.boolean().default(false) });
/** Tomar una solicitud que aceptó otro técnico que todavía no llega a la máquina. El motivo queda registrado. */
export const esquemaTomar = z.object({ motivo, iniciar: z.boolean().default(false) });
/** Supervisión (etapa 4): asignar un técnico responsable. Reasignar a otro técnico exige motivo. */
export const esquemaAsignar = z.object({ tecnico_id: uuid, motivo: z.string().trim().max(500).optional() });
/** Supervisión: cambiar la prioridad de una solicitud abierta, con motivo. */
export const esquemaPrioridad = z.object({ prioridad: z.enum(['BAJA', 'MEDIA', 'ALTA', 'CRITICA']), motivo });

export const esquemaLlegada = z.object({ credencial: esquemaCredencial, maquina_id: uuid, confirma_ubicacion: z.literal(true, { errorMap: () => ({ message: 'Confirme que está en el lugar' }) }) });

/** Estados que el técnico puede fijar durante la intervención. Las esperas exigen motivo (16.2). */
export const ESTADOS_INTERVENCION = ['DIAGNOSTICO', 'TRABAJO_EN_EJECUCION', 'ESPERA_AUTORIZACION', 'ESPERA_REPUESTOS'] as const;
export const esquemaCambioEstado = z.object({
  estado: z.enum(ESTADOS_INTERVENCION),
  motivo: z.string().trim().max(500).optional(),
}).refine((d) => !d.estado.startsWith('ESPERA') || (d.motivo ?? '').length >= 3, { message: 'Una espera requiere motivo', path: ['motivo'] });

export const esquemaRepuestoUsado = z.object({
  repuesto_id: uuidOpcional,
  descripcion: z.string().trim().max(200).optional(),
  cantidad: z.coerce.number().positive('Cantidad mayor que cero').max(1_000_000),
  unidad: z.string().trim().max(20).optional(),
}).refine((r) => !!r.repuesto_id || (r.descripcion ?? '').length >= 1, { message: 'Seleccione un repuesto o descríbalo', path: ['descripcion'] });

export const ESTADOS_FINALES = ['REPARADA', 'PROVISORIA'] as const;
export const NOMBRES_ESTADO_FINAL: Record<(typeof ESTADOS_FINALES)[number], string> = { REPARADA: 'Reparada', PROVISORIA: 'Reparación provisoria (requiere seguimiento)' };

export const esquemaFinalizar = z.object({
  credencial: esquemaCredencial,
  diagnostico: z.string().trim().min(3, 'Registre el diagnóstico').max(2000),
  causa: z.string().trim().min(3, 'Registre la causa').max(2000),
  trabajo_realizado: z.string().trim().min(3, 'Registre el trabajo realizado').max(4000),
  repuestos: z.array(esquemaRepuestoUsado).max(50).default([]),
  observaciones: textoOpcional(2000),
  estado_final: z.enum(ESTADOS_FINALES),
  fotos: z.array(uuid).max(10).default([]),
  retiro_candados: z.boolean().optional(),
  /** Entregar a producción en el mismo paso (queda pendiente la confirmación de puesta en marcha). */
  entregar: z.boolean().default(false),
});

export const esquemaEntrega = z.object({ credencial: esquemaCredencial, observaciones: textoOpcional(1000) });
export const esquemaPuestaEnMarcha = z.object({ observaciones: textoOpcional(1000) });

/** Permiso LOTO por trabajo: inicio de bloqueos (avisa a prevención), término, firma del prevencionista. */
export const esquemaIniciarBloqueos = z.object({ observaciones: textoOpcional(1000) });
export const esquemaTerminarBloqueos = z.object({
  candados: z.string().trim().min(1, 'Identifique los candados colocados').max(300),
  /**
   * Candado personal de quien declara los bloqueos (decisión 1 de la etapa 5). Obligatorio en fallas (el técnico de turno trabaja);
   * en órdenes, el técnico de turno solo bloquea y los ejecutores ponen su candado, así que es opcional.
   */
  candado_personal: z.string().trim().max(100).optional().transform((v) => v || undefined),
  llaves_en_caja: z.literal(true, { errorMap: () => ({ message: 'Confirme que dejó las llaves en la caja de bloqueo departamental' }) }),
  /** Caja de bloqueo departamental de este trabajo (v0.17.0): cada trabajo de la carta Gantt usa la suya. Obligatoria en órdenes. */
  caja_departamental: z.string().trim().max(100).optional().transform((v) => v || undefined),
  observaciones: textoOpcional(1000),
  /** III. Metodología de bloqueo del verificador LOTO (0.11.0). */
  metodologia: z.lazy(() => esquemaMetodologiaLoto),
  area_solicitante: textoOpcional(120), empresa: z.enum(['PLANTA', 'EECC']).optional().nullable(),
});
/** Bloqueo de un punto de aislamiento de la ficha, con verificación de energía cero (decisión 2 de la etapa 5). */
export const esquemaBloqueoPunto = z.object({
  punto_id: uuid,
  candado: z.string().trim().min(1, 'Identifique el candado o dispositivo').max(100),
  energia_cero: z.literal(true, { errorMap: () => ({ message: 'Confirme que verificó energía cero en el punto' }) }),
  verificacion: textoOpcional(1000), foto_id: uuidOpcional,
});
/**
 * Bloqueo pedido por otro (contratista o ejecutor de día), v0.16.0: el técnico de turno que solo bloquea registra únicamente
 * el número de candado de cada equipo de su especialidad que indica el procedimiento de prevención (un candado por equipo).
 */
export const esquemaCandadosBloqueo = z.object({
  puntos: z.array(z.object({ punto_id: uuid, candado: z.string().trim().max(100) })).max(100).default([])
    .transform((v) => v.filter((x) => x.candado.length > 0)),
  /** Sin procedimiento con equipos (Luis, 2026-12-19): el técnico indica qué bloqueó, un candado por cada equipo. */
  equipos: z.array(z.object({ equipo: z.string().trim().max(200), candado: z.string().trim().max(100) })).max(50).default([])
    .transform((v) => v.filter((x) => x.equipo.length > 0 || x.candado.length > 0))
    .superRefine((v, ctx) => { if (v.some((x) => !x.equipo || !x.candado)) ctx.addIssue({ code: 'custom', message: 'Cada equipo lleva su nombre y su número de candado' }); }),
  otra_especialidad: z.boolean().default(false),
  /** Caja de bloqueo departamental de este trabajo (v0.17.0): cada trabajo de la carta Gantt usa la suya. Obligatoria en órdenes. */
  caja_departamental: z.string().trim().max(100).optional().transform((v) => v || undefined),
  confirmado: z.literal(true, { errorMap: () => ({ message: 'Confirme que verificó energía cero y dejó las llaves en la caja de bloqueo departamental' }) }),
});
export const esquemaCandadoPersonal = z.object({ candado: z.string().trim().min(1, 'Identifique su candado personal').max(100) });
/** Bloqueo grupal de la carta Gantt: un permiso LOTO para varias órdenes de la misma máquina. */
/** Bloqueos de la carta Gantt (v0.17.0): un permiso LOTO por cada trabajo elegido, cada uno con su caja departamental. */
export const esquemaBloqueosPrograma = z.object({
  ordenes_ids: z.array(uuid).min(1, 'Elija los trabajos que necesitan bloqueo').max(60),
  observaciones: textoOpcional(1000),
});
export const esquemaRetiroPropio = z.object({
  credencial: esquemaCredencial,
  confirma_retiro: z.literal(true, { errorMap: () => ({ message: 'Confirme que retiró su candado personal' }) }),
});
/** Retiro excepcional de un candado ajeno (decisión 3 de la etapa 5): nunca automático, con dos aprobaciones. */
export const esquemaSolicitarRetiro = z.object({
  motivo: z.string().trim().min(5, 'Explique por qué se debe retirar el candado').max(2000),
  intento_ubicacion: z.string().trim().min(5, 'Registre cómo se intentó ubicar al trabajador').max(2000),
  area_verificada: z.literal(true, { errorMap: () => ({ message: 'Confirme que se verificó el área y que no hay personas expuestas' }) }),
});
export const esquemaAprobarRetiro = z.object({ credencial: esquemaCredencial, observaciones: textoOpcional(1000) });
export const esquemaEjecutarRetiro = z.object({
  credencial: esquemaCredencial,
  retiro_confirmado: z.literal(true, { errorMap: () => ({ message: 'Confirme que el candado fue retirado físicamente' }) }),
  observaciones: textoOpcional(1000),
});

export const esquemaFirmarLoto = z.object({
  credencial: esquemaCredencial,
  bloqueos_revisados: z.literal(true, { errorMap: () => ({ message: 'Confirme que revisó en terreno los bloqueos correspondientes' }) }),
  observaciones: textoOpcional(1000),
});

/**
 * LOTO autoverificado (decisión de planta): sin prevencionista activo en la planta (fuera de su horario), el técnico
 * autoriza su propio trabajo con motivo y re-identificación; prevención lo revisa después.
 */
export const esquemaAutoverificarLoto = z.object({
  credencial: esquemaCredencial,
  motivo: z.string().trim().min(3, 'Indique por qué no hay revisión de prevención').max(500),
  bloqueos_verificados: z.literal(true, { errorMap: () => ({ message: 'Confirme que verificó personalmente todos los bloqueos' }) }),
  observaciones: textoOpcional(1000),
});
export const esquemaRevisionLoto = z.object({
  resultado: z.enum(['CONFORME', 'OBSERVADO']),
  observaciones: z.string().trim().max(1000).optional().nullable(),
}).refine((r) => r.resultado === 'CONFORME' || (r.observaciones ?? '').length >= 3, { message: 'Describa la observación', path: ['observaciones'] });
export const esquemaConfiguracionLoto = z.object({
  autoverificacion_activa: z.boolean(),
  prevencion_dias: z.array(z.number().int().min(1).max(7)).max(7),
  prevencion_desde: z.string().regex(/^\d{2}:\d{2}$/, 'Hora inválida'),
  prevencion_hasta: z.string().regex(/^\d{2}:\d{2}$/, 'Hora inválida'),
}).refine((c) => c.prevencion_desde < c.prevencion_hasta, { message: 'La hora de término debe ser posterior a la de inicio', path: ['prevencion_hasta'] });

export const esquemaRepuesto = z.object({
  codigo: z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/, 'Código: letras, números, punto o guion (máx. 40)'),
  nombre: texto(120),
  unidad: z.string().trim().min(1).max(20).default('unidad'),
  descripcion: textoOpcional(500),
  sap_material: codigoSap(/^[A-Za-z0-9._-]{1,40}$/, 'Material SAP: hasta 40 letras o números'),
});

export const esquemaPoliticaAlerta = z.object({
  politicas: z.array(z.object({
    prioridad: z.enum(PRIORIDADES),
    repetir_seg: z.coerce.number().int().min(10, 'Mínimo 10 segundos').max(3600),
    escalar_seg: z.coerce.number().int().min(30, 'Mínimo 30 segundos').max(86400),
    max_repeticiones: z.coerce.number().int().min(1).max(200),
  })).length(4),
});

export const esquemaSuscripcionPush = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
});

/** Cambio puntual del calendario de turnos (feriado, cambio acordado). turno_id null = nadie trabaja ese horario. */
export const esquemaCambioCalendario = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida'),
  horario_id: uuid,
  turno_id: uuid.nullable(),
  motivo: z.string().trim().min(3, 'Indique el motivo').max(300),
});

// ---------------------------------------------------------------------
// Mantenimiento preventivo y planificado (sección 13, etapa 4)
// ---------------------------------------------------------------------
const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato AAAA-MM-DD');
export const FRECUENCIAS = ['DIARIA', 'SEMANAL', 'MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL', 'HORAS', 'CICLOS'] as const;
export const NOMBRES_FRECUENCIA: Record<(typeof FRECUENCIAS)[number], string> = {
  DIARIA: 'Diaria', SEMANAL: 'Semanal', MENSUAL: 'Mensual', TRIMESTRAL: 'Trimestral', SEMESTRAL: 'Semestral', ANUAL: 'Anual',
  HORAS: 'Por horas de funcionamiento', CICLOS: 'Por ciclos de producción',
};
export const esPorContador = (f: string) => f === 'HORAS' || f === 'CICLOS';

export const esquemaPlanPreventivo = z.object({
  maquina_id: uuid,
  titulo: z.string().trim().min(3, 'Mínimo 3 caracteres').max(200),
  descripcion: textoOpcional(4000),
  especialidad_id: uuidOpcional,
  responsable_id: uuidOpcional,
  frecuencia: z.enum(FRECUENCIAS),
  intervalo: z.coerce.number().int().min(1, 'Mínimo 1').max(1000000),
  duracion_estimada_min: z.coerce.number().int().min(1, 'Indique la duración estimada').max(10080),
  requiere_loto: z.boolean(),
  proxima_fecha: fecha.nullable().optional(),
  contador_base: z.coerce.number().min(0).nullable().optional(),
  aviso_dias: z.coerce.number().int().min(0).max(60).default(3),
  procedimiento_id: uuidOpcional,
  matriz_familia_id: uuidOpcional,
  procedimiento_familia_id: uuidOpcional,
  activo: z.boolean().optional(),
}).refine((d) => esPorContador(d.frecuencia) || !!d.proxima_fecha, { message: 'Indique la fecha de la primera ejecución', path: ['proxima_fecha'] });

const camposOrdenManual = z.object({
  maquina_id: uuid,
  titulo: z.string().trim().min(3, 'Mínimo 3 caracteres').max(200),
  descripcion: textoOpcional(4000),
  especialidad_id: uuidOpcional,
  responsable_id: uuidOpcional,
  fecha_programada: fecha,
  duracion_estimada_min: z.coerce.number().int().min(1).max(10080),
  requiere_loto: z.boolean(),
  programa_id: uuidOpcional,
  equipo: textoOpcional(120),
  ejecutores: textoOpcional(300),
  /** Personas que ejecutan el trabajo (además del responsable): reciben el aviso y ven la orden como propia. */
  ejecutores_ids: z.array(uuid).max(20).default([]),
  matriz_familia_id: uuidOpcional,
  procedimiento_familia_id: uuidOpcional,
  hora_inicio: z.string().regex(/^\d{2}:\d{2}$/, 'Formato HH:MM').nullable().optional(),
  hora_fin: z.string().regex(/^\d{2}:\d{2}$/, 'Formato HH:MM').nullable().optional(),
});
const horarioValido = (d: { hora_inicio?: string | null; hora_fin?: string | null }) => !d.hora_inicio || !d.hora_fin || d.hora_fin > d.hora_inicio;
const errorHorario = { message: 'La hora de término debe ser posterior al inicio', path: ['hora_fin'] };
export const esquemaOrdenManual = camposOrdenManual.refine(horarioValido, errorHorario);

/** Programa de mantención (carta Gantt de una detención programada). */
export const esquemaPrograma = z.object({
  titulo: z.string().trim().min(3, 'Mínimo 3 caracteres').max(200),
  fecha,
  descripcion: textoOpcional(2000),
  requisitos_produccion: z.array(z.string().trim().min(1).max(300)).max(50).default([]),
  archivo_id: uuidOpcional,
});

/** Importación de la carta Gantt: el supervisor confirma el programa y las órdenes que revisó (nada se crea sin confirmación). */
export const esquemaAnalizarCarta = z.object({ archivo_id: uuid });
export const esquemaConfirmarCarta = z.object({
  programa: esquemaPrograma,
  ordenes: z.array(camposOrdenManual.extend({ carta_fila: z.coerce.number().int().min(1).max(10000).nullable().optional() }).refine(horarioValido, errorHorario))
    .min(1, 'Incluya al menos un trabajo').max(300),
  /**
   * Lo que el supervisor decidió donde la carta no alcanzaba (v0.8.0): SIGI lo recuerda para las próximas cartas.
   * contexto = máquinas que nombra la carta (las devuelve el análisis).
   */
  aprendizaje: z.object({
    contexto: z.array(uuid).max(50).default([]),
    tareas: z.array(z.object({ equipo: z.string().trim().max(300).nullable(), descripcion: z.string().trim().min(1).max(500), maquina_id: uuid })).max(300).default([]),
    personas: z.array(z.object({ texto: z.string().trim().min(1).max(120), usuario_id: uuid })).max(100).default([]),
  }).optional(),
});
export const esquemaOlvidarConocimiento = z.object({ motivo: z.string().trim().max(300).optional() });

export const esquemaLectura = z.object({
  maquina_id: uuid, tipo: z.enum(['HORAS', 'CICLOS']), valor: z.coerce.number().min(0, 'La lectura no puede ser negativa'), observaciones: textoOpcional(500),
});
export const esquemaAsignarOrden = z.object({ responsable_id: uuid });
export const esquemaEjecutoresOrden = z.object({ ejecutores_ids: z.array(uuid).max(20) });
export const esquemaSeguridadOrden = z.object({ matriz_familia_id: uuidOpcional, procedimiento_familia_id: uuidOpcional });
export const esquemaReprogramar = z.object({ fecha_programada: fecha, motivo });
export const esquemaCerrarOrden = z.object({ motivo });
export const esquemaTerminarOrden = z.object({
  credencial: esquemaCredencial,
  trabajo_realizado: z.string().trim().min(3, 'Registre el trabajo realizado').max(4000),
  observaciones: textoOpcional(2000),
  contador_valor: z.coerce.number().min(0).nullable().optional(),
  repuestos: z.array(esquemaRepuestoUsado).max(50).default([]),
  retiro_candados: z.boolean().optional(),
});

// ---------------------------------------------------------------------
// Etapa 5: prevención de riesgos (9.1, 9.2) y ficha LOTO por máquina (10)
// ---------------------------------------------------------------------
export const TIPOS_ENERGIA = ['ELECTRICA', 'NEUMATICA', 'HIDRAULICA', 'MECANICA', 'TERMICA', 'ALMACENADA', 'QUIMICA', 'GRAVITACIONAL', 'GAS', 'VAPOR', 'OTRA'] as const;
export const NOMBRES_ENERGIA: Record<(typeof TIPOS_ENERGIA)[number], string> = {
  ELECTRICA: 'Eléctrica', NEUMATICA: 'Neumática', HIDRAULICA: 'Hidráulica', MECANICA: 'Mecánica', TERMICA: 'Térmica',
  ALMACENADA: 'Residual o almacenada (resortes, condensadores, acumuladores)', QUIMICA: 'Química', GRAVITACIONAL: 'Gravitacional', GAS: 'Gas', VAPOR: 'Vapor', OTRA: 'Otra',
};
export const NOMBRES_ESTADO_DOCUMENTO = { BORRADOR: 'Borrador', VIGENTE: 'Vigente', OBSOLETA: 'Obsoleta' } as const;

const textoReq = (min: number, max: number, msg = `Mínimo ${min} caracteres`) => z.string().trim().min(min, msg).max(max);

export const esquemaPeligro = z.object({
  peligro: textoReq(2, 500), riesgo: textoReq(2, 500),
  probabilidad: z.coerce.number().int().min(1).max(5), consecuencia: z.coerce.number().int().min(1).max(5),
  controles: textoReq(2, 2000, 'Defina los controles'), medidas_preventivas: textoOpcional(2000), responsable: textoOpcional(200),
});
export const esquemaMatriz = z.object({
  titulo: textoReq(3, 200), actividad: textoOpcional(300), descripcion: textoOpcional(4000),
  maquinas: z.array(uuid).max(200).default([]),
  peligros: z.array(esquemaPeligro).max(200).default([]),
});
export const esquemaPublicar = z.object({ motivo_cambio: textoOpcional(1000) });

export const esquemaProcedimiento = z.object({
  nombre_actividad: textoReq(3, 200), descripcion: textoOpcional(4000), equipos: textoOpcional(2000), herramientas: textoOpcional(2000),
  riesgos: textoOpcional(4000), epp: textoOpcional(2000),
  secuencia: z.array(z.string().trim().min(2, 'Paso vacío').max(1000)).max(100).default([]),
  medidas_preventivas: textoOpcional(4000), condiciones_seguridad: textoOpcional(4000), responsables: textoOpcional(1000),
  archivo_id: uuidOpcional, matriz_familia_id: uuidOpcional,
  maquinas: z.array(uuid).max(200).default([]),
  // Tarea tipo (v0.9.0): energías y puntos a bloquear y permisos de trabajo que exige, definidos por prevención.
  energias: z.array(z.enum(TIPOS_ENERGIA)).max(TIPOS_ENERGIA.length).default([]),
  puntos: z.array(uuid).max(200).default([]),
  tipos_permiso: z.array(uuid).max(20).default([]),
});

export const esquemaFichaLoto = z.object({
  energias: z.array(z.enum(TIPOS_ENERGIA)).max(TIPOS_ENERGIA.length),
  otras_energias: textoOpcional(500), observaciones: textoOpcional(4000), obligatoria: z.boolean().default(false),
});
export const esquemaPuntoAislamiento = z.object({
  codigo: z.string().trim().regex(/^[A-Za-z0-9._/-]{1,40}$/, 'Use letras, números, punto, guion o barra (máx. 40)'),
  orden: z.coerce.number().int().min(1).max(999).default(1),
  ubicacion: textoReq(2, 300), descripcion: textoReq(2, 1000), tipo_energia: z.enum(TIPOS_ENERGIA), dispositivo: textoReq(2, 300),
  foto_id: uuidOpcional, instrucciones: textoReq(3, 4000, 'Indique cómo aislar'), metodo_verificacion: textoReq(3, 2000, 'Indique cómo verificar energía cero'),
  activo: z.boolean().default(true),
  /** Parte de la máquina (v0.17.0): moldeadora, secador, stacker... Un trabajo bloquea solo la parte que interviene. */
  parte: textoOpcional(80),
});

// ------------------------------------------------------------------ Permisos de trabajo (9.3; decisión 4 de la etapa 5)
const listaTextos = (max: number) => z.array(z.string().trim().min(1).max(300)).max(max).default([]);
export const ROLES_FIRMA_PERMISO = ['SOLICITANTE', 'SUPERVISOR', 'ENCARGADO_AREA'] as const;
export const NOMBRES_ROL_FIRMA: Record<(typeof ROLES_FIRMA_PERMISO)[number], string> = {
  SOLICITANTE: 'Solicitante del servicio (quien pidió el permiso)', SUPERVISOR: 'Supervisor CHIMOLSA a cargo', ENCARGADO_AREA: 'Encargado del área (toma conocimiento)',
};
export const esquemaTipoPermisoTrabajo = z.object({
  codigo: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,30}$/, 'Use mayúsculas, números o _ (2 a 30)'),
  nombre: textoReq(3, 120), descripcion: textoOpcional(2000), exige_loto: z.boolean().default(false),
  requisitos: listaTextos(40), documentos: listaTextos(20),
  vigencia_horas: z.coerce.number().int().min(1, 'Mínimo 1 hora').max(168, 'Máximo 168 horas').default(12),
  activo: z.boolean().default(true),
  // Formato en papel de prevención (0.11.0).
  formato: textoOpcional(200), nota: textoOpcional(1000),
  examen_trabajador: z.string().trim().max(120).optional().nullable().transform((v) => (v && v.length >= 3 ? v : null)),
  declaracion_trabajador: z.string().trim().max(1000).optional().nullable().transform((v) => (v && v.length >= 3 ? v : null)),
  mediciones_atmosfera: z.boolean().default(false),
  vigilancia_minutos: z.union([z.coerce.number().int().min(1).max(480), z.null()]).optional().transform((v) => v ?? null),
  firmas: z.array(z.object({ rol: z.enum(ROLES_FIRMA_PERMISO), etiqueta: textoReq(3, 120) })).max(3).default([])
    .refine((f) => new Set(f.map((x) => x.rol)).size === f.length, 'Cada firma se pide una sola vez'),
  cierre_preguntas: z.array(z.string().trim().min(3).max(300)).min(1, 'Indique al menos una pregunta de la verificación final').max(10)
    .default(['La faena finalizó sin incidentes']),
});
const camposPermisoTrabajo = {
  descripcion: textoReq(3, 2000, 'Describa el trabajo'), ubicacion: textoOpcional(300),
  inicio_previsto: z.coerce.date({ errorMap: () => ({ message: 'Fecha y hora inválidas' }) }),
  fin_previsto: z.coerce.date({ errorMap: () => ({ message: 'Fecha y hora inválidas' }) }),
  /** Cada medida de control se responde SÍ o N/A, como en el formato; `cumple` se mantiene por compatibilidad (true = SÍ). */
  requisitos: z.array(z.object({ requisito: z.string().trim().min(1).max(300), cumple: z.boolean().optional(), respuesta: z.enum(['SI', 'NA']).optional().nullable() }))
    .max(40).default([]),
  trabajadores_ids: z.array(uuid).max(30).default([]),
  /** Examen del formato (altura física, espacio confinado, calificado) por trabajador: { usuario_id: true | false }. */
  examenes: z.record(uuid, z.boolean()).default({}),
  n_apts: textoOpcional(60), departamento_solicitante: textoOpcional(120),
  personal: z.enum(['PROPIO', 'CONTRATISTA']).default('PROPIO'), empresa_contratista: textoOpcional(200), otra_medida: textoOpcional(500),
  archivos: z.array(z.object({ archivo_id: uuid, descripcion: z.string().trim().min(1, 'Indique qué documento es').max(200) })).max(20).default([]),
};
export const esquemaPermisoTrabajo = z.object({
  tipo_id: uuid, maquina_id: uuidOpcional, solicitud_id: uuidOpcional, orden_id: uuidOpcional, ...camposPermisoTrabajo,
}).refine((d) => !(d.solicitud_id && d.orden_id), { message: 'Asocie el permiso a una falla o a una orden, no a ambas', path: ['orden_id'] })
  .refine((d) => d.fin_previsto > d.inicio_previsto, { message: 'El término debe ser posterior al inicio', path: ['fin_previsto'] });
export const esquemaCorregirPermisoTrabajo = z.object(camposPermisoTrabajo)
  .refine((d) => d.fin_previsto > d.inicio_previsto, { message: 'El término debe ser posterior al inicio', path: ['fin_previsto'] });
export const esquemaAutorizarPermisoTrabajo = z.object({
  credencial: esquemaCredencial,
  revisado: z.literal(true, { errorMap: () => ({ message: 'Confirme que revisó la documentación y las condiciones en terreno' }) }),
  vigencia_horas: z.coerce.number().int().min(1).max(168).optional(),
  observaciones: textoOpcional(1000),
});
export const esquemaCerrarPermisoTrabajo = z.object({
  credencial: esquemaCredencial,
  area_normalizada: z.literal(true, { errorMap: () => ({ message: 'Confirme que el trabajo terminó y el área quedó normalizada' }) }),
  observaciones: textoOpcional(1000),
  /** Verificación final del formato: una respuesta por pregunta del tipo. */
  cierre_respuestas: z.array(z.object({ pregunta: z.string().trim().min(1).max(300), respuesta: z.enum(['SI', 'NO', 'NA']) })).max(10).default([]),
  termino_faena: z.coerce.date().optional(),
  vigilancia_inicio: z.coerce.date().optional(), vigilancia_termino: z.coerce.date().optional(),
});
/** Firma de autorización de un rol del formato (supervisor solicitante, supervisor CHIMOLSA, encargado del área). */
export const esquemaFirmaPermisoTrabajo = z.object({
  rol: z.enum(ROLES_FIRMA_PERMISO), credencial: esquemaCredencial,
  conforme: z.literal(true, { errorMap: () => ({ message: 'Confirme que revisó las medidas de control y las condiciones del trabajo' }) }),
  observaciones: textoOpcional(1000),
});
/** Firma del trabajador que realizará el trabajo (nombre y firma del formato), con la declaración del tipo si la tiene. */
export const esquemaFirmaTrabajadorPermiso = z.object({
  credencial: esquemaCredencial,
  conoce_riesgos: z.literal(true, { errorMap: () => ({ message: 'Confirme que conoce los riesgos y medidas de control de la actividad' }) }),
  declaracion: z.boolean().default(false),
});
/** Medición de atmósfera (espacio confinado). Límites del formato: O2 18,5 a 23,5 %; 0 % LIE; CO 0 ppm; H2S 0 ppm. */
export const esquemaMedicionAtmosfera = z.object({
  medido_en: z.coerce.date({ errorMap: () => ({ message: 'Hora inválida' }) }),
  o2: z.coerce.number().min(0).max(100), lie: z.coerce.number().min(0).max(100), co: z.coerce.number().min(0).max(100000), h2s: z.coerce.number().min(0).max(100000),
  otro: textoOpcional(200),
});
export const LIMITES_ATMOSFERA = { o2_min: 18.5, o2_max: 23.5, lie: 0, co: 0, h2s: 0 } as const;

// ------------------------------------------------------------------ Verificador LOTO (formato de prevención V 0.2)
export const PREGUNTAS_METODOLOGIA_LOTO = [
  'Preparación del apagado: ¿existe coordinación con el área a cargo del equipo o máquina a intervenir?',
  'Apagado del equipo: ¿la máquina o equipo se apagó o desconectó mediante lo establecido en el procedimiento y de manera sistemática para evitar riesgos de accidentes?',
  'Aislamiento de energía: ¿es posible aislar las energías asociadas al equipo a través del cierre de válvulas, breaker y dispositivos?',
  'Bloqueo y etiquetado de energía: ¿están instalados todos los dispositivos de bloqueo y etiquetado de energías de acuerdo a las cartillas LOTO?',
  'Gestión de energías residuales: ¿se realizó la liberación, descompresión, desconexión y/o limitación de energías almacenadas o residuales?',
  'Verificación de energía "0" (try out): ¿se verificó la inexistencia de energía en la máquina a través de una acción de intento de encendido, apertura de válvulas, entre otras?',
] as const;
export const PREGUNTAS_CIERRE_LOTO = [
  '¿Todo el personal involucrado retiró sus candados y dispositivos de bloqueo y etiquetado de energía?',
  '¿Se informó al personal afectado y a la jefatura sobre el término del bloqueo?',
  '¿Se logró energizar la máquina/equipo de manera correcta sin presentar fallas ni incidentes?',
] as const;
const respuestaSiNoNa = z.enum(['SI', 'NO', 'NA']);
/**
 * III. Metodología de bloqueo: las 6 preguntas del verificador. Ninguna puede quedar en NO (se corrige antes de declarar los bloqueos);
 * el bloqueo y etiquetado (4) y la verificación de energía cero (6) deben ser SÍ; un N/A se explica en la observación.
 */
export const esquemaMetodologiaLoto = z.array(z.object({ n: z.number().int().min(1).max(6), respuesta: respuestaSiNoNa, observacion: textoOpcional(500) }))
  .length(6, 'Responda las 6 preguntas de la metodología de bloqueo')
  .superRefine((m, ctx) => {
    if (new Set(m.map((x) => x.n)).size !== 6) ctx.addIssue({ code: 'custom', message: 'Responda las 6 preguntas de la metodología de bloqueo' });
    for (const x of m) {
      if (x.respuesta === 'NO') ctx.addIssue({ code: 'custom', message: `Pregunta ${x.n} en NO: corrija la condición antes de declarar los bloqueos terminados` });
      if ((x.n === 4 || x.n === 6) && x.respuesta !== 'SI') ctx.addIssue({ code: 'custom', message: `La pregunta ${x.n} (${x.n === 4 ? 'bloqueo y etiquetado' : 'energía cero'}) debe ser SÍ` });
      if (x.respuesta === 'NA' && !x.observacion) ctx.addIssue({ code: 'custom', message: `Explique en la observación por qué la pregunta ${x.n} no aplica` });
    }
  })
  .transform((m) => [...m].sort((a, b) => a.n - b.n).map((x) => ({ n: x.n, respuesta: x.respuesta, observacion: x.observacion ?? null })));
export const esquemaEncabezadoLoto = z.object({ area_solicitante: textoOpcional(120), empresa: z.enum(['PLANTA', 'EECC']).optional().nullable() });
export const ROLES_FIRMA_LOTO = ['SUPERVISOR_TRABAJO', 'SOLICITANTE_SERVICIO'] as const;
export const esquemaFirmaVerificadorLoto = z.object({ rol: z.enum(ROLES_FIRMA_LOTO), credencial: esquemaCredencial, observaciones: textoOpcional(1000) });
export const esquemaCierreVerificadorLoto = z.object({
  credencial: esquemaCredencial,
  respuestas: z.array(z.object({ n: z.number().int().min(2).max(3), respuesta: respuestaSiNoNa, informacion: textoOpcional(500) })).length(2, 'Responda las preguntas 2 y 3 del cierre')
    .superRefine((r, ctx) => {
      if (new Set(r.map((x) => x.n)).size !== 2) ctx.addIssue({ code: 'custom', message: 'Responda las preguntas 2 y 3 del cierre' });
      for (const x of r) if (x.respuesta !== 'SI' && !x.informacion) ctx.addIssue({ code: 'custom', message: `Indique la información de la pregunta ${x.n} (respuesta ${x.respuesta === 'NO' ? 'NO' : 'N/A'})` });
    }),
  observaciones: textoOpcional(2000),
});

// ------------------------------------------------------------------ Contratistas (sección 11, etapa 6)
/** Normaliza un RUT chileno a "12345678-K" (sin puntos, guion y dígito en mayúscula). */
export function normalizarRut(v: string): string {
  const limpio = v.replace(/[.\s]/g, '').replace(/‐|–/g, '-').toUpperCase();
  const sin = limpio.replace('-', '');
  return sin.length >= 2 ? `${sin.slice(0, -1)}-${sin.slice(-1)}` : limpio;
}
/** Valida el dígito verificador (módulo 11). */
export function rutValido(v: string): boolean {
  const r = normalizarRut(v);
  if (!/^[0-9]{1,8}-[0-9K]$/.test(r)) return false;
  const [cuerpo, dv] = r.split('-') as [string, string];
  let s = 0; let m = 2;
  for (let i = cuerpo.length - 1; i >= 0; i -= 1) { s += Number(cuerpo[i]) * m; m = m === 7 ? 2 : m + 1; }
  const x = 11 - (s % 11);
  return (x === 11 ? '0' : x === 10 ? 'K' : String(x)) === dv;
}
export const esquemaRut = z.string().trim().transform(normalizarRut).refine(rutValido, 'RUT inválido');
export const esquemaEmpresaContratista = z.object({
  rut: esquemaRut, razon_social: textoReq(2, 200), nombre_fantasia: textoOpcional(200), giro: textoOpcional(200),
  contacto_nombre: textoReq(2, 200), contacto_telefono: textoOpcional(40),
  contacto_correo: z.string().trim().email('Correo inválido').max(200).nullable().optional().or(z.literal('').transform(() => null)),
  observaciones: textoOpcional(2000),
});
export const esquemaEstadoEmpresa = z.object({ estado: z.enum(['ACTIVA', 'SUSPENDIDA']), motivo: textoOpcional(500) });
export const esquemaTrabajadorContratista = z.object({
  rut: esquemaRut, nombres: textoReq(1, 120), apellidos: textoReq(1, 120), cargo: textoOpcional(120), telefono: textoOpcional(40),
  induccion_vigente_hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato AAAA-MM-DD').nullable().optional(),
  activo: z.boolean().default(true), observaciones: textoOpcional(1000),
});
export const esquemaDocumentoContratista = z.object({
  archivo_id: uuid, descripcion: textoReq(2, 200), trabajador_id: uuidOpcional,
  vence_en: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato AAAA-MM-DD').nullable().optional(),
});

/** Trabajo de contratista programado por la planta (etapa 6, 11.1). El código de acceso lo genera SIGI. */
export const esquemaTrabajoContratista = z.object({
  empresa_id: uuid, responsable_id: uuid, maquina_id: uuid,
  // Todos los permisos de trabajo que exige (v0.9.0). Los que pide la tarea tipo de prevención se agregan solos y no se quitan.
  tipos_permiso: z.array(uuid).max(20).default([]),
  tipo_permiso_id: uuidOpcional, // compatibilidad: un solo tipo (versiones anteriores a 0.9.0)
  titulo: z.string().trim().min(3, 'Mínimo 3 caracteres').max(200), descripcion: textoOpcional(4000), ubicacion: textoOpcional(300),
  inicio_previsto: z.string().datetime({ offset: true, message: 'Fecha y hora inválidas' }), fin_previsto: z.string().datetime({ offset: true, message: 'Fecha y hora inválidas' }),
  requiere_loto: z.boolean().default(false), especialidad_id: uuidOpcional, matriz_familia_id: uuidOpcional, procedimiento_familia_id: uuidOpcional,
}).refine((d) => new Date(d.fin_previsto) > new Date(d.inicio_previsto), { message: 'El término debe ser posterior al inicio', path: ['fin_previsto'] });
export const esquemaAnularTrabajoContratista = z.object({ motivo: z.string().trim().min(3, 'Indique el motivo').max(500) });

/** Portal externo: ingreso con RUT del responsable y código temporal del trabajo. */
export const esquemaIngresoPortal = z.object({
  rut: esquemaRut, codigo: z.string().trim().toUpperCase().transform((c) => c.replace(/[^A-Z0-9]/g, '')).pipe(z.string().length(8, 'Código de 8 caracteres')),
});
/** Envío de la solicitud de trabajo desde el portal (11.1): personal, declaración de instrucción y observaciones. */
export const esquemaEnvioPortal = z.object({
  trabajadores_ids: z.array(uuid).min(1, 'Indique quiénes trabajan').max(50),
  instruccion_declarada: z.literal(true, { errorMap: () => ({ message: 'Declare que el personal conoce la matriz de riesgo y el procedimiento' }) }),
  requisitos: z.array(z.object({ requisito: z.string().max(300), cumple: z.boolean().optional(), respuesta: z.enum(['SI', 'NA']).optional().nullable() })).max(50).default([]),
  observaciones: textoOpcional(2000),
});
/** Una empresa nueva pide su registro desde el portal; la planta la revisa y aprueba. */
export const esquemaRegistroEmpresaPortal = z.object({
  empresa: esquemaEmpresaContratista.omit({ observaciones: true }),
  responsable: z.object({ rut: esquemaRut, nombres: textoReq(1, 120), apellidos: textoReq(1, 120), cargo: textoOpcional(120), telefono: textoOpcional(40) }),
  motivo: textoReq(3, 1000),
});

/** Candado personal del trabajador contratista: lo registra y retira él mismo en el portal con su RUT (decisión de Luis Sibada). */
export const esquemaCandadoPortal = z.object({ rut: esquemaRut, candado: z.string().trim().min(1, 'Identifique su candado personal').max(100) });
export const esquemaRetiroCandadoPortal = z.object({
  rut: esquemaRut,
  confirma_retiro: z.literal(true, { errorMap: () => ({ message: 'Confirme que retiró su candado personal de la caja' }) }),
});
/** FINALIZAR TRABAJO (11.4): trabajo realizado, observaciones y confirmación de área ordenada; las evidencias se suben aparte. */
export const esquemaFinalizarPortal = z.object({
  trabajo_realizado: z.string().trim().min(3, 'Describa el trabajo realizado').max(4000),
  observaciones: textoOpcional(2000),
  area_ordenada: z.literal(true, { errorMap: () => ({ message: 'Confirme que retiró herramientas, materiales y residuos del área' }) }),
});
/** Inspección final y recepción del área por la planta (11.4), con clave o PIN. */
export const esquemaRecibirArea = z.object({
  credencial: esquemaCredencial,
  area_inspeccionada: z.literal(true, { errorMap: () => ({ message: 'Confirme que inspeccionó el área y el equipo' }) }),
  observaciones: textoOpcional(2000),
});

/** Nombres de la unidad de velocidad de una máquina: golpes por minuto (GPM) o ciclos por minuto (CPM, TPM). */
export function unidadVelocidad(u: string | null | undefined) {
  return u === 'CICLOS'
    ? { sigla: 'CPM', plural: 'ciclos', singular: 'ciclo', nombre: 'ciclos por minuto' }
    : { sigla: 'GPM', plural: 'golpes', singular: 'golpe', nombre: 'golpes por minuto' };
}
