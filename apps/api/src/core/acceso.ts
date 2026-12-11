import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { CodigoPermiso } from '@sigi/shared';
import type { Db } from './db';
import { ErrorSigi, noAutenticado, prohibido } from './errores';

export const COOKIE_SESION = 'sigi_sesion';

export interface UsuarioSesion {
  id: string;
  username: string;
  nombres: string;
  apellidos: string;
  debeCambiarPassword: boolean;
  sesionId: string;
  permisos: Set<string>;
}

declare module 'fastify' {
  interface FastifyRequest {
    usuario: UsuarioSesion | null;
  }
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const nuevoToken = () => randomBytes(32).toString('base64url');

/** Permisos efectivos = permisos de roles activos + concedidos individualmente − denegados individualmente. */
export async function permisosEfectivos(db: Db, usuarioId: string): Promise<Set<string>> {
  const filas = await sql<{ codigo: string }>`
    SELECT rp.permiso_codigo AS codigo
      FROM usuario_rol ur
      JOIN rol r ON r.id = ur.rol_id AND r.activo
      JOIN rol_permiso rp ON rp.rol_id = r.id
     WHERE ur.usuario_id = ${usuarioId}
    UNION
    SELECT permiso_codigo FROM usuario_permiso WHERE usuario_id = ${usuarioId} AND concedido
    EXCEPT
    SELECT permiso_codigo FROM usuario_permiso WHERE usuario_id = ${usuarioId} AND NOT concedido
  `.execute(db);
  return new Set(filas.rows.map((f) => f.codigo));
}

export interface OpcionesSesion { sesionHoras: number; sesionInactividadMin: number }

/** Carga la sesión desde la cookie. Revoca la sesión si expiró por inactividad. */
export async function cargarSesion(db: Db, token: string | undefined, op: OpcionesSesion): Promise<UsuarioSesion | null> {
  if (!token) return null;
  const fila = await db
    .selectFrom('sesion as s')
    .innerJoin('usuario as u', 'u.id', 's.usuario_id')
    .select(['s.id as sesion_id', 's.ultima_actividad', 's.expira_en', 'u.id', 'u.username', 'u.nombres', 'u.apellidos',
      'u.debe_cambiar_password', 'u.activo'])
    .where('s.token_hash', '=', hashToken(token))
    .where('s.revocada_en', 'is', null)
    .executeTakeFirst();
  if (!fila) return null;
  const ahora = Date.now();
  const inactiva = ahora - new Date(fila.ultima_actividad).getTime() > op.sesionInactividadMin * 60_000;
  if (!fila.activo || inactiva || new Date(fila.expira_en).getTime() <= ahora) {
    await db.updateTable('sesion').set({ revocada_en: sql`now()` as never, motivo_revocacion: !fila.activo ? 'usuario_desactivado' : inactiva ? 'inactividad' : 'expirada' })
      .where('id', '=', fila.sesion_id).where('revocada_en', 'is', null).execute();
    return null;
  }
  // Registrar actividad como máximo una vez por minuto.
  if (ahora - new Date(fila.ultima_actividad).getTime() > 60_000) {
    await db.updateTable('sesion').set({ ultima_actividad: sql`now()` as never }).where('id', '=', fila.sesion_id).execute();
  }
  return {
    id: fila.id,
    username: fila.username,
    nombres: fila.nombres,
    apellidos: fila.apellidos,
    debeCambiarPassword: fila.debe_cambiar_password,
    sesionId: fila.sesion_id,
    permisos: await permisosEfectivos(db, fila.id),
  };
}

/** Exige sesión iniciada. Si la contraseña debe cambiarse, solo permite las rutas de cuenta. */
export function exigirSesion(req: FastifyRequest): UsuarioSesion {
  if (!req.usuario) throw noAutenticado();
  return req.usuario;
}

export function exigirPermiso(...codigos: CodigoPermiso[]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    const u = exigirSesion(req);
    if (u.debeCambiarPassword) {
      throw new ErrorSigi(403, 'CAMBIO_PASSWORD_REQUERIDO', 'Debe cambiar su contraseña antes de continuar');
    }
    if (!codigos.some((c) => u.permisos.has(c))) throw prohibido();
  };
}

export function exigirSesionActiva() {
  return async (req: FastifyRequest) => {
    const u = exigirSesion(req);
    if (u.debeCambiarPassword) {
      throw new ErrorSigi(403, 'CAMBIO_PASSWORD_REQUERIDO', 'Debe cambiar su contraseña antes de continuar');
    }
  };
}
