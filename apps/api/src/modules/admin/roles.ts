import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaRol } from '@sigi/shared';
import { exigirPermiso } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { exigirAdministradorRestante, exigirPuedeOtorgar } from './seguridad';

const idParam = z.object({ id: z.string().uuid('Identificador inválido') });

export const rutasRoles: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const lectura = exigirPermiso('admin.roles.gestionar', 'admin.usuarios.gestionar', 'admin.usuarios.ver');
  const escritura = exigirPermiso('admin.roles.gestionar');

  app.get('/permisos', { preHandler: lectura }, async () =>
    db.selectFrom('permiso').selectAll().orderBy('etapa').orderBy('modulo').orderBy('codigo').execute());

  app.get('/roles', { preHandler: lectura }, async () =>
    db.selectFrom('rol as r').select(['r.id', 'r.codigo', 'r.nombre', 'r.descripcion', 'r.es_sistema', 'r.activo',
      sql<string[]>`coalesce((SELECT array_agg(rp.permiso_codigo ORDER BY rp.permiso_codigo) FROM rol_permiso rp WHERE rp.rol_id = r.id), '{}')`.as('permisos'),
      sql<number>`(SELECT count(*)::int FROM usuario_rol ur JOIN usuario u ON u.id = ur.usuario_id AND u.activo WHERE ur.rol_id = r.id)`.as('usuarios')])
      .orderBy('r.nombre').execute());

  app.post('/roles', { preHandler: escritura }, async (req, reply) => {
    const d = esquemaRol.parse(req.body);
    const yo = req.usuario!;
    exigirPuedeOtorgar(yo, d.permisos);
    const r = await enTransaccion(db, yo.id, async (trx) => {
      const rol = await trx.insertInto('rol').values({ codigo: d.codigo, nombre: d.nombre, descripcion: d.descripcion ?? null })
        .returning(['id', 'codigo', 'nombre']).executeTakeFirstOrThrow();
      if (d.permisos.length) await trx.insertInto('rol_permiso').values(d.permisos.map((p) => ({ rol_id: rol.id, permiso_codigo: p }))).execute();
      await registrarEvento(trx, { tipo: 'ROL_CREADO', usuarioId: yo.id, entidad: 'rol', entidadId: rol.id, ip: req.ip });
      return rol;
    });
    return reply.status(201).send(r);
  });

  app.put('/roles/:id', { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const d = esquemaRol.parse(req.body);
    const yo = req.usuario!;
    return enTransaccion(db, yo.id, async (trx) => {
      const rol = await trx.selectFrom('rol').select(['codigo', 'es_sistema']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!rol) throw noEncontrado('Perfil');
      if (rol.es_sistema && rol.codigo !== d.codigo) throw new ErrorSigi(409, 'ROL_SISTEMA', 'El código de un perfil inicial del sistema no se puede cambiar');
      const actuales = (await trx.selectFrom('rol_permiso').select('permiso_codigo').where('rol_id', '=', id).execute()).map((p) => p.permiso_codigo);
      exigirPuedeOtorgar(yo, d.permisos.filter((p) => !actuales.includes(p)));
      await trx.updateTable('rol').set({ codigo: d.codigo, nombre: d.nombre, descripcion: d.descripcion ?? null }).where('id', '=', id).execute();
      await trx.deleteFrom('rol_permiso').where('rol_id', '=', id).execute();
      if (d.permisos.length) await trx.insertInto('rol_permiso').values(d.permisos.map((p) => ({ rol_id: id, permiso_codigo: p }))).execute();
      await exigirAdministradorRestante(trx);
      await registrarEvento(trx, { tipo: 'ROL_MODIFICADO', usuarioId: yo.id, entidad: 'rol', entidadId: id,
        datos: { agregados: d.permisos.filter((p) => !actuales.includes(p)), quitados: actuales.filter((p) => !d.permisos.includes(p)) }, ip: req.ip });
      return { id };
    });
  });

  app.patch('/roles/:id/activo', { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { activo } = z.object({ activo: z.boolean() }).parse(req.body);
    const yo = req.usuario!;
    return enTransaccion(db, yo.id, async (trx) => {
      const rol = await trx.selectFrom('rol').select(['es_sistema']).where('id', '=', id).executeTakeFirst();
      if (!rol) throw noEncontrado('Perfil');
      if (rol.es_sistema && !activo) throw new ErrorSigi(409, 'ROL_SISTEMA', 'Los perfiles iniciales del sistema no se pueden desactivar');
      await trx.updateTable('rol').set({ activo }).where('id', '=', id).execute();
      await exigirAdministradorRestante(trx);
      await registrarEvento(trx, { tipo: activo ? 'ROL_ACTIVADO' : 'ROL_DESACTIVADO', usuarioId: yo.id, entidad: 'rol', entidadId: id, ip: req.ip });
      return { id, activo };
    });
  });
};
