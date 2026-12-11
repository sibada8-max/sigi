import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { exigirPermiso, exigirSesionActiva } from '../../core/acceso';
import { noEncontrado } from '../../core/errores';
import { consultaMaquinas } from './consultas';

const idParam = z.object({ id: z.string().uuid('Identificador inválido') });

export const rutasActivos: FastifyPluginAsync = async (app) => {
  const { db } = app;

  /** Máquinas visibles para el usuario según su alcance (planta, nave, área). */
  app.get('/maquinas', { preHandler: exigirPermiso('maquinas.ver', 'maquinas.ver_todas') }, async (req) => {
    const q = z.object({ buscar: z.string().trim().max(60).optional() }).parse(req.query);
    let consulta = consultaMaquinas(db, req.usuario!);
    if (q.buscar) {
      const patron = `%${q.buscar.replace(/[\\%_]/g, '\\$&')}%`;
      consulta = consulta.where((eb) => eb.or([eb('m.nombre', 'ilike', patron), eb('m.codigo', 'ilike', patron)]));
    }
    return consulta.orderBy('pl.nombre').orderBy('nv.nombre').orderBy('ar.nombre').orderBy('m.nombre').execute();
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
    return { maquina, responsables, eventos, cambios };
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
    return { plantas, naves, areas, departamentos, puestos, especialidades, turnos };
  });
};
