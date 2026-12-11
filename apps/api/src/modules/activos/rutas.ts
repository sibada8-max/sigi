import type { FastifyPluginAsync } from 'fastify';
import { rutasTurnos } from './turnos';
import { sql } from 'kysely';
import { z } from 'zod';
import { exigirPermiso, exigirSesionActiva } from '../../core/acceso';
import { noEncontrado } from '../../core/errores';
import { consultaMaquinas } from './consultas';

const idParam = z.object({ id: z.string().uuid('Identificador inválido') });

export const rutasActivos: FastifyPluginAsync = async (app) => {
  const { db } = app;
  await app.register(rutasTurnos);

  /** Máquinas visibles para el usuario según su alcance (planta, nave, área). */
  app.get('/maquinas', { preHandler: exigirPermiso('maquinas.ver', 'maquinas.ver_todas') }, async (req) => {
    const q = z.object({ buscar: z.string().trim().max(60).optional() }).parse(req.query);
    let consulta = consultaMaquinas(db, req.usuario!);
    if (q.buscar) {
      const patron = `%${q.buscar.replace(/[\\%_]/g, '\\$&')}%`;
      consulta = consulta.where((eb) => eb.or([eb('m.nombre', 'ilike', patron), eb('m.codigo', 'ilike', patron)]));
    }
    // Estado operativo para las tarjetas: detención abierta y fallas con solicitud abierta (se ve en rojo en el inicio).
    return consulta.select([
      sql<string | null>`(SELECT d.categoria FROM detencion d WHERE d.maquina_id = m.id AND d.fin IS NULL)`.as('detencion_categoria'),
      sql<Date | null>`(SELECT d.inicio FROM detencion d WHERE d.maquina_id = m.id AND d.fin IS NULL)`.as('detenida_desde'),
      sql<number>`(SELECT count(*)::int FROM solicitud_mantenimiento s WHERE s.maquina_id = m.id AND s.cerrada_en IS NULL)`.as('solicitudes_abiertas'),
      sql<string | null>`(SELECT e.nombre FROM solicitud_mantenimiento s JOIN estado_solicitud e ON e.codigo = s.estado WHERE s.maquina_id = m.id AND s.cerrada_en IS NULL
        ORDER BY CASE s.prioridad WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 WHEN 'MEDIA' THEN 3 ELSE 4 END, s.creada_en LIMIT 1)`.as('solicitud_estado'),
      sql<boolean>`EXISTS (SELECT 1 FROM solicitud_mantenimiento s JOIN falla f ON f.id = s.falla_id WHERE s.maquina_id = m.id AND s.cerrada_en IS NULL
        AND f.estado_maquina = 'OPERANDO_RESTRINGIDA')`.as('restringida'),
    ]).orderBy('pl.nombre').orderBy('nv.nombre').orderBy('ar.nombre').orderBy('m.nombre').execute();
  });

  /** Ficha digital de la máquina (sección 12). En la etapa 1 incluye identificación, ubicación,
   *  responsables y la bitácora de eventos y cambios; fallas e intervenciones se agregan en las etapas 2 y 3. */
  app.get('/maquinas/:id', { preHandler: exigirPermiso('maquinas.ver', 'maquinas.ver_todas') }, async (req) => {
    const { id } = idParam.parse(req.params);
    const maquina = await consultaMaquinas(db, req.usuario!, true).where('m.id', '=', id).executeTakeFirst();
    if (!maquina) throw noEncontrado('Máquina');

    const [responsables, eventos, cambios] = await Promise.all([
      db.selectFrom('responsabilidad as r')
        .innerJoin('usuario as u', 'u.id', 'r.usuario_id')
        .leftJoin('turno as t', 't.id', 'r.turno_id')
        .leftJoin('especialidad as e', 'e.id', 'r.especialidad_id')
        .select(['r.id', 'r.tipo', 'u.nombres', 'u.apellidos', 't.nombre as turno', 'e.nombre as especialidad', 'r.maquina_id', 'r.area_id', 'r.nave_id'])
        .where('r.activo', '=', true)
        .where('u.activo', '=', true)
        .where('r.planta_id', '=', maquina.planta_id)
        .where((eb) => eb.or([eb('r.maquina_id', '=', id), eb('r.maquina_id', 'is', null)]))
        .where((eb) => eb.or([eb('r.area_id', '=', maquina.area_id), eb('r.area_id', 'is', null)]))
        .where((eb) => eb.or([eb('r.nave_id', '=', maquina.nave_id), eb('r.nave_id', 'is', null)]))
        .orderBy('r.tipo').execute(),
      db.selectFrom('evento as ev').leftJoin('usuario as u', 'u.id', 'ev.usuario_id')
        .select(['ev.id', 'ev.ocurrido_en', 'ev.tipo', 'ev.estado_anterior', 'ev.estado_nuevo', 'ev.observaciones', 'u.nombres', 'u.apellidos'])
        .where('ev.maquina_id', '=', id).orderBy('ev.ocurrido_en', 'desc').limit(100).execute(),
      db.selectFrom('auditoria as a').leftJoin('usuario as u', 'u.id', 'a.usuario_id')
        .select(['a.id', 'a.ocurrido_en', 'a.operacion', 'a.cambios', 'u.nombres', 'u.apellidos'])
        .where('a.tabla', '=', 'maquina').where('a.registro_id', '=', id).orderBy('a.ocurrido_en', 'desc').limit(50).execute(),
    ]);
    const [fallas, detenciones, registros, resumen] = await Promise.all([
      db.selectFrom('falla as f').innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id').innerJoin('usuario as u', 'u.id', 'f.reportado_por')
        .leftJoin('solicitud_mantenimiento as s', 's.falla_id', 'f.id').leftJoin('estado_solicitud as e', 'e.codigo', 's.estado')
        .select(['f.id', 'f.codigo', 'f.reportado_en', 'f.categoria', 'f.prioridad', 'f.estado_maquina', 'f.descripcion', 't.nombre as tipo',
          'u.nombres', 'u.apellidos', 's.codigo as solicitud_codigo', 'e.nombre as solicitud_estado'])
        .where('f.maquina_id', '=', id).orderBy('f.reportado_en', 'desc').limit(100).execute(),
      db.selectFrom('detencion').select(['id', 'codigo', 'categoria', 'inicio', 'fin',
        sql<number>`round(extract(epoch FROM coalesce(fin, now()) - inicio))::integer`.as('segundos')])
        .where('maquina_id', '=', id).orderBy('inicio', 'desc').limit(50).execute(),
      db.selectFrom('registro_produccion as r').innerJoin('usuario as o', 'o.id', 'r.operador_id')
        .select(['r.id', 'r.fecha_turno', 'r.hora_inicio', 'r.hora_fin', 'r.volumen_producido', 'r.unidad', 'o.nombres', 'o.apellidos'])
        .where('r.maquina_id', '=', id).orderBy('r.hora_inicio', 'desc').limit(30).execute(),
      sql<{ detenido_24h: number; detenido_7d: number; detenido_30d: number; fallas_30d: number }>`
        SELECT round(sigi_segundos_detenido(${id}::uuid, now() - interval '24 hours', now()))::integer AS detenido_24h,
               round(sigi_segundos_detenido(${id}::uuid, now() - interval '7 days', now()))::integer AS detenido_7d,
               round(sigi_segundos_detenido(${id}::uuid, now() - interval '30 days', now()))::integer AS detenido_30d,
               (SELECT count(*)::int FROM falla WHERE maquina_id = ${id}::uuid AND categoria = 'TECNICA' AND reportado_en > now() - interval '30 days') AS fallas_30d`
        .execute(db).then((r) => r.rows[0]!),
    ]);
    return { maquina, responsables, eventos, cambios, fallas, detenciones, registros, resumen };
  });

  /** Catálogos de estructura para formularios y filtros. */
  app.get('/catalogo', { preHandler: exigirSesionActiva() }, async () => {
    const [plantas, naves, areas, departamentos, puestos, especialidades, turnos] = await Promise.all([
      db.selectFrom('planta').select(['id', 'codigo', 'nombre']).where('activo', '=', true).orderBy('nombre').execute(),
      db.selectFrom('nave').select(['id', 'codigo', 'nombre', 'planta_id']).where('activo', '=', true).orderBy('nombre').execute(),
      db.selectFrom('area').select(['id', 'codigo', 'nombre', 'nave_id']).where('activo', '=', true).orderBy('nombre').execute(),
      db.selectFrom('departamento').select(['id', 'nombre', 'planta_id']).where('activo', '=', true).orderBy('nombre').execute(),
      db.selectFrom('puesto_trabajo').select(['id', 'nombre', 'departamento_id']).where('activo', '=', true).orderBy('nombre').execute(),
      db.selectFrom('especialidad').select(['id', 'codigo', 'nombre']).where('activo', '=', true).orderBy('nombre').execute(),
      db.selectFrom('turno').select(['id', 'codigo', 'nombre', 'planta_id', 'hora_inicio', 'hora_fin']).where('activo', '=', true).orderBy('hora_inicio').execute(),
    ]);
    const tipos_detencion = await db.selectFrom('tipo_detencion').select(['id', 'codigo', 'nombre', 'categoria', 'solicitud_modo', 'especialidad_id'])
      .where('activo', '=', true).orderBy('orden').execute();
    return { plantas, naves, areas, departamentos, puestos, especialidades, turnos, tipos_detencion };
  });
};
