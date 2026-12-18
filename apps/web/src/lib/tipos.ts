export interface Yo {
  id: string;
  username: string;
  nombres: string;
  apellidos: string;
  email: string | null;
  debe_cambiar_password: boolean;
  especialidad: string | null;
  puesto: string | null;
  departamento: string | null;
  roles: { codigo: string; nombre: string }[];
  alcances: { id: string; planta: string; nave: string | null; area: string | null; turno: string | null }[];
  permisos: string[];
  /** Esta instalación usa la integración con SAP (SAP_ACTIVO). Sin SAP no se muestra nada de SAP. */
  sap?: boolean;
  turnos_actuales: { planta: string; turno: string; codigo: string; hora_inicio: string; hora_fin: string; horario: string | null; fecha: string }[];
  tiene_pin: boolean;
}

export interface Catalogo {
  plantas: { id: string; codigo: string; nombre: string }[];
  naves: { id: string; codigo: string; nombre: string; planta_id: string }[];
  areas: { id: string; codigo: string; nombre: string; nave_id: string }[];
  departamentos: { id: string; nombre: string; planta_id: string }[];
  puestos: { id: string; nombre: string; departamento_id: string }[];
  especialidades: { id: string; codigo: string; nombre: string }[];
  turnos: { id: string; codigo: string; nombre: string; planta_id: string; hora_inicio: string | null; hora_fin: string | null }[];
  tipos_detencion: { id: string; codigo: string; nombre: string; categoria: 'TECNICA' | 'OPERACIONAL'; especialidad_id: string | null; solicitud_modo: 'SIEMPRE' | 'NUNCA' | 'OPCIONAL' }[];
}

export interface Maquina {
  id: string; codigo: string; nombre: string; ubicacion: string | null; fabricante: string | null; modelo: string | null;
  numero_serie: string | null; fecha_instalacion: string | null; descripcion: string | null; activo: boolean;
  area_id: string; area: string; nave_id: string; nave: string; planta_id: string; planta: string;
  detencion_categoria?: 'TECNICA' | 'OPERACIONAL' | null; detenida_desde?: string | null; solicitudes_abiertas?: number; solicitud_estado?: string | null; restringida?: boolean;
}
