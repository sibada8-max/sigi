import { sql } from 'kysely';
import { PERMISOS_FUNCION_SEPARADA, type CodigoPermiso } from '@sigi/shared';
import type { UsuarioSesion } from '../../core/acceso';
import type { Trx } from '../../core/db';
import { ErrorSigi } from '../../core/errores';

/**
 * Evita la escalada de privilegios: nadie puede otorgar permisos que no posee.
 * Excepción (porPerfil): al asignar perfiles a OTRA persona se admiten los permisos de seguridad y la atención de solicitudes
 * (separación de funciones: el administrador no los tiene, pero debe poder crear técnicos y prevencionistas).
 * Tener loto.ejecutar no autoriza ningún trabajo: cada bloqueo requiere su propio permiso LOTO firmado por prevención (etapa 5).
 */
export function exigirPuedeOtorgar(u: UsuarioSesion, codigos: Iterable<string>, opciones: { porPerfil?: boolean } = {}) {
  const faltan = [...new Set(codigos)].filter((c) => !u.permisos.has(c) && !(opciones.porPerfil && PERMISOS_FUNCION_SEPARADA.includes(c as CodigoPermiso)));
  if (faltan.length) {
    throw new ErrorSigi(403, 'ESCALADA', 'No puede otorgar permisos que usted no posee', { permisos: faltan });
  }
}

export async function permisosDeRoles(trx: Trx, roles: string[]): Promise<string[]> {
  if (!roles.length) return [];
  const f = await trx.selectFrom('rol_permiso').select('permiso_codigo').where('rol_id', 'in', roles).execute();
  return f.map((x) => x.permiso_codigo);
}

/** Debe quedar al menos un usuario activo capaz de administrar usuarios y perfiles. */
export async function exigirAdministradorRestante(trx: Trx) {
  const r = await sql<{ n: number }>`
    WITH efectivos AS (
      SELECT u.id, rp.permiso_codigo AS codigo
        FROM usuario u
        JOIN usuario_rol ur ON ur.usuario_id = u.id
        JOIN rol r ON r.id = ur.rol_id AND r.activo
        JOIN rol_permiso rp ON rp.rol_id = r.id
       WHERE u.activo
      UNION
      SELECT u.id, up.permiso_codigo FROM usuario u JOIN usuario_permiso up ON up.usuario_id = u.id AND up.concedido WHERE u.activo
      EXCEPT
      SELECT up.usuario_id, up.permiso_codigo FROM usuario_permiso up WHERE NOT up.concedido
    )
    SELECT count(*)::int AS n FROM (
      SELECT id FROM efectivos WHERE codigo IN ('admin.usuarios.gestionar', 'admin.roles.gestionar')
       GROUP BY id HAVING count(DISTINCT codigo) = 2) x`.execute(trx);
  if ((r.rows[0]?.n ?? 0) === 0) {
    throw new ErrorSigi(409, 'ULTIMO_ADMINISTRADOR', 'La operación dejaría el sistema sin ningún administrador activo');
  }
}

/** Nadie modifica sus propios perfiles ni permisos individuales (evita autoasignarse permisos de seguridad). */
export function exigirNoPropio(u: UsuarioSesion, usuarioId: string) {
  if (u.id === usuarioId) throw new ErrorSigi(409, 'PROPIO_USUARIO', 'No puede modificar sus propios perfiles ni permisos. Pídaselo a otro administrador.');
}
