import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  esquemaAutorizarPermisoTrabajo, esquemaCerrarPermisoTrabajo, esquemaCorregirPermisoTrabajo, esquemaMotivo, esquemaPermisoTrabajo, esquemaTipoPermisoTrabajo,
} from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { verificarCredencial } from '../../core/credencial';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { aprobadoresPermisoTrabajo, crearNotificacion, publicarAviso, type MotivoDestino } from '../notificaciones/servicio';

const idParam = z.object({ id: z.string().uuid() });
const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;
const ABIERTOS = ['SOLICITADO', 'CORRECCION', 'AUTORIZADO'] as const;
const ESTADOS_PT = ['SOLICITADO', 'CORRECCION', 'AUTORIZADO', 'RECHAZADO', 'CERRADO', 'ANULADO'] as const;

type Permiso = Awaited<ReturnType<typeof permisoParaAccion>>;

async function permisoParaAccion(trx: Trx, u: UsuarioSesion, id: string) {
  const p = await trx.selectFrom('permiso_trabajo').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!p) throw noEncontrado('Permiso de trabajo');
  if (p.maquina_id && !(await consultaMaquinas(trx as unknown as Db, u, true).where('m.id', '=', p.maquina_id).executeTakeFirst())) throw noEncontrado('Permiso de trabajo');
  return p;
}

async function trabajadores(trx: Trx | Db, id: string) {
  return (await trx.selectFrom('permiso_trabajo_trabajador').select('usuario_id').where('permiso_trabajo_id', '=', id).execute()).map((x) => x.usuario_id);
}

/** Valida y agrega trabajadores y documentos (no se quitan: quedan en el historial). */
async function agregarDetalle(trx: Trx, u: UsuarioSesion, id: string, maquinaId: string | null, d: { trabajadores_ids: string[]; archivos: { archivo_id: string; descripcion: string }[] }) {
  for (const t of [...new Set(d.trabajadores_ids)]) {
    const ok = (await sql<{ ok: boolean }>`SELECT (u.activo AND (${maquinaId}::uuid IS NULL OR sigi_alcance_vigente(u.id, ${maquinaId}::uuid)
        OR sigi_tiene_permiso(u.id, 'maquinas.ver_todas'))) AS ok FROM usuario u WHERE u.id = ${t}::uuid`.execute(trx)).rows[0]?.ok;
    if (!ok) throw new ErrorSigi(400, 'VALIDACION', 'Hay trabajadores inactivos o sin alcance sobre la máquina', { campos: { trabajadores_ids: 'Trabajador inválido' } });
    await trx.insertInto('permiso_trabajo_trabajador').values({ permiso_trabajo_id: id, usuario_id: t }).onConflict((oc) => oc.doNothing()).execute();
  }
  for (const a of d.archivos) {
    if (!(await trx.selectFrom('archivo').select('id').where('id', '=', a.archivo_id).executeTakeFirst())) throw new ErrorSigi(400, 'VALIDACION', 'Documento inválido', { campos: { archivos: 'Documento inválido' } });
    await trx.insertInto('permiso_trabajo_archivo').values({ permiso_trabajo_id: id, archivo_id: a.archivo_id, descripcion: a.descripcion, agregado_por: u.id })
      .onConflict((oc) => oc.doNothing()).execute();
  }
}

/** Los requisitos los define el tipo: se aceptan solo los del tipo, en su orden, con la confirmación del solicitante. */
function requisitosDelTipo(tipo: { requisitos: string[] }, enviados: { requisito: string; cumple: boolean }[]) {
  const mapa = new Map(enviados.map((r) => [r.requisito, r.cumple]));
  return tipo.requisitos.map((requisito) => ({ requisito, cumple: mapa.get(requisito) === true }));
}

async function avisar(trx: Trx, p: Pick<Permiso, 'id' | 'codigo' | 'maquina_id' | 'solicitud_id' | 'orden_id' | 'solicitado_por'>, titulo: string, cuerpo: string,
  dest: { usuarioId: string; motivo: MotivoDestino }[], prioridad = 'MEDIA', excluir?: string) {
  await crearNotificacion(trx, { tipo: 'PERMISO_TRABAJO', permisoTrabajoId: p.id, solicitudId: p.solicitud_id, ordenId: p.orden_id, maquinaId: p.maquina_id, prioridad,
    titulo: `${titulo} · ${p.codigo}`, cuerpo, destinatarios: dest.filter((x) => x.usuarioId !== excluir) });
  if (p.solicitud_id) await publicarAviso(trx, { t: 'solicitud', id: p.solicitud_id });
  if (p.orden_id) await publicarAviso(trx, { t: 'orden', id: p.orden_id });
}
const alEquipo = async (trx: Trx, p: Pick<Permiso, 'id' | 'solicitado_por'>) =>
  [{ usuarioId: p.solicitado_por, motivo: 'SOLICITANTE' as const }, ...(await trabajadores(trx, p.id)).map((x) => ({ usuarioId: x, motivo: 'PARTICIPANTE' as const }))];

/**
 * Permisos de trabajo (documento maestro 9.3; decisión 4 de la etapa 5): tipos configurables por prevención, solicitud asociada
 * a una falla o a una orden, revisión de documentos, corrección, autorización o rechazo solo por prevencionistas con firma
 * electrónica (clave o PIN), vigencia y cierre. Un trabajo con un permiso abierto no autorizado no pasa a ejecución.
 */
export const rutasPermisosTrabajo: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const ver = exigirPermiso('permiso_trabajo.solicitar', 'permiso_trabajo.aprobar', 'supervision.panel');
  const solicitar = exigirPermiso('permiso_trabajo.solicitar');
  const aprobar = exigirPermiso('permiso_trabajo.aprobar');

  // ----------------------------------------------------------------------------------------- Tipos
  app.get('/permisos-trabajo/tipos', { preHandler: ver }, async () =>
    db.selectFrom('tipo_permiso_trabajo').selectAll().orderBy('activo', 'desc').orderBy('nombre').execute());

  app.post('/permisos-trabajo/tipos', { preHandler: aprobar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaTipoPermisoTrabajo.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const t = await trx.insertInto('tipo_permiso_trabajo').values({ ...d, creado_por: u.id }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'TIPO_PERMISO_TRABAJO_CREADO', usuarioId: u.id, entidad: 'tipo_permiso_trabajo', entidadId: t.id, observaciones: t.nombre, ip: req.ip });
      return t;
    });
    return reply.status(201).send(r);
  });

  app.put('/permisos-trabajo/tipos/:id', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaTipoPermisoTrabajo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const t = await trx.updateTable('tipo_permiso_trabajo').set(d).where('id', '=', id).returningAll().executeTakeFirst();
      if (!t) throw noEncontrado('Tipo de permiso');
      await registrarEvento(trx, { tipo: 'TIPO_PERMISO_TRABAJO_ACTUALIZADO', usuarioId: u.id, entidad: 'tipo_permiso_trabajo', entidadId: id, observaciones: t.nombre, ip: req.ip });
      return t;
    });
  });

  // ----------------------------------------------------------------------------------------- Permisos
  const consulta = (u: UsuarioSesion) => db.selectFrom('permiso_trabajo as p').innerJoin('tipo_permiso_trabajo as t', 't.id', 'p.tipo_id')
    .innerJoin('usuario as s', 's.id', 'p.solicitado_por').leftJoin('usuario as a', 'a.id', 'p.autorizado_por').leftJoin('maquina as m', 'm.id', 'p.maquina_id')
    .leftJoin('solicitud_mantenimiento as sm', 'sm.id', 'p.solicitud_id').leftJoin('orden_trabajo as o', 'o.id', 'p.orden_id')
    .select(['p.id', 'p.codigo', 'p.estado', 'p.tipo_id', 't.nombre as tipo', 't.exige_loto', 'p.maquina_id', 'm.nombre as maquina', 'p.solicitud_id', 'sm.codigo as solicitud_codigo',
      'p.orden_id', 'o.codigo as orden_codigo', 'p.descripcion', 'p.ubicacion', 'p.inicio_previsto', 'p.fin_previsto', 'p.solicitado_por', 'p.solicitado_en',
      'p.autorizado_en', 'p.autorizado_hasta', 'p.cerrado_en',
      sql<string>`s.nombres || ' ' || s.apellidos`.as('solicitante'), sql<string | null>`a.nombres || ' ' || a.apellidos`.as('autorizado_por_nombre'),
      sql<boolean>`(p.estado = 'AUTORIZADO' AND p.autorizado_hasta <= clock_timestamp())`.as('vencido')])
    .where((eb) => eb.or([eb('p.maquina_id', 'is', null), eb('p.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id'))]));

  app.get('/permisos-trabajo', { preHandler: ver }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ estado: z.enum(ESTADOS_PT).optional(), abiertos: z.coerce.boolean().optional(), solicitud_id: z.string().uuid().optional(),
      orden_id: z.string().uuid().optional() }).parse(req.query);
    let q = consulta(u);
    if (f.estado) q = q.where('p.estado', '=', f.estado);
    if (f.abiertos) q = q.where('p.estado', 'in', [...ABIERTOS]);
    if (f.solicitud_id) q = q.where('p.solicitud_id', '=', f.solicitud_id);
    if (f.orden_id) q = q.where('p.orden_id', '=', f.orden_id);
    return q.orderBy(sql`CASE p.estado WHEN 'SOLICITADO' THEN 0 WHEN 'CORRECCION' THEN 1 WHEN 'AUTORIZADO' THEN 2 ELSE 3 END`).orderBy('p.solicitado_en', 'desc').limit(300).execute();
  });

  app.get('/permisos-trabajo/:id', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const p = await consulta(u).where('p.id', '=', id)
      .select(['p.requisitos', 'p.correccion_motivo', 'p.correccion_en', 'p.observaciones_prevencion', 'p.rechazado_en', 'p.motivo_rechazo', 'p.observaciones_cierre',
        't.documentos as documentos_exigidos', 't.vigencia_horas', 'p.autorizado_por',
        sql<string | null>`(SELECT x.nombres || ' ' || x.apellidos FROM usuario x WHERE x.id = p.rechazado_por)`.as('rechazado_por_nombre'),
        sql<string | null>`(SELECT x.nombres || ' ' || x.apellidos FROM usuario x WHERE x.id = p.correccion_por)`.as('correccion_por_nombre'),
        sql<string | null>`(SELECT x.nombres || ' ' || x.apellidos FROM usuario x WHERE x.id = p.cerrado_por)`.as('cerrado_por_nombre')])
      .executeTakeFirst();
    if (!p) throw noEncontrado('Permiso de trabajo');
    const [archivos, equipo, eventos, loto] = await Promise.all([
      db.selectFrom('permiso_trabajo_archivo as pa').innerJoin('archivo as a', 'a.id', 'pa.archivo_id').innerJoin('usuario as x', 'x.id', 'pa.agregado_por')
        .select(['pa.archivo_id', 'pa.descripcion', 'a.nombre_original', 'pa.agregado_en', sql<string>`x.nombres || ' ' || x.apellidos`.as('agregado_por')])
        .where('pa.permiso_trabajo_id', '=', id).orderBy('pa.agregado_en').execute(),
      db.selectFrom('permiso_trabajo_trabajador as w').innerJoin('usuario as x', 'x.id', 'w.usuario_id')
        .select(['x.id', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre')]).where('w.permiso_trabajo_id', '=', id).orderBy('x.apellidos').execute(),
      db.selectFrom('evento as e').leftJoin('usuario as x', 'x.id', 'e.usuario_id')
        .select(['e.id', 'e.tipo', 'e.ocurrido_en', 'e.observaciones', sql<string | null>`x.nombres || ' ' || x.apellidos`.as('usuario')])
        .where('e.entidad', '=', 'permiso_trabajo').where('e.entidad_id', '=', id).orderBy('e.ocurrido_en').execute(),
      db.selectFrom('permiso_loto').select(['id', 'codigo', 'firmado_en']).where('retiro_declarado_en', 'is', null)
        .where((eb) => p.solicitud_id ? eb('solicitud_id', '=', p.solicitud_id) : p.orden_id ? eb('id', '=', sql<string>`sigi_permiso_activo_orden(${p.orden_id}::uuid)`) : eb.val(false))
        .executeTakeFirst(),
    ]);
    const participa = p.solicitado_por === u.id || equipo.some((e) => e.id === u.id);
    const abierto = (ABIERTOS as readonly string[]).includes(p.estado);
    return {
      ...p, archivos, trabajadores: equipo, eventos, loto: loto ?? null,
      yo: {
        puede_corregir: abierto && p.estado !== 'AUTORIZADO' && p.solicitado_por === u.id,
        puede_decidir: p.estado === 'SOLICITADO' && u.permisos.has('permiso_trabajo.aprobar') && !participa,
        puede_cerrar: p.estado === 'AUTORIZADO' && (participa || u.permisos.has('permiso_trabajo.aprobar')),
        puede_anular: (p.estado === 'SOLICITADO' || p.estado === 'CORRECCION') && (p.solicitado_por === u.id || u.permisos.has('permiso_trabajo.aprobar')),
      },
    };
  });

  app.post('/permisos-trabajo', { preHandler: solicitar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaPermisoTrabajo.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').selectAll().where('id', '=', d.tipo_id).where('activo', '=', true).executeTakeFirst();
      if (!tipo) throw new ErrorSigi(400, 'VALIDACION', 'Tipo de permiso inválido o inactivo', { campos: { tipo_id: 'Tipo inválido' } });
      let maquinaId = d.maquina_id ?? null;
      if (d.solicitud_id) {
        const s = await trx.selectFrom('solicitud_mantenimiento').select(['maquina_id', 'cerrada_en', 'estado']).where('id', '=', d.solicitud_id).executeTakeFirst();
        if (!s || s.cerrada_en || ['REPARACION_TERMINADA', 'PENDIENTE_PUESTA_EN_MARCHA', 'MAQUINA_OPERATIVA'].includes(s.estado)) {
          throw new ErrorSigi(400, 'VALIDACION', 'La falla no existe o su reparación ya terminó', { campos: { solicitud_id: 'Falla inválida' } });
        }
        maquinaId = s.maquina_id;
      }
      if (d.orden_id) {
        const o = await trx.selectFrom('orden_trabajo').select(['maquina_id', 'estado', 'requiere_loto']).where('id', '=', d.orden_id).forUpdate().executeTakeFirst();
        if (!o || !['PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION'].includes(o.estado)) throw new ErrorSigi(400, 'VALIDACION', 'La orden no existe o ya está cerrada', { campos: { orden_id: 'Orden inválida' } });
        maquinaId = o.maquina_id;
        if (tipo.exige_loto && !o.requiere_loto) {
          if (o.estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', 'Este tipo de permiso exige LOTO y la orden ya comenzó sin LOTO');
          await trx.updateTable('orden_trabajo').set({ requiere_loto: true }).where('id', '=', d.orden_id).execute();
        }
      }
      if (maquinaId && !(await consultaMaquinas(trx as unknown as Db, u).where('m.id', '=', maquinaId).executeTakeFirst())) throw noEncontrado('Máquina');
      const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('PTR') AS c`.execute(trx)).rows[0]!.c;
      const p = await trx.insertInto('permiso_trabajo').values({
        codigo, tipo_id: tipo.id, maquina_id: maquinaId, solicitud_id: d.solicitud_id ?? null, orden_id: d.orden_id ?? null, descripcion: d.descripcion,
        ubicacion: d.ubicacion ?? null, inicio_previsto: d.inicio_previsto, fin_previsto: d.fin_previsto,
        requisitos: JSON.stringify(requisitosDelTipo(tipo, d.requisitos)), solicitado_por: u.id,
      }).returningAll().executeTakeFirstOrThrow();
      await agregarDetalle(trx, u, p.id, maquinaId, d);
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_SOLICITADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: p.id, maquinaId, solicitudId: p.solicitud_id,
        observaciones: `${tipo.nombre}: ${d.descripcion}`, datos: { orden: p.orden_id }, ip: req.ip });
      const prev = await aprobadoresPermisoTrabajo(trx, maquinaId);
      await avisar(trx, p, `Permiso de trabajo por autorizar · ${tipo.nombre}`, `${nombre(u)} solicitó un permiso de ${tipo.nombre.toLowerCase()}: ${d.descripcion}. Revise la documentación y las condiciones para autorizar.`,
        prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })), 'ALTA', u.id);
      return p;
    });
    return reply.status(201).send(r);
  });

  /** El solicitante corrige (o completa) el permiso; vuelve a quedar solicitado para la revisión de prevención. */
  app.put('/permisos-trabajo/:id', { preHandler: solicitar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCorregirPermisoTrabajo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.solicitado_por !== u.id) throw new ErrorSigi(403, 'NO_SOLICITANTE', 'Solo quien solicitó el permiso lo corrige');
      if (p.estado !== 'SOLICITADO' && p.estado !== 'CORRECCION') throw new ErrorSigi(409, 'ESTADO', 'Solo se corrige un permiso solicitado o devuelto para corrección');
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').selectAll().where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      const act = await trx.updateTable('permiso_trabajo').set({ descripcion: d.descripcion, ubicacion: d.ubicacion ?? null, inicio_previsto: d.inicio_previsto,
        fin_previsto: d.fin_previsto, requisitos: JSON.stringify(requisitosDelTipo(tipo, d.requisitos)), estado: 'SOLICITADO' }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await agregarDetalle(trx, u, id, p.maquina_id, d);
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_CORREGIDO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, ip: req.ip });
      if (p.estado === 'CORRECCION') {
        const dest = p.correccion_por ? [p.correccion_por] : await aprobadoresPermisoTrabajo(trx, p.maquina_id);
        await avisar(trx, p, 'Permiso de trabajo corregido', `${nombre(u)} corrigió el permiso. Revíselo para autorizar.`, dest.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })), 'ALTA', u.id);
      }
      return act;
    });
  });

  /** Autorización de prevención: firma electrónica (clave o PIN), fecha y hora del servidor y vigencia. */
  app.post('/permisos-trabajo/:id/autorizar', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaAutorizarPermisoTrabajo.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', p.estado === 'CORRECCION' ? 'El permiso espera la corrección del solicitante' : 'El permiso no está pendiente de autorización');
      if (p.solicitado_por === u.id || (await trabajadores(trx, id)).includes(u.id)) throw new ErrorSigi(409, 'FIRMA_PROPIA', 'Quien solicita o trabaja bajo el permiso no lo autoriza');
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').selectAll().where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      const faltan = p.requisitos.filter((r) => !r.cumple).map((r) => r.requisito);
      if (faltan.length) throw new ErrorSigi(409, 'REQUISITOS', `Hay requisitos sin confirmar: ${faltan.join('; ')}. Pida la corrección al solicitante.`);
      const horas = Math.min(d.vigencia_horas ?? tipo.vigencia_horas, tipo.vigencia_horas);
      // Una sola lectura del reloj: con dos clock_timestamp() el término quedaba microsegundos sobre el máximo del tipo y el trigger lo rechazaba.
      const ahora = (await sql<{ t: Date }>`SELECT clock_timestamp() AS t`.execute(trx)).rows[0]!.t;
      const act = await trx.updateTable('permiso_trabajo').set({ estado: 'AUTORIZADO', autorizado_por: u.id, autorizado_en: ahora,
        autorizado_hasta: new Date(ahora.getTime() + horas * 3_600_000), observaciones_prevencion: d.observaciones ?? null })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_AUTORIZADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: d.observaciones ?? null, datos: { vigencia_horas: horas, metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      await avisar(trx, p, 'Permiso de trabajo autorizado', `${nombre(u)} autorizó el permiso por ${horas} h.${d.observaciones ? ` ${d.observaciones}` : ''}`, await alEquipo(trx, p), 'MEDIA', u.id);
      return act;
    });
  });

  app.post('/permisos-trabajo/:id/correccion', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', 'El permiso no está pendiente de revisión');
      await trx.updateTable('permiso_trabajo').set({ estado: 'CORRECCION', correccion_motivo: motivo, correccion_por: u.id, correccion_en: sql`clock_timestamp()` as never })
        .where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_CORRECCION', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, observaciones: motivo, ip: req.ip });
      await avisar(trx, p, 'Corregir permiso de trabajo', `${nombre(u)} pidió corregir el permiso: ${motivo}`, await alEquipo(trx, p), 'ALTA', u.id);
      return { ok: true };
    });
  });

  app.post('/permisos-trabajo/:id/rechazar', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', 'El permiso no está pendiente de revisión');
      await trx.updateTable('permiso_trabajo').set({ estado: 'RECHAZADO', rechazado_por: u.id, rechazado_en: sql`clock_timestamp()` as never, motivo_rechazo: motivo })
        .where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_RECHAZADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, observaciones: motivo, ip: req.ip });
      await avisar(trx, p, 'Permiso de trabajo rechazado', `${nombre(u)} rechazó el permiso: ${motivo}`, await alEquipo(trx, p), 'ALTA', u.id);
      return { ok: true };
    });
  });

  /** Cierre con firma: el trabajo terminó y el área quedó normalizada. */
  app.post('/permisos-trabajo/:id/cerrar', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCerrarPermisoTrabajo.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'AUTORIZADO') throw new ErrorSigi(409, 'ESTADO', 'Solo se cierra un permiso autorizado');
      const participa = p.solicitado_por === u.id || (await trabajadores(trx, id)).includes(u.id);
      if (!participa && !u.permisos.has('permiso_trabajo.aprobar')) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Cierra el permiso quien lo solicitó, quien trabaja bajo él o prevención');
      await trx.updateTable('permiso_trabajo').set({ estado: 'CERRADO', cerrado_por: u.id, cerrado_en: sql`clock_timestamp()` as never, observaciones_cierre: d.observaciones ?? null })
        .where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_CERRADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: d.observaciones ?? null, datos: { metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      const dest = [...await alEquipo(trx, p), ...(p.autorizado_por ? [{ usuarioId: p.autorizado_por, motivo: 'PREVENCION' as const }] : [])];
      await avisar(trx, p, 'Permiso de trabajo cerrado', `${nombre(u)} cerró el permiso: trabajo terminado y área normalizada.`, dest, 'BAJA', u.id);
      return { ok: true };
    });
  });

  app.post('/permisos-trabajo/:id/anular', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO' && p.estado !== 'CORRECCION') throw new ErrorSigi(409, 'ESTADO', 'Solo se anula un permiso aún no autorizado');
      if (p.solicitado_por !== u.id && !u.permisos.has('permiso_trabajo.aprobar')) throw new ErrorSigi(403, 'NO_SOLICITANTE', 'Anula el permiso quien lo solicitó o prevención');
      await trx.updateTable('permiso_trabajo').set({ estado: 'ANULADO', cerrado_por: u.id, cerrado_en: sql`clock_timestamp()` as never, observaciones_cierre: motivo }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_ANULADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, observaciones: motivo, ip: req.ip });
      if (p.solicitud_id) await publicarAviso(trx, { t: 'solicitud', id: p.solicitud_id });
      if (p.orden_id) await publicarAviso(trx, { t: 'orden', id: p.orden_id });
      return { ok: true };
    });
  });
};
