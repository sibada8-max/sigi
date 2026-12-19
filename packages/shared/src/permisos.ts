/**
 * Catálogo de permisos de SIGI.
 *
 * Cada permiso es un código atómico. Los roles agrupan permisos y un usuario puede
 * recibir permisos individuales (concedidos o denegados). La denegación individual prevalece.
 *
 * `etapa` indica en qué etapa del plan se implementa la función que el permiso protege.
 * Los permisos de etapas futuras existen en el catálogo para que los roles se puedan
 * configurar desde ya, pero la interfaz los muestra como "pendiente" hasta que su etapa exista.
 */
export interface DefinicionPermiso {
  codigo: string;
  modulo: string;
  descripcion: string;
  etapa: number;
}

export const PERMISOS = [
  // Administración (etapa 1)
  { codigo: 'admin.usuarios.ver', modulo: 'Administración', descripcion: 'Ver usuarios', etapa: 1 },
  { codigo: 'admin.usuarios.gestionar', modulo: 'Administración', descripcion: 'Crear, modificar, desactivar usuarios y restablecer contraseñas', etapa: 1 },
  { codigo: 'admin.roles.gestionar', modulo: 'Administración', descripcion: 'Crear perfiles y configurar permisos por rol y por usuario', etapa: 1 },
  { codigo: 'admin.estructura.gestionar', modulo: 'Administración', descripcion: 'Gestionar plantas, naves, áreas, departamentos, puestos y especialidades', etapa: 1 },
  { codigo: 'admin.turnos.gestionar', modulo: 'Administración', descripcion: 'Gestionar turnos', etapa: 1 },
  { codigo: 'admin.maquinas.gestionar', modulo: 'Administración', descripcion: 'Crear y modificar máquinas', etapa: 1 },
  { codigo: 'admin.responsabilidades.gestionar', modulo: 'Administración', descripcion: 'Asignar supervisores, técnicos y responsabilidades', etapa: 1 },
  { codigo: 'admin.notificaciones.configurar', modulo: 'Administración', descripcion: 'Configurar reglas de notificación y escalamiento', etapa: 3 },
  { codigo: 'admin.tipos_detencion.gestionar', modulo: 'Administración', descripcion: 'Configurar los tipos de detención y falla', etapa: 2 },
  { codigo: 'admin.contratistas.gestionar', modulo: 'Administración', descripcion: 'Gestionar empresas contratistas', etapa: 6 },

  // Activos y consulta general (etapa 1)
  { codigo: 'maquinas.ver', modulo: 'Activos', descripcion: 'Ver máquinas dentro de su alcance', etapa: 1 },
  { codigo: 'maquinas.ver_todas', modulo: 'Activos', descripcion: 'Ver todas las máquinas de la planta sin restricción de alcance', etapa: 1 },
  { codigo: 'auditoria.ver', modulo: 'Auditoría', descripcion: 'Consultar eventos e historial de auditoría', etapa: 1 },

  // Producción (etapa 2)
  { codigo: 'produccion.registrar', modulo: 'Producción', descripcion: 'Registrar producción', etapa: 2 },
  { codigo: 'produccion.ver', modulo: 'Producción', descripcion: 'Consultar registros de producción', etapa: 2 },
  { codigo: 'falla.registrar', modulo: 'Producción', descripcion: 'Notificar fallas y detenciones', etapa: 2 },
  { codigo: 'produccion.formato.asignar', modulo: 'Producción', descripcion: 'Crear formatos de fabricación y asignarlos a las máquinas (jefe de turno)', etapa: 2 },
  { codigo: 'puesta_marcha.confirmar', modulo: 'Producción', descripcion: 'Confirmar la puesta en marcha de una máquina', etapa: 2 },
  { codigo: 'calidad.rechazo.registrar', modulo: 'Calidad', descripcion: 'Registrar el rechazo de producción por máquina y turno (control de calidad)', etapa: 2 },

  // Mantenimiento (etapa 3)
  { codigo: 'solicitud.ver', modulo: 'Mantenimiento', descripcion: 'Consultar solicitudes de mantenimiento', etapa: 2 },
  { codigo: 'solicitud.atender', modulo: 'Mantenimiento', descripcion: 'Aceptar, rechazar, derivar y ejecutar intervenciones', etapa: 3 },
  { codigo: 'solicitud.asignar', modulo: 'Mantenimiento', descripcion: 'Asignar técnicos y priorizar intervenciones', etapa: 4 },
  { codigo: 'preventivo.gestionar', modulo: 'Mantenimiento', descripcion: 'Programar mantenimiento preventivo', etapa: 4 },
  { codigo: 'orden.ejecutar', modulo: 'Mantenimiento', descripcion: 'Ejecutar órdenes de trabajo preventivas y programadas', etapa: 4 },
  { codigo: 'repuestos.gestionar', modulo: 'Mantenimiento', descripcion: 'Gestionar repuestos e inventario', etapa: 3 },

  // Supervisión e indicadores
  { codigo: 'supervision.panel', modulo: 'Supervisión', descripcion: 'Ver el panel general de planta', etapa: 4 },
  { codigo: 'indicadores.ver', modulo: 'Indicadores', descripcion: 'Ver dashboards e indicadores', etapa: 7 },
  { codigo: 'reportes.exportar', modulo: 'Indicadores', descripcion: 'Exportar reportes a Excel y PDF, y los archivos para cargar en SAP PM', etapa: 4 },

  // Prevención de riesgos y LOTO (etapa 5)
  { codigo: 'prevencion.matrices.gestionar', modulo: 'Prevención', descripcion: 'Crear y versionar matrices de riesgo', etapa: 5 },
  { codigo: 'prevencion.procedimientos.gestionar', modulo: 'Prevención', descripcion: 'Crear y versionar procedimientos de trabajo', etapa: 5 },
  { codigo: 'permiso_trabajo.solicitar', modulo: 'Prevención', descripcion: 'Solicitar permisos de trabajo', etapa: 5 },
  { codigo: 'permiso_trabajo.aprobar', modulo: 'Prevención', descripcion: 'Autorizar o rechazar permisos de trabajo', etapa: 5 },
  { codigo: 'permiso_trabajo.firmar_supervisor', modulo: 'Prevención', descripcion: 'Firmar como supervisor CHIMOLSA a cargo en los permisos de trabajo y el verificador LOTO', etapa: 5 },
  { codigo: 'inspeccion.registrar', modulo: 'Prevención', descripcion: 'Registrar inspecciones', etapa: 5 },
  { codigo: 'loto.puntos.gestionar', modulo: 'LOTO', descripcion: 'Gestionar fichas de energía y puntos de aislamiento', etapa: 5 },
  { codigo: 'loto.ejecutar', modulo: 'LOTO', descripcion: 'Ejecutar y verificar bloqueos físicos', etapa: 5 },
  { codigo: 'loto.autorizar', modulo: 'LOTO', descripcion: 'Autorizar bloqueos y su retiro', etapa: 5 },
  { codigo: 'loto.retiro.aprobar_prevencion', modulo: 'LOTO', descripcion: 'Aprobar, como prevención, el retiro excepcional de un candado personal', etapa: 5 },
  { codigo: 'loto.retiro.aprobar_supervision', modulo: 'LOTO', descripcion: 'Aprobar, como supervisor de especialidad, el retiro excepcional de un candado personal', etapa: 5 },
  { codigo: 'loto.candado_supervisor', modulo: 'LOTO', descripcion: 'Poner el candado de supervisor en la caja de bloqueo departamental', etapa: 5 },
  { codigo: 'loto.ver', modulo: 'LOTO', descripcion: 'Consultar los bloqueos LOTO activos (solo lectura)', etapa: 4 },

  // Contratistas (etapa 6)
  { codigo: 'contratistas.revisar', modulo: 'Contratistas', descripcion: 'Revisar y autorizar trabajos de contratistas', etapa: 6 },
  { codigo: 'contratistas.trabajos.programar', modulo: 'Contratistas', descripcion: 'Programar trabajos de contratistas y entregar su código de acceso al portal', etapa: 6 },
  { codigo: 'contratistas.personal.habilitar', modulo: 'Contratistas', descripcion: 'Registrar y activar al personal de empresas contratistas', etapa: 6 },
] as const satisfies readonly DefinicionPermiso[];

export type CodigoPermiso = (typeof PERMISOS)[number]['codigo'];

export const CODIGOS_PERMISO: readonly CodigoPermiso[] = PERMISOS.map((p) => p.codigo);

/**
 * Permisos de seguridad: nunca se asignan por defecto al administrador (separación de funciones).
 * El administrador puede asignar a OTRAS personas perfiles que los contengan, nunca a sí mismo.
 */
export const PERMISOS_SEGURIDAD: readonly CodigoPermiso[] = ['contratistas.revisar', 'permiso_trabajo.aprobar', 'loto.autorizar', 'loto.ejecutar', 'loto.retiro.aprobar_prevencion', 'loto.retiro.aprobar_supervision', 'loto.candado_supervisor'];
const SEGURIDAD = PERMISOS_SEGURIDAD;
/**
 * Permisos que el administrador no tiene por separación de funciones pero que puede entregar a OTRAS personas mediante perfiles:
 * los de seguridad y la atención de solicitudes (el administrador no acepta reparaciones; decisión de Luis Sibada, 0.4.0).
 */
export const PERMISOS_FUNCION_SEPARADA: readonly CodigoPermiso[] = [...PERMISOS_SEGURIDAD, 'solicitud.atender', 'orden.ejecutar', 'calidad.rechazo.registrar'];

const SUPERVISOR_TURNO: CodigoPermiso[] = [
  'maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver',
  'puesta_marcha.confirmar', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar',
];

const SUPERVISOR_ESPECIALIDAD: CodigoPermiso[] = [
  ...SUPERVISOR_TURNO, 'solicitud.asignar', 'solicitud.atender', 'orden.ejecutar', 'preventivo.gestionar', 'loto.ver',
  'loto.ejecutar', 'permiso_trabajo.solicitar', 'reportes.exportar', 'repuestos.gestionar', 'loto.retiro.aprobar_supervision', 'loto.candado_supervisor',
  // Activan al personal contratista los supervisores de especialidad, no prevención (decisión de Luis Sibada, 0.15.0).
  'contratistas.trabajos.programar', 'contratistas.personal.habilitar', 'permiso_trabajo.firmar_supervisor',
];

const TECNICO: CodigoPermiso[] = [
  'maquinas.ver', 'solicitud.ver', 'solicitud.atender', 'orden.ejecutar', 'loto.ejecutar', 'loto.ver', 'permiso_trabajo.solicitar', 'repuestos.gestionar',
];

/**
 * Técnico de horario administrativo (decisión de Luis Sibada, 0.4.1): ejecuta mantenimiento preventivo y apoyo en horario administrativo.
 * No recibe ni responde llamados por fallas (sin solicitud.atender); ve fallas, llamados y bloqueos activos.
 */
const TECNICO_ADMINISTRATIVO: CodigoPermiso[] = [
  'maquinas.ver', 'maquinas.ver_todas', 'solicitud.ver', 'orden.ejecutar', 'loto.ejecutar', 'loto.ver', 'permiso_trabajo.solicitar',
];

export interface DefinicionRol {
  codigo: string;
  nombre: string;
  descripcion: string;
  permisos: readonly CodigoPermiso[];
}

/** Perfiles iniciales (sección 4.1 del documento maestro). Se cargan como datos y son editables. */
export const ROLES_INICIALES: readonly DefinicionRol[] = [
  {
    codigo: 'ADMIN', nombre: 'Administrador general',
    descripcion: 'Administra usuarios, perfiles, estructura de planta, turnos y máquinas.',
    // Sin permisos de seguridad ni atención de solicitudes: el administrador no acepta reparaciones (decisión de Luis Sibada, 0.4.0).
    // Tampoco registra el rechazo: solo control de calidad (decisión de Luis Sibada, 0.13.0).
    permisos: CODIGOS_PERMISO.filter((c) => !SEGURIDAD.includes(c) && c !== 'solicitud.atender' && c !== 'orden.ejecutar' && c !== 'calidad.rechazo.registrar'),
  },
  {
    codigo: 'GERENTE', nombre: 'Gerente', descripcion: 'Consulta general, dashboards y reportes.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'solicitud.ver', 'supervision.panel', 'indicadores.ver', 'reportes.exportar', 'auditoria.ver'],
  },
  { codigo: 'SUPERVISOR_TURNO', nombre: 'Supervisor de turno', descripcion: 'Supervisa el estado de la planta durante su turno.', permisos: SUPERVISOR_TURNO },
  { codigo: 'SUPERVISOR_ELECTRICO', nombre: 'Supervisor de electrocontrol', descripcion: 'Supervisión de turno más gestión del área de electrocontrol (eléctrica).', permisos: SUPERVISOR_ESPECIALIDAD },
  { codigo: 'SUPERVISOR_MECANICO', nombre: 'Supervisor mecánico', descripcion: 'Supervisión de turno más gestión del área mecánica.', permisos: SUPERVISOR_ESPECIALIDAD },
  {
    codigo: 'OPERADOR', nombre: 'Operador de producción', descripcion: 'Registra producción y notifica fallas en sus máquinas.',
    permisos: ['maquinas.ver', 'produccion.registrar', 'falla.registrar', 'puesta_marcha.confirmar'],
  },
  { codigo: 'TECNICO_ELECTRICO', nombre: 'Técnico eléctrico', descripcion: 'Atiende solicitudes eléctricas.', permisos: TECNICO },
  { codigo: 'TECNICO_MECANICO', nombre: 'Técnico mecánico', descripcion: 'Atiende solicitudes mecánicas.', permisos: TECNICO },
  {
    codigo: 'TECNICO_ELECTRICO_ADM', nombre: 'Técnico eléctrico (horario administrativo)',
    descripcion: 'Ejecuta mantenimiento preventivo y apoyo en horario administrativo. No recibe llamados por fallas; ve fallas, llamados y bloqueos activos.',
    permisos: TECNICO_ADMINISTRATIVO,
  },
  {
    codigo: 'TECNICO_MECANICO_ADM', nombre: 'Técnico mecánico (horario administrativo)',
    descripcion: 'Ejecuta mantenimiento preventivo y apoyo en horario administrativo. No recibe llamados por fallas; ve fallas, llamados y bloqueos activos.',
    permisos: TECNICO_ADMINISTRATIVO,
  },
  {
    codigo: 'PREVENCIONISTA', nombre: 'Prevencionista de riesgos', descripcion: 'Gestiona matrices, procedimientos, permisos de trabajo y LOTO.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'solicitud.ver', 'prevencion.matrices.gestionar', 'prevencion.procedimientos.gestionar',
      'permiso_trabajo.aprobar', 'inspeccion.registrar', 'loto.puntos.gestionar', 'loto.autorizar', 'loto.ver', 'contratistas.revisar', 'indicadores.ver',
      'loto.retiro.aprobar_prevencion', 'admin.contratistas.gestionar'],
  },
  // Cargos del organigrama de CHIMOLSA (Luis Sibada, 0.13.0). El jefe de turno usa SUPERVISOR_TURNO; el ingeniero de prevención, PREVENCIONISTA.
  {
    codigo: 'SUBGERENTE_PLANTA', nombre: 'Subgerente de planta',
    descripcion: 'Dirige la planta: consulta todo el estado de planta, indicadores (OEE, MTBF, MTTR), reportes y auditoría. Sin escritura operacional.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'solicitud.ver', 'loto.ver', 'supervision.panel', 'indicadores.ver', 'reportes.exportar', 'auditoria.ver'],
  },
  {
    codigo: 'JEFE_MANTENIMIENTO', nombre: 'Jefe de mantenimiento y servicios industriales',
    descripcion: 'Dirige mantenimiento: asigna y prioriza, programa el preventivo y la carta Gantt, aprueba retiros excepcionales como supervisión, programa contratistas y exporta reportes. No atiende llamados ni ejecuta órdenes.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver', 'supervision.panel', 'indicadores.ver', 'solicitud.asignar', 'preventivo.gestionar', 'loto.ver', 'permiso_trabajo.solicitar', 'reportes.exportar', 'repuestos.gestionar', 'loto.retiro.aprobar_supervision', 'contratistas.trabajos.programar', 'permiso_trabajo.firmar_supervisor', 'auditoria.ver'],
  },
  {
    codigo: 'JEFE_PRODUCCION', nombre: 'Jefe de producción',
    descripcion: 'Dirige producción: panel de planta, formatos de fabricación, puesta en marcha, indicadores y reportes.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver', 'puesta_marcha.confirmar', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar', 'reportes.exportar', 'auditoria.ver'],
  },
  {
    codigo: 'JEFE_LINEA', nombre: 'Jefe de línea',
    descripcion: 'Supervisa su línea de producción: panel de planta, fallas, puesta en marcha, formatos e indicadores.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver', 'puesta_marcha.confirmar', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar'],
  },
  {
    codigo: 'JEFE_PROCESOS', nombre: 'Jefe de procesos',
    descripcion: 'Sigue el proceso productivo: producción, formatos e indicadores (OEE, calidad) y reportes.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'solicitud.ver', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar', 'reportes.exportar'],
  },
  {
    codigo: 'SUPERVISOR_MATRICERIA', nombre: 'Supervisor de matricería',
    descripcion: 'Supervisión de turno más gestión de matricería (moldes): asigna, programa preventivo, LOTO como supervisor y contratistas.',
    permisos: SUPERVISOR_ESPECIALIDAD,
  },
  {
    codigo: 'PLANIFICADOR_MANTENIMIENTO', nombre: 'Planificador programador de mantenimiento',
    descripcion: 'Programa el mantenimiento: planes preventivos, carta Gantt, órdenes, repuestos, trabajos de contratistas y reportes (también para SAP). No ejecuta trabajos.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'solicitud.ver', 'loto.ver', 'preventivo.gestionar', 'supervision.panel', 'indicadores.ver', 'reportes.exportar', 'repuestos.gestionar', 'contratistas.trabajos.programar'],
  },
  {
    codigo: 'PREPARADOR_PASTA', nombre: 'Preparador de pasta',
    descripcion: 'Prepara la pasta (depende del jefe de turno). Mismas funciones que el operador: registra producción y notifica fallas en sus máquinas.',
    permisos: ['maquinas.ver', 'produccion.registrar', 'falla.registrar', 'puesta_marcha.confirmar'],
  },
  {
    codigo: 'CONTROL_CALIDAD', nombre: 'Control de calidad',
    descripcion: 'Registra el rechazo de producción por máquina y turno: da la calidad del OEE. Solo calidad registra el rechazo.',
    permisos: ['maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'calidad.rechazo.registrar', 'indicadores.ver'],
  },
  {
    codigo: 'CONTRATISTA', nombre: 'Personal contratista',
    descripcion: 'Acceso solo por el portal externo (etapa 6). No tiene permisos internos.', permisos: [],
  },
  {
    codigo: 'AUDITOR', nombre: 'Auditor o consulta', descripcion: 'Lectura de todo el sistema, incluida la auditoría. Sin escritura.',
    permisos: ['admin.usuarios.ver', 'maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'solicitud.ver', 'supervision.panel', 'indicadores.ver', 'auditoria.ver'],
  },
];
