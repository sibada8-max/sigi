import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaRechazoCalidad } from '@sigi/shared';
import { exigirPermiso } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { maquinaAccesible } from '../produccion/servicio';

/**
 * Control de calidad (v0.13.0, decisión de Luis Sibada 2026-12-19): solo calidad registra el rechazo de cada registro
 * de producción (máquina y turno). El rechazo da la calidad del OEE. Se puede corregir: el evento guarda el valor anterior.
 */
export const rutasCalidad: FastifyPluginAsync = async (app) => {
  const db = app.db;

  /** Registros de producción de un día de turno, con lo producido y el rechazo registrado. */
  app.get('/calidad/registros', { preHandler: exigirPermiso('calidad.rechazo.registrar', 'indicadores.ver') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), nave_id: z.string().uuid().optional() }).parse(req.query);
    const ids = (await consultaMaquinas(db, u).clearSelect().select('m.id').$if(!!f.nave_id, (q) => q.where('nv.id', '=', f.nave_id!)).execute()).map((x) => x.id);
    if (!ids.length) return [];
    const r = await sql<{
      id: string; maquina_id: string; maquina: string; nave: string; turno: string | null; operador: string; hora_inicio: Date; hora_fin: Date | null;
      unidad: string; por_gpm: boolean; producido: string | null; piezas_rechazadas: string | null; causa_rechazo: string | null;
      rechazo_registrado_por: string | null; rechazo_registrado_en: Date | null;
    }>`
      SELECT r.id, m.id AS maquina_id, m.nombre AS maquina, nv.nombre AS nave, t.nombre AS turno, o.nombres || ' ' || o.apellidos AS operador,
             r.hora_inicio, r.hora_fin, CASE WHEN r.golpes_brutos IS NOT NULL OR EXISTS (SELECT 1 FROM registro_gpm g WHERE g.registro_produccion_id = r.id) THEN 'bandejas' ELSE r.unidad END AS unidad,
             EXISTS (SELECT 1 FROM registro_gpm g WHERE g.registro_produccion_id = r.id) AS por_gpm,
             coalesce(r.produccion_bruta, r.volumen_producido) AS producido, r.piezas_rechazadas, r.causa_rechazo,
             q.nombres || ' ' || q.apellidos AS rechazo_registrado_por, r.rechazo_registrado_en
        FROM registro_produccion r JOIN maquina m ON m.id = r.maquina_id JOIN area a ON a.id = m.area_id JOIN nave nv ON nv.id = a.nave_id
        JOIN usuario o ON o.id = r.operador_id LEFT JOIN turno t ON t.id = r.turno_id LEFT JOIN usuario q ON q.id = r.rechazo_registrado_por
       WHERE r.fecha_turno = ${f.fecha}::date AND r.maquina_id = ANY(${ids}::uuid[])
       ORDER BY nv.nombre, m.nombre, r.hora_inicio`.execute(db);
    return r.rows;
  });

  /** Registra o corrige el rechazo de un registro de producción cerrado. No puede superar lo producido. */
  app.post('/calidad/registros/:id/rechazo', { preHandler: exigirPermiso('calidad.rechazo.registrar') }, async (req) => {
    const u = req.usuario!;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const d = esquemaRechazoCalidad.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await trx.selectFrom('registro_produccion').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw noEncontrado('Registro de producción');
      await maquinaAccesible(trx, u, r.maquina_id);
      if (!r.hora_fin) throw new ErrorSigi(409, 'REGISTRO_ABIERTO', 'El registro sigue abierto: el rechazo se registra cuando el operador lo cierra');
      const producido = Number(r.produccion_bruta ?? r.volumen_producido ?? 0);
      if (d.piezas_rechazadas > producido + 0.001) {
        throw new ErrorSigi(400, 'VALIDACION', `El rechazo (${d.piezas_rechazadas}) no puede superar lo producido (${Math.round(producido)})`, { campos: { piezas_rechazadas: 'Mayor que lo producido' } });
      }
      const fila = await trx.updateTable('registro_produccion').set({
        piezas_rechazadas: d.piezas_rechazadas, causa_rechazo: d.piezas_rechazadas > 0 ? d.causa_rechazo ?? null : null,
        rechazo_registrado_por: u.id, rechazo_registrado_en: sql`clock_timestamp()` as never,
      }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, {
        tipo: r.piezas_rechazadas == null ? 'RECHAZO_REGISTRADO' : 'RECHAZO_CORREGIDO', usuarioId: u.id, entidad: 'registro_produccion', entidadId: id, maquinaId: r.maquina_id,
        observaciones: fila.causa_rechazo, datos: { piezas_rechazadas: d.piezas_rechazadas, producido, anterior: r.piezas_rechazadas == null ? null : Number(r.piezas_rechazadas) }, ip: req.ip,
      });
      return fila;
    });
  });
};
