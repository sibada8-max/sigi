import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaCambioPassword, esquemaDefinirPin, esquemaLogin } from '@sigi/shared';
import { COOKIE_SESION, exigirSesion, hashToken, nuevoToken } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { hashPassword, verificarPassword, verificarSenuelo } from '../../core/password';
import { turnosActuales } from '../activos/consultas';

const credencialesInvalidas = () => new ErrorSigi(401, 'CREDENCIALES', 'Usuario o contraseña incorrectos');

export const rutasAuth: FastifyPluginAsync = async (app) => {
  const { db, config } = app;

  app.post('/login', { config: { rateLimit: { max: config.loginLimitePorMinuto, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { username, password } = esquemaLogin.parse(req.body);
    const u = await db.selectFrom('usuario').selectAll().where('username', '=', username).executeTakeFirst();
    const ip = req.ip;

    if (!u) {
      await verificarSenuelo(password);
      await registrarEvento(db, { tipo: 'LOGIN_FALLIDO', usuarioId: null, entidad: 'usuario', datos: { username, motivo: 'usuario_inexistente' }, ip });
      throw credencialesInvalidas();
    }
    if (u.bloqueado_hasta && new Date(u.bloqueado_hasta).getTime() > Date.now()) {
      await registrarEvento(db, { tipo: 'LOGIN_FALLIDO', usuarioId: u.id, entidad: 'usuario', entidadId: u.id, datos: { motivo: 'bloqueado' }, ip });
      throw new ErrorSigi(423, 'USUARIO_BLOQUEADO', 'Usuario bloqueado temporalmente por intentos fallidos. Intente más tarde o contacte al administrador.');
    }
    const ok = await verificarPassword(u.password_hash, password);
    if (!ok || !u.activo) {
      if (!u.activo) {
        await registrarEvento(db, { tipo: 'LOGIN_FALLIDO', usuarioId: u.id, entidad: 'usuario', entidadId: u.id, datos: { motivo: 'inactivo' }, ip });
        throw credencialesInvalidas();
      }
      const intentos = u.intentos_fallidos + 1;
      const bloquear = intentos >= config.loginMaxIntentos;
      await enTransaccion(db, null, async (trx) => {
        await trx.updateTable('usuario').set(bloquear
          ? { intentos_fallidos: 0, bloqueado_hasta: sql`now() + make_interval(mins => ${config.loginBloqueoMin})` as never }
          : { intentos_fallidos: intentos }).where('id', '=', u.id).execute();
        await registrarEvento(trx, { tipo: 'LOGIN_FALLIDO', usuarioId: u.id, entidad: 'usuario', entidadId: u.id, datos: { motivo: 'password', intento: intentos }, ip });
        if (bloquear) {
          await registrarEvento(trx, { tipo: 'USUARIO_BLOQUEADO', usuarioId: u.id, entidad: 'usuario', entidadId: u.id, datos: { minutos: config.loginBloqueoMin }, ip });
        }
      });
      throw credencialesInvalidas();
    }

    const token = nuevoToken();
    await enTransaccion(db, u.id, async (trx) => {
      await trx.updateTable('usuario').set({ intentos_fallidos: 0, bloqueado_hasta: null, ultimo_acceso_en: sql`now()` as never })
        .where('id', '=', u.id).execute();
      const s = await trx.insertInto('sesion').values({
        usuario_id: u.id,
        token_hash: hashToken(token),
        expira_en: sql`now() + make_interval(hours => ${config.sesionHoras})` as never,
        ultima_actividad: sql`now()` as never,
        ip,
        user_agent: (req.headers['user-agent'] ?? '').slice(0, 300),
      }).returning('id').executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOGIN', usuarioId: u.id, entidad: 'sesion', entidadId: s.id, ip });
    });

    reply.setCookie(COOKIE_SESION, token, {
      httpOnly: true, sameSite: 'strict', secure: config.cookieSecure || req.protocol === 'https', path: '/', maxAge: config.sesionHoras * 3600,
    });
    return { ok: true, debe_cambiar_password: u.debe_cambiar_password };
  });

  app.post('/logout', async (req, reply) => {
    if (req.usuario) {
      const u = req.usuario;
      await enTransaccion(db, u.id, async (trx) => {
        await trx.updateTable('sesion').set({ revocada_en: sql`now()` as never, motivo_revocacion: 'cierre_sesion' })
          .where('id', '=', u.sesionId).execute();
        await registrarEvento(trx, { tipo: 'LOGOUT', usuarioId: u.id, entidad: 'sesion', entidadId: u.sesionId, ip: req.ip });
      });
    }
    reply.clearCookie(COOKIE_SESION, { path: '/' });
    return { ok: true };
  });

  app.get('/me', async (req) => {
    const u = exigirSesion(req);
    const [datos, roles, alcances] = await Promise.all([
      db.selectFrom('usuario as u')
        .leftJoin('especialidad as e', 'e.id', 'u.especialidad_id')
        .leftJoin('puesto_trabajo as p', 'p.id', 'u.puesto_trabajo_id')
        .leftJoin('departamento as d', 'd.id', 'u.departamento_id')
        .select(['u.id', 'u.username', 'u.nombres', 'u.apellidos', 'u.email', 'u.debe_cambiar_password', 'u.ultimo_acceso_en', sql<boolean>`u.pin_hash IS NOT NULL`.as('tiene_pin'),
          'e.nombre as especialidad', 'p.nombre as puesto', 'd.nombre as departamento'])
        .where('u.id', '=', u.id).executeTakeFirstOrThrow(),
      db.selectFrom('usuario_rol as ur').innerJoin('rol as r', 'r.id', 'ur.rol_id')
        .select(['r.codigo', 'r.nombre']).where('ur.usuario_id', '=', u.id).where('r.activo', '=', true).execute(),
      db.selectFrom('usuario_alcance as a')
        .innerJoin('planta as pl', 'pl.id', 'a.planta_id')
        .leftJoin('nave as n', 'n.id', 'a.nave_id')
        .leftJoin('area as ar', 'ar.id', 'a.area_id')
        .leftJoin('turno as t', 't.id', 'a.turno_id')
        .select(['a.id', 'pl.nombre as planta', 'n.nombre as nave', 'ar.nombre as area', 't.nombre as turno'])
        .where('a.usuario_id', '=', u.id).execute(),
    ]);
    return {
      ...datos,
      roles,
      alcances,
      permisos: [...u.permisos].sort(),
      turnos_actuales: await turnosActuales(db),
      sap: config.sapActivo,
    };
  });

  app.post('/cambiar-password', { config: { rateLimit: { max: config.loginLimitePorMinuto, timeWindow: '1 minute' } } }, async (req) => {
    const u = exigirSesion(req);
    const { actual, nueva } = esquemaCambioPassword.parse(req.body);
    const fila = await db.selectFrom('usuario').select('password_hash').where('id', '=', u.id).executeTakeFirstOrThrow();
    if (!(await verificarPassword(fila.password_hash, actual))) {
      throw new ErrorSigi(400, 'VALIDACION', 'La contraseña actual no es correcta', undefined);
    }
    if (actual === nueva) throw new ErrorSigi(400, 'VALIDACION', 'La nueva contraseña debe ser distinta de la actual');
    const nuevoHash = await hashPassword(nueva);
    await enTransaccion(db, u.id, async (trx) => {
      await trx.updateTable('usuario').set({ password_hash: nuevoHash, debe_cambiar_password: false, password_cambiada_en: sql`now()` as never })
        .where('id', '=', u.id).execute();
      // Cerrar las demás sesiones del usuario.
      await trx.updateTable('sesion').set({ revocada_en: sql`now()` as never, motivo_revocacion: 'cambio_password' })
        .where('usuario_id', '=', u.id).where('id', '<>', u.sesionId).where('revocada_en', 'is', null).execute();
      await registrarEvento(trx, { tipo: 'PASSWORD_CAMBIADA', usuarioId: u.id, entidad: 'usuario', entidadId: u.id, ip: req.ip });
    });
    return { ok: true };
  });

  /** PIN individual para identificarse en la máquina (6.4). Requiere la contraseña actual. */
  app.post('/pin', { config: { rateLimit: { max: config.loginLimitePorMinuto, timeWindow: '1 minute' } } }, async (req) => {
    const u = exigirSesion(req);
    if (u.debeCambiarPassword) throw new ErrorSigi(403, 'CAMBIO_PASSWORD_REQUERIDO', 'Debe cambiar su contraseña antes de continuar');
    const d = esquemaDefinirPin.parse(req.body);
    const fila = await db.selectFrom('usuario').select('password_hash').where('id', '=', u.id).executeTakeFirstOrThrow();
    if (!(await verificarPassword(fila.password_hash, d.password))) {
      throw new ErrorSigi(400, 'VALIDACION', 'La contraseña no es correcta', { campos: { password: 'La contraseña no es correcta' } });
    }
    const h = await hashPassword(d.pin);
    await enTransaccion(db, u.id, async (trx) => {
      await trx.updateTable('usuario').set({ pin_hash: h, pin_actualizado_en: sql`now()` as never }).where('id', '=', u.id).execute();
      await registrarEvento(trx, { tipo: 'PIN_DEFINIDO', usuarioId: u.id, entidad: 'usuario', entidadId: u.id, ip: req.ip });
    });
    return { ok: true };
  });

  app.get('/sesiones', async (req) => {
    const u = exigirSesion(req);
    const filas = await db.selectFrom('sesion')
      .select(['id', 'creada_en', 'ultima_actividad', 'expira_en', 'ip', 'user_agent'])
      .where('usuario_id', '=', u.id).where('revocada_en', 'is', null).where('expira_en', '>', sql<Date>`now()`)
      .orderBy('ultima_actividad', 'desc').execute();
    return filas.map((f) => ({ ...f, actual: f.id === u.sesionId }));
  });

  app.delete('/sesiones/:id', async (req) => {
    const u = exigirSesion(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const res = await trx.updateTable('sesion').set({ revocada_en: sql`now()` as never, motivo_revocacion: 'revocada_por_usuario' })
        .where('id', '=', id).where('usuario_id', '=', u.id).where('revocada_en', 'is', null).executeTakeFirst();
      if (res.numUpdatedRows > 0n) {
        await registrarEvento(trx, { tipo: 'SESION_REVOCADA', usuarioId: u.id, entidad: 'sesion', entidadId: id, ip: req.ip });
      }
      return res.numUpdatedRows;
    });
    if (r === 0n) throw noEncontrado('Sesión');
    return { ok: true };
  });
};
