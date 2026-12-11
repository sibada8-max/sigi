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

export const esquemaPlanta = z.object({
  codigo: codigo(),
  nombre: texto(120),
  direccion: textoOpcional(200),
  zona_horaria: z.string().trim().min(1).max(60).default('America/Santiago'),
});

export const esquemaNave = z.object({ planta_id: uuid, codigo: codigo(), nombre: texto(120) });
export const esquemaArea = z.object({ nave_id: uuid, codigo: codigo(), nombre: texto(120) });
export const esquemaDepartamento = z.object({ planta_id: uuid, nombre: texto(120) });
export const esquemaPuesto = z.object({ departamento_id: uuid, nombre: texto(120), descripcion: textoOpcional(500) });
export const esquemaEspecialidad = z.object({ codigo: codigo(), nombre: texto(80) });

export const esquemaTurno = z.object({
  planta_id: uuid,
  codigo: codigo(),
  nombre: texto(80),
  hora_inicio: hora,
  hora_fin: hora,
}).refine((t) => t.hora_inicio !== t.hora_fin, { message: 'La hora de inicio y fin no pueden ser iguales', path: ['hora_fin'] });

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
});

export const TIPOS_RESPONSABILIDAD = [
  'SUPERVISOR_TURNO', 'SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO',
  'TECNICO_ELECTRICO', 'TECNICO_MECANICO', 'PREVENCIONISTA', 'RESPONSABLE_AREA',
] as const;

export const NOMBRES_RESPONSABILIDAD: Record<(typeof TIPOS_RESPONSABILIDAD)[number], string> = {
  SUPERVISOR_TURNO: 'Supervisor de turno',
  SUPERVISOR_ELECTRICO: 'Supervisor eléctrico',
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
}).refine((t) => t.categoria === 'OPERACIONAL' || t.solicitud_modo !== 'NUNCA', {
  message: 'Una falla técnica debe poder generar solicitud de mantenimiento', path: ['solicitud_modo'],
});

export const esquemaInicioProduccion = z.object({
  maquina_id: uuid,
  hora_inicio: z.string().datetime({ offset: true, message: 'Fecha y hora inválida' }).optional(),
  contador_inicial: numeroContador.nullable().optional(),
  unidad: z.string().trim().min(1).max(30).default('unidades'),
  observaciones: textoOpcional(1000),
});

export const esquemaCierreProduccion = z.object({
  contador_final: numeroContador.nullable().optional(),
  volumen_producido: numeroContador.nullable().optional(),
  observaciones: textoOpcional(1000),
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
