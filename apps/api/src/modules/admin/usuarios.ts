import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaPassword, esquemaPermisosUsuario, esquemaUsuarioEdicion, esquemaUsuarioNuevo } from '@sigi/shared';
import { exigirPermiso } from '../../core/acceso';
import { enTransaccion, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { generarPasswordTemporal, hashPassword } from '../../core/password';
import { exigirAdministradorRestante, exigirNoPropio, exigirPuedeOtorgar, permisosDeRoles } from './seguridad';
import { validarJerarquia } from './validaciones';

const idParam = z.object({ id: z.string().uuid('Identificador inválido') });
type Alcance = z.infer<typeof esquemaUsuarioNuevo>['alcances'][number];

async function reemplazarRolesYAlcances(trx: Trx, usuarioId: string, roles: string[], alcances: Alcance[]) {
  const rolesValidos = await trx.selectFrom('rol').select('id').where('id', 'in', roles).where('activo', '=', true).execute();
  if (rolesValidos.length !== new Set(roles).size) throw new ErrorSigi(400, 'VALIDACION', 'Uno o más perfiles no existen o están desactivados');
  for (const a of alcances) await validarJerarquia(trx, a);

  await trx.deleteFrom('usuario_rol').where('usuario_id', '=', usuarioId).where('rol_id', 'not in', roles).execute();
  await trx.insertInto('usuario_rol').values([...new Set(roles)].map((rol_id) => ({ usuario_id: usuarioId, rol_id })))
    .onConflict((oc) => oc.doNothing()).execute();

  await trx.deleteFrom('usuario_alcance').where('usuario_id', '=', usuarioId).execute();
  if (alcances.length) {
    await trx.insertInto('usuario_alcance').values(alcances.map((a) => ({
      usuario_id: usuarioId, planta_id: a.planta_id, nave_id: a.nave_id ?? null, area_id: a.area_id ?? null, turno_id: a.turno_id ?? null,
    }))).execute();
  }
}

async function validarReferencias(trx: Trx, d: { departamento_id?: string | null; puesto_trabajo_id?: string | null }) {
  if (d.puesto_trabajo_id) {
    const p = await trx.selectFrom('puesto_trabajo').select(['departamento_id', 'activo']).where('id', '=', d.puesto_trabajo_id).executeTakeFirst();
    if (!p || !p.activo) throw new ErrorSigi(400, 'VALIDACION', 'El puesto de trabajo no existe o está desactivado');
    if (d.departamento_id && p.departamento_id !== d.departamento_id) {
      throw new ErrorSigi(400, 'VALIDACION', 'El puesto de trabajo no pertenece al departamento indicado');
    }
  }
}

export const rutasUsuarios: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const lectura = exigirPermiso('admin.usuarios.ver', 'admin.usuarios.gestionar');
  const escritura = exigirPermiso('admin.usuarios.gestionar');

  app.get('/usuarios', { preHandler: lectura }, async (req) => {
    const q = z.object({ incluir_inactivos: z.enum(['true', 'false']).optional(), buscar: z.string().trim().max(60).optional() }).parse(req.query);
    let c = db.selectFrom('usuario as u')
      .leftJoin('especialidad as e', 'e.id', 'u.especialidad_id')
      .leftJoin('puesto_trabajo as p', 'p.id', 'u.puesto_trabajo_id')
      .select(['u.id', 'u.username', 'u.nombres', 'u.apellidos', 'u.identificacion', 'u.email', 'u.activo', 'u.ultimo_acceso_en',
        'u.bloqueado_hasta', 'u.debe_cambiar_password', 'e.nombre as especialidad', 'p.nombre as puesto',
        sql<string[]>`coalesce((SELECT array_agg(r.nombre ORDER BY r.nombre) FROM usuario_rol ur JOIN rol r ON r.id = ur.rol_id WHERE ur.usuario_id = u.id), '{}')`.as('roles')]);
    if (q.incluir_inactivos !== 'true') c = c.where('u.activo', '=', true);
    if (q.buscar) {
      const p = `%${q.buscar.replace(/[\\%_]/g, '\\$&')}%`;
      c = c.where((eb) => eb.or([eb('u.username', 'ilike', p), eb('u.nombres', 'ilike', p), eb('u.apellidos', 'ilike', p), eb('u.identificacion', 'ilike', p)]));
    }
    return c.orderBy('u.apellidos').orderBy('u.nombres').execute();
  });

  app.get('/usuarios/:id', { preHandler: lectura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const u = await db.selectFrom('usuario').select(['id', 'username', 'nombres', 'apellidos', 'identificacion', 'email', 'telefono',
      'departamento_id', 'puesto_trabajo_id', 'especialidad_id', 'sap_numero_personal', 'activo', 'debe_cambiar_password', 'bloqueado_hasta', 'ultimo_acceso_en', 'creado_en'])
      .where('id', '=', id).executeTakeFirst();
    if (!u) throw noEncontrado('Usuario');
    const [roles, alcances, permisos] = await Promise.all([
      db.selectFrom('usuario_rol').select('rol_id').where('usuario_id', '=', id).execute(),
      db.selectFrom('usuario_alcance').select(['planta_id', 'nave_id', 'area_id', 'turno_id']).where('usuario_id', '=', id).execute(),
      db.selectFrom('usuario_permiso').select(['permiso_codigo as codigo', 'concedido']).where('usuario_id', '=', id).execute(),
    ]);
    return { ...u, roles: roles.map((r) => r.rol_id), alcances, permisos };
  });

  app.post('/usuarios', { preHandler: escritura }, async (req, reply) => {
    const d = esquemaUsuarioNuevo.parse(req.body);
    const yo = req.usuario!;
    const hash = await hashPassword(d.password);
    const creado = await enTransaccion(db, yo.id, async (trx) => {
      exigirPuedeOtorgar(yo, await permisosDeRoles(trx, d.roles), { porPerfil: true });
      await validarReferencias(trx, d);
      const u = await trx.insertInto('usuario').values({
        username: d.username, nombres: d.nombres, apellidos: d.apellidos, identificacion: d.identificacion ?? null,
        email: d.email ?? null, telefono: d.telefono ?? null, password_hash: hash, debe_cambiar_password: true,
        departamento_id: d.departamento_id ?? null, puesto_trabajo_id: d.puesto_trabajo_id ?? null, especialidad_id: d.especialidad_id ?? null,
        sap_numero_personal: d.sap_numero_personal ?? null,
      }).returning(['id', 'username']).executeTakeFirstOrThrow();
      await reemplazarRolesYAlcances(trx, u.id, d.roles, d.alcances);
      await registrarEvento(trx, { tipo: 'USUARIO_CREADO', usuarioId: yo.id, entidad: 'usuario', entidadId: u.id, ip: req.ip });
      return u;
    });
    return reply.status(201).send(creado);
  });

  app.put('/usuarios/:id', { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const d = esquemaUsuarioEdicion.parse(req.body);
    const yo = req.usuario!;
    return enTransaccion(db, yo.id, async (trx) => {
      const actuales = (await trx.selectFrom('usuario_rol').select('rol_id').where('usuario_id', '=', id).execute()).map((r) => r.rol_id);
      const nuevos = d.roles.filter((r) => !actuales.includes(r));
      const quitados = actuales.filter((r) => !d.roles.includes(r));
      if (nuevos.length || quitados.length) exigirNoPropio(yo, id);
      exigirPuedeOtorgar(yo, await permisosDeRoles(trx, nuevos), { porPerfil: true });
      await validarReferencias(trx, d);
      const u = await trx.updateTable('usuario').set({
        username: d.username, nombres: d.nombres, apellidos: d.apellidos, identificacion: d.identificacion ?? null,
        email: d.email ?? null, telefono: d.telefono ?? null, departamento_id: d.departamento_id ?? null,
        puesto_trabajo_id: d.puesto_trabajo_id ?? null, especialidad_id: d.especialidad_id ?? null,
        // Sin SAP activo el formulario no envía el campo: se conserva lo que haya.
        ...(d.sap_numero_personal !== undefined ? { sap_numero_personal: d.sap_numero_personal } : {}),
      }).where('id', '=', id).returning(['id', 'username']).executeTakeFirst();
      if (!u) throw noEncontrado('Usuario');
      await reemplazarRolesYAlcances(trx, id, d.roles, d.alcances);
      await exigirAdministradorRestante(trx);
      await registrarEvento(trx, { tipo: 'USUARIO_MODIFICADO', usuarioId: yo.id, entidad: 'usuario', entidadId: id, ip: req.ip });
      return u;
    });
  });

  app.patch('/usuarios/:id/activo', { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { activo, motivo } = z.object({ activo: z.boolean(), motivo: z.string().trim().max(300).optional() }).parse(req.body);
    const yo = req.usuario!;
    if (id === yo.id && !activo) throw new ErrorSigi(409, 'PROPIO_USUARIO', 'No puede desactivar su propio usuario');
    return enTransaccion(db, yo.id, async (trx) => {
      const r = await trx.updateTable('usuario').set({ activo }).where('id', '=', id).returning(['id', 'activo']).executeTakeFirst();
      if (!r) throw noEncontrado('Usuario');
      if (!activo) {
        await trx.updateTable('sesion').set({ revocada_en: sql`now()` as never, motivo_revocacion: 'usuario_desactivado' })
          .where('usuario_id', '=', id).where('revocada_en', 'is', null).execute();
        await trx.updateTable('responsabilidad').set({ activo: false }).where('usuario_id', '=', id).where('activo', '=', true).execute();
        await exigirAdministradorRestante(trx);
      }
      await registrarEvento(trx, {
        tipo: activo ? 'USUARIO_ACTIVADO' : 'USUARIO_DESACTIVADO', usuarioId: yo.id, entidad: 'usuario', entidadId: id,
        observaciones: motivo ?? null, ip: req.ip,
      });
      return r;
    });
  });

  /** Genera una contraseña temporal, la muestra una sola vez y obliga a cambiarla en el próximo inicio de sesión. */
  app.post('/usuarios/:id/restablecer-password', { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const yo = req.usuario!;
    // El administrador puede escribir la contraseña inicial o dejar que el sistema la genere; en ambos casos es temporal.
    const { password } = z.object({ password: esquemaPassword.optional() }).parse(req.body ?? {});
    const temporal = password ?? generarPasswordTemporal();
    const hash = await hashPassword(temporal);
    await enTransaccion(db, yo.id, async (trx) => {
      const r = await trx.updateTable('usuario').set({ password_hash: hash, debe_cambiar_password: true, intentos_fallidos: 0, bloqueado_hasta: null })
        .where('id', '=', id).returning('id').executeTakeFirst();
      if (!r) throw noEncontrado('Usuario');
      await trx.updateTable('sesion').set({ revocada_en: sql`now()` as never, motivo_revocacion: 'password_restablecida' })
        .where('usuario_id', '=', id).where('revocada_en', 'is', null).execute();
      await registrarEvento(trx, { tipo: 'PASSWORD_RESTABLECIDA', usuarioId: yo.id, entidad: 'usuario', entidadId: id, datos: { definida_por_admin: !!password }, ip: req.ip });
    });
    return { password_temporal: password ? null : temporal };
  });

  app.post('/usuarios/:id/desbloquear', { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const yo = req.usuario!;
    await enTransaccion(db, yo.id, async (trx) => {
      const r = await trx.updateTable('usuario').set({ intentos_fallidos: 0, bloqueado_hasta: null }).where('id', '=', id).returning('id').executeTakeFirst();
      if (!r) throw noEncontrado('Usuario');
      await registrarEvento(trx, { tipo: 'USUARIO_DESBLOQUEADO', usuarioId: yo.id, entidad: 'usuario', entidadId: id, ip: req.ip });
    });
    return { ok: true };
  });

  /** Permisos individuales (concedidos o denegados) que se suman o restan a los de sus perfiles. */
  app.put('/usuarios/:id/permisos', { preHandler: exigirPermiso('admin.roles.gestionar') }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { permisos } = esquemaPermisosUsuario.parse(req.body);
    const yo = req.usuario!;
    exigirNoPropio(yo, id);
    exigirPuedeOtorgar(yo, permisos.filter((p) => p.concedido).map((p) => p.codigo));
    return enTransaccion(db, yo.id, async (trx) => {
      const existe = await trx.selectFrom('usuario').select('id').where('id', '=', id).executeTakeFirst();
      if (!existe) throw noEncontrado('Usuario');
      await trx.deleteFrom('usuario_permiso').where('usuario_id', '=', id).execute();
      if (permisos.length) {
        await trx.insertInto('usuario_permiso').values(permisos.map((p) => ({ usuario_id: id, permiso_codigo: p.codigo, concedido: p.concedido }))).execute();
      }
      await exigirAdministradorRestante(trx);
      await registrarEvento(trx, { tipo: 'PERMISOS_USUARIO_MODIFICADOS', usuarioId: yo.id, entidad: 'usuario', entidadId: id, datos: { permisos }, ip: req.ip });
      return { ok: true };
    });
  });
};
