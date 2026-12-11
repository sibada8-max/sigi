import type { Trx, Db } from './db';

export interface NuevoEvento {
  tipo: string;
  usuarioId: string | null;
  entidad: string;
  entidadId?: string | null;
  maquinaId?: string | null;
  solicitudId?: string | null;
  estadoAnterior?: string | null;
  estadoNuevo?: string | null;
  observaciones?: string | null;
  datos?: Record<string, unknown>;
  ip?: string | null;
}

/**
 * Registra un evento en la bitácora central. La hora la asigna PostgreSQL (clock_timestamp)
 * y la tabla es de solo inserción (sección 16 del documento maestro).
 */
export async function registrarEvento(db: Trx | Db, e: NuevoEvento): Promise<void> {
  await db.insertInto('evento').values({
    tipo: e.tipo,
    usuario_id: e.usuarioId,
    entidad: e.entidad,
    entidad_id: e.entidadId ?? null,
    maquina_id: e.maquinaId ?? null,
    solicitud_id: e.solicitudId ?? null,
    estado_anterior: e.estadoAnterior ?? null,
    estado_nuevo: e.estadoNuevo ?? null,
    observaciones: e.observaciones ?? null,
    datos: JSON.stringify(e.datos ?? {}),
    ip: e.ip ?? null,
  }).execute();
}
