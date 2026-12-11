import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';

const filtros = z.object({
  desde: z.string().datetime({ offset: true }).optional(),
  hasta: z.string().datetime({ offset: true }).optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});

/** Consulta de la bitácora de eventos y del historial de auditoría (solo lectura). */
export const rutasAuditoria: FastifyPluginAsync = async (app) => {
  const { db } = app;

  app.get('/eventos', { preHandler: exigirPermiso('auditoria.ver') }, async (req) => {
    const f = filtros.extend({
      tipo: z.string().trim().max(60).optional(),
      usuario_id: z.string().uuid().optional(),
      maquina_id: z.string().uuid().optional(),
    }).parse(req.query);
    let q = db.selectFrom('evento as e').leftJoin('usuario as u', 'u.id', 'e.usuario_id').leftJoin('maquina as m', 'm.id', 'e.maquina_id')
      .select(['e.id', 'e.ocurrido_en', 'e.tipo', 'e.entidad', 'e.entidad_id', 'e.estado_anterior', 'e.estado_nuevo', 'e.observaciones',
        'e.datos', 'e.ip', 'u.username', 'm.nombre as maquina']);
    if (f.tipo) q = q.where('e.tipo', '=', f.tipo.toUpperCase());
    if (f.usuario_id) q = q.where('e.usuario_id', '=', f.usuario_id);
    if (f.maquina_id) q = q.where('e.maquina_id', '=', f.maquina_id);
    if (f.desde) q = q.where('e.ocurrido_en', '>=', new Date(f.desde) as never);
    if (f.hasta) q = q.where('e.ocurrido_en', '<', new Date(f.hasta) as never);
    return q.orderBy('e.id', 'desc').limit(f.limite).execute();
  });

  app.get('/auditoria', { preHandler: exigirPermiso('auditoria.ver') }, async (req) => {
    const f = filtros.extend({
      tabla: z.string().trim().regex(/^[a-z_]+$/).optional(),
      registro_id: z.string().trim().max(80).optional(),
    }).parse(req.query);
    let q = db.selectFrom('auditoria as a').leftJoin('usuario as u', 'u.id', 'a.usuario_id')
      .select(['a.id', 'a.ocurrido_en', 'a.tabla', 'a.registro_id', 'a.operacion', 'a.cambios', 'a.antes', 'a.despues', 'u.username']);
    if (f.tabla) q = q.where('a.tabla', '=', f.tabla);
    if (f.registro_id) q = q.where('a.registro_id', '=', f.registro_id);
    if (f.desde) q = q.where('a.ocurrido_en', '>=', new Date(f.desde) as never);
    if (f.hasta) q = q.where('a.ocurrido_en', '<', new Date(f.hasta) as never);
    return q.orderBy('a.id', 'desc').limit(f.limite).execute();
  });
};
