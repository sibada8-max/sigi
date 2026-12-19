import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaDocumentoContratista, esquemaEmpresaContratista, esquemaEstadoEmpresa, esquemaTrabajadorContratista } from '@sigi/shared';
import { exigirPermiso } from '../../core/acceso';
import { enTransaccion, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';

const idParam = z.object({ id: z.string().uuid() });
const dosId = z.object({ id: z.string().uuid(), tid: z.string().uuid() });

async function empresa(trx: Trx, id: string) {
  const e = await trx.selectFrom('empresa_contratista').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!e) throw noEncontrado('Empresa contratista');
  return e;
}

/**
 * Etapa 6 · Registro de empresas contratistas y de su personal (sección 11; panel de administrador "Gestionar empresas
 * contratistas"). El contratista no tiene cuenta interna: la empresa y cada trabajador se identifican por RUT, con sus
 * documentos y vencimientos. Lo gestionan administración y prevención.
 */
export const rutasContratistas: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const ver = exigirPermiso('admin.contratistas.gestionar', 'contratistas.revisar', 'supervision.panel', 'contratistas.trabajos.programar');
  const gestionar = exigirPermiso('admin.contratistas.gestionar');
  // Activan al personal los supervisores de especialidad; prevención registra y corrige datos, pero no activa (Luis Sibada, 0.15.0).
  const personal = exigirPermiso('contratistas.personal.habilitar', 'admin.contratistas.gestionar');

  app.get('/contratistas/empresas', { preHandler: ver }, async () =>
    db.selectFrom('empresa_contratista as e')
      .select(['e.id', 'e.rut', 'e.razon_social', 'e.nombre_fantasia', 'e.contacto_nombre', 'e.contacto_telefono', 'e.contacto_correo', 'e.estado', 'e.creado_en',
        sql<number>`(SELECT count(*)::int FROM trabajador_contratista t WHERE t.empresa_id = e.id AND t.activo)`.as('trabajadores'),
        sql<number>`(SELECT count(*)::int FROM empresa_contratista_documento d WHERE d.empresa_id = e.id AND d.vence_en < current_date)`.as('documentos_vencidos')])
      .orderBy(sql`CASE e.estado WHEN 'PENDIENTE' THEN 0 WHEN 'ACTIVA' THEN 1 ELSE 2 END`).orderBy('e.razon_social').execute());

  app.get('/contratistas/empresas/:id', { preHandler: ver }, async (req) => {
    const { id } = idParam.parse(req.params);
    const e = await db.selectFrom('empresa_contratista as e').selectAll('e')
      .select([sql<string | null>`(SELECT u.nombres || ' ' || u.apellidos FROM usuario u WHERE u.id = e.aprobada_por)`.as('aprobada_por_nombre')])
      .where('e.id', '=', id).executeTakeFirst();
    if (!e) throw noEncontrado('Empresa contratista');
    const [trabajadores, documentos] = await Promise.all([
      db.selectFrom('trabajador_contratista').selectAll().select(sql<boolean>`(induccion_vigente_hasta IS NOT NULL AND induccion_vigente_hasta < current_date)`.as('induccion_vencida'))
        .where('empresa_id', '=', id).orderBy('activo', 'desc').orderBy('apellidos').execute(),
      db.selectFrom('empresa_contratista_documento as d').innerJoin('archivo as a', 'a.id', 'd.archivo_id').leftJoin('trabajador_contratista as t', 't.id', 'd.trabajador_id')
        .select(['d.id', 'd.archivo_id', 'd.descripcion', 'd.vence_en', 'd.agregado_en', 'a.nombre_original', 'd.trabajador_id',
          sql<string | null>`t.nombres || ' ' || t.apellidos`.as('trabajador'), sql<boolean>`(d.vence_en IS NOT NULL AND d.vence_en < current_date)`.as('vencido')])
        .where('d.empresa_id', '=', id).orderBy('d.agregado_en', 'desc').execute(),
    ]);
    return { ...e, trabajadores, documentos };
  });

  app.post('/contratistas/empresas', { preHandler: gestionar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaEmpresaContratista.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      if (await trx.selectFrom('empresa_contratista').select('id').where('rut', '=', d.rut).executeTakeFirst()) {
        throw new ErrorSigi(409, 'DUPLICADO', 'Ya existe una empresa con ese RUT', { campos: { rut: 'RUT ya registrado' } });
      }
      const e = await trx.insertInto('empresa_contratista').values({ ...d, estado: 'ACTIVA', creada_por: u.id, aprobada_por: u.id, aprobada_en: sql`clock_timestamp()` as never })
        .returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'EMPRESA_CONTRATISTA_REGISTRADA', usuarioId: u.id, entidad: 'empresa_contratista', entidadId: e.id, observaciones: `${e.razon_social} (${e.rut})`, ip: req.ip });
      return e;
    });
    return reply.status(201).send(r);
  });

  app.put('/contratistas/empresas/:id', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaEmpresaContratista.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const e = await empresa(trx, id);
      if (d.rut !== e.rut && await trx.selectFrom('empresa_contratista').select('id').where('rut', '=', d.rut).executeTakeFirst()) {
        throw new ErrorSigi(409, 'DUPLICADO', 'Ya existe una empresa con ese RUT', { campos: { rut: 'RUT ya registrado' } });
      }
      const act = await trx.updateTable('empresa_contratista').set(d).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'EMPRESA_CONTRATISTA_ACTUALIZADA', usuarioId: u.id, entidad: 'empresa_contratista', entidadId: id, ip: req.ip });
      return act;
    });
  });

  /** Aprobar (una empresa pendiente queda activa), suspender o reactivar, con motivo. */
  app.post('/contratistas/empresas/:id/estado', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaEstadoEmpresa.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const e = await empresa(trx, id);
      if (d.estado === 'SUSPENDIDA' && !d.motivo) throw new ErrorSigi(400, 'VALIDACION', 'Indique el motivo de la suspensión', { campos: { motivo: 'Motivo obligatorio' } });
      const aprobar = e.estado === 'PENDIENTE' && d.estado === 'ACTIVA';
      const act = await trx.updateTable('empresa_contratista').set({ estado: d.estado, motivo_estado: d.motivo ?? null,
        ...(aprobar ? { aprobada_por: u.id, aprobada_en: sql`clock_timestamp()` as never } : {}) }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: aprobar ? 'EMPRESA_CONTRATISTA_APROBADA' : d.estado === 'SUSPENDIDA' ? 'EMPRESA_CONTRATISTA_SUSPENDIDA' : 'EMPRESA_CONTRATISTA_REACTIVADA',
        usuarioId: u.id, entidad: 'empresa_contratista', entidadId: id, observaciones: d.motivo ?? null, estadoAnterior: e.estado, estadoNuevo: d.estado, ip: req.ip });
      return act;
    });
  });

  app.post('/contratistas/empresas/:id/trabajadores', { preHandler: personal }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const datos = esquemaTrabajadorContratista.parse(req.body);
    // Sin el permiso de habilitar, la persona queda registrada inactiva hasta que un supervisor la active.
    const d = { ...datos, activo: datos.activo && u.permisos.has('contratistas.personal.habilitar') };
    const r = await enTransaccion(db, u.id, async (trx) => {
      const e = await empresa(trx, id);
      if (await trx.selectFrom('trabajador_contratista').select('id').where('empresa_id', '=', id).where('rut', '=', d.rut).executeTakeFirst()) {
        throw new ErrorSigi(409, 'DUPLICADO', 'Ese trabajador ya está registrado en la empresa', { campos: { rut: 'RUT ya registrado' } });
      }
      const otra = d.activo ? await trx.selectFrom('trabajador_contratista as t').innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id').select('e.razon_social')
        .where('t.rut', '=', d.rut).where('t.activo', '=', true).executeTakeFirst() : undefined;
      if (otra) throw new ErrorSigi(409, 'OTRA_EMPRESA', `Ese RUT figura activo en ${otra.razon_social}: desactívelo allí primero`, { campos: { rut: 'Activo en otra empresa' } });
      const t = await trx.insertInto('trabajador_contratista').values({ ...d, empresa_id: id, creado_por: u.id }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'TRABAJADOR_CONTRATISTA_REGISTRADO', usuarioId: u.id, entidad: 'trabajador_contratista', entidadId: t.id,
        observaciones: `${t.nombres} ${t.apellidos} (${t.rut}) · ${e.razon_social}`, ip: req.ip });
      return t;
    });
    return reply.status(201).send(r);
  });

  app.put('/contratistas/empresas/:id/trabajadores/:tid', { preHandler: personal }, async (req) => {
    const u = req.usuario!; const { id, tid } = dosId.parse(req.params); const d = esquemaTrabajadorContratista.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const t = await trx.selectFrom('trabajador_contratista').selectAll().where('id', '=', tid).where('empresa_id', '=', id).forUpdate().executeTakeFirst();
      if (!t) throw noEncontrado('Trabajador');
      if (d.rut !== t.rut) throw new ErrorSigi(400, 'VALIDACION', 'El RUT no se cambia: registre a la persona de nuevo', { campos: { rut: 'No se cambia' } });
      if (d.activo && !t.activo) {
        if (!u.permisos.has('contratistas.personal.habilitar')) throw new ErrorSigi(403, 'SIN_PERMISO', 'Al personal contratista lo activa el supervisor de electrocontrol, mecánico o de matricería');
        const otra = await trx.selectFrom('trabajador_contratista as x').innerJoin('empresa_contratista as e', 'e.id', 'x.empresa_id').select('e.razon_social')
          .where('x.rut', '=', d.rut).where('x.activo', '=', true).executeTakeFirst();
        if (otra) throw new ErrorSigi(409, 'OTRA_EMPRESA', `Ese RUT figura activo en ${otra.razon_social}`, { campos: { rut: 'Activo en otra empresa' } });
      }
      const act = await trx.updateTable('trabajador_contratista').set(d).where('id', '=', tid).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'TRABAJADOR_CONTRATISTA_ACTUALIZADO', usuarioId: u.id, entidad: 'trabajador_contratista', entidadId: tid, ip: req.ip });
      return act;
    });
  });

  app.post('/contratistas/empresas/:id/documentos', { preHandler: gestionar }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaDocumentoContratista.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      await empresa(trx, id);
      if (!(await trx.selectFrom('archivo').select('id').where('id', '=', d.archivo_id).executeTakeFirst())) throw new ErrorSigi(400, 'VALIDACION', 'Archivo inválido');
      if (d.trabajador_id && !(await trx.selectFrom('trabajador_contratista').select('id').where('id', '=', d.trabajador_id).where('empresa_id', '=', id).executeTakeFirst())) {
        throw new ErrorSigi(400, 'VALIDACION', 'El trabajador no es de esta empresa', { campos: { trabajador_id: 'Trabajador inválido' } });
      }
      const doc = await trx.insertInto('empresa_contratista_documento').values({ empresa_id: id, trabajador_id: d.trabajador_id ?? null, archivo_id: d.archivo_id,
        descripcion: d.descripcion, vence_en: d.vence_en ?? null, agregado_por: u.id }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'DOCUMENTO_CONTRATISTA_AGREGADO', usuarioId: u.id, entidad: 'empresa_contratista', entidadId: id, observaciones: d.descripcion, ip: req.ip });
      return doc;
    });
    return reply.status(201).send(r);
  });
};
