import type { FastifyInstance } from 'fastify';
import { z, type ZodTypeAny } from 'zod';
import type { CodigoPermiso } from '@sigi/shared';
import { exigirPermiso } from '../../core/acceso';
import { enTransaccion, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';

/**
 * Fábrica de rutas CRUD para tablas maestras. No existe borrado físico: los registros se desactivan.
 * Cada alta, modificación y cambio de estado deja un evento; la auditoría (antes/después) la escribe la base de datos.
 */
export interface ConfigCrud {
  ruta: string;
  tabla: string;
  entidad: string;               // nombre legible en singular, para mensajes
  permiso: CodigoPermiso;
  permisosLectura?: CodigoPermiso[];
  esquema: ZodTypeAny;
  orden: string[];
  /** Validaciones adicionales dentro de la transacción (coherencia jerárquica, etc.). */
  validar?: (trx: Trx, datos: Record<string, unknown>, id: string | null) => Promise<void>;
  /** Para eventos ligados a una máquina. */
  maquinaId?: (registro: Record<string, unknown>) => string | null;
  prefijoEvento: string;         // p. ej. 'MAQUINA' → MAQUINA_CREADA / MAQUINA_MODIFICADA
  genero: 'A' | 'O';             // concordancia del nombre del evento (CREADA / CREADO)
  filtros?: string[];            // columnas filtrables por query string (= valor)
  /** Registros dependientes que deben desactivarse antes que este. */
  hijos?: { tabla: string; columna: string; nombre: string }[];
}

const idParam = z.object({ id: z.string().uuid('Identificador inválido') });

export function registrarCrud(app: FastifyInstance, c: ConfigCrud) {
  const { db } = app;
  // La tabla es dinámica: se valida en la configuración, no viene del usuario.
  const tabla = c.tabla as 'planta';
  const lectura = exigirPermiso(c.permiso, ...(c.permisosLectura ?? []));
  const escritura = exigirPermiso(c.permiso);
  const evMaquina = (r: Record<string, unknown>) => c.maquinaId?.(r) ?? null;

  app.get(`/${c.ruta}`, { preHandler: lectura }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    let consulta = db.selectFrom(tabla).selectAll();
    if (q.incluir_inactivos !== 'true') consulta = consulta.where('activo', '=', true);
    for (const f of c.filtros ?? []) {
      const v = q[f];
      if (v) consulta = consulta.where(f as 'id', '=', z.string().uuid().parse(v));
    }
    for (const o of c.orden) consulta = consulta.orderBy(o as 'nombre');
    return consulta.execute();
  });

  app.get(`/${c.ruta}/:id`, { preHandler: lectura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const fila = await db.selectFrom(tabla).selectAll().where('id', '=', id).executeTakeFirst();
    if (!fila) throw noEncontrado(c.entidad);
    return fila;
  });

  app.post(`/${c.ruta}`, { preHandler: escritura }, async (req, reply) => {
    const datos = c.esquema.parse(req.body) as Record<string, unknown>;
    const u = req.usuario!;
    const creado = await enTransaccion(db, u.id, async (trx) => {
      await c.validar?.(trx, datos, null);
      const fila = await trx.insertInto(tabla).values(datos as never).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, {
        tipo: `${c.prefijoEvento}_CREAD${c.genero}`, usuarioId: u.id, entidad: c.tabla, entidadId: fila.id,
        maquinaId: evMaquina(fila as never), ip: req.ip,
      });
      return fila;
    });
    return reply.status(201).send(creado);
  });

  app.put(`/${c.ruta}/:id`, { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const datos = c.esquema.parse(req.body) as Record<string, unknown>;
    const u = req.usuario!;
    return enTransaccion(db, u.id, async (trx) => {
      await c.validar?.(trx, datos, id);
      const fila = await trx.updateTable(tabla).set(datos as never).where('id', '=', id).returningAll().executeTakeFirst();
      if (!fila) throw noEncontrado(c.entidad);
      await registrarEvento(trx, {
        tipo: `${c.prefijoEvento}_MODIFICAD${c.genero}`, usuarioId: u.id, entidad: c.tabla, entidadId: id,
        maquinaId: evMaquina(fila as never), ip: req.ip,
      });
      return fila;
    });
  });

  app.patch(`/${c.ruta}/:id/activo`, { preHandler: escritura }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { activo, motivo } = z.object({ activo: z.boolean(), motivo: z.string().trim().max(300).optional() }).parse(req.body);
    const u = req.usuario!;
    return enTransaccion(db, u.id, async (trx) => {
      const antes = await trx.selectFrom(tabla).select(['activo']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!antes) throw noEncontrado(c.entidad);
      if (!activo) {
        for (const h of c.hijos ?? []) {
          const dep = await trx.selectFrom(h.tabla as 'nave').select('id').where(h.columna as 'planta_id', '=', id)
            .where('activo', '=', true).limit(1).executeTakeFirst();
          if (dep) throw new ErrorSigi(409, 'DEPENDENCIAS', `No se puede desactivar: tiene ${h.nombre} activos(as). Desactívelos primero.`);
        }
      }
      const fila = await trx.updateTable(tabla).set({ activo } as never).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      if (antes.activo !== activo) {
        await registrarEvento(trx, {
          tipo: `${c.prefijoEvento}_${activo ? 'ACTIVAD' : 'DESACTIVAD'}${c.genero}`, usuarioId: u.id, entidad: c.tabla, entidadId: id,
          maquinaId: evMaquina(fila as never), estadoAnterior: antes.activo ? 'activo' : 'inactivo',
          estadoNuevo: activo ? 'activo' : 'inactivo', observaciones: motivo ?? null, ip: req.ip,
        });
      }
      return fila;
    });
  });
}
