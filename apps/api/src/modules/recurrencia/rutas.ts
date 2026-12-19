import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaCerrarRecurrencia, esquemaConfiguracionRecurrencia, esquemaGrupoRecurrencia, esquemaRevisarRecurrencia } from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { publicarAviso } from '../notificaciones/servicio';
import { normalizar, singular, terminosDeTexto } from './palabras';
import { configuracionRecurrencia, ESTADOS_VIGENTES, gruposActivos, palabrasMaquina } from './servicio';

const idParam = z.object({ id: z.string().uuid() });
const limpiar = (palabras: string[]) => [...new Set(palabras.map((p) => normalizar(p).split(' ').map(singular).join(' ')).filter((p) => p.length >= 2))];

/** Aviso de falla recurrente visible para el usuario (máquina dentro de su alcance). */
async function avisoVisible(db: Db | Trx, u: UsuarioSesion, id: string, bloquear = false) {
  let q = db.selectFrom('falla_recurrente').selectAll().where('id', '=', id);
  if (bloquear) q = q.forUpdate();
  const r = await q.executeTakeFirst();
  if (!r) throw noEncontrado('Falla recurrente');
  const visible = await consultaMaquinas(db as Db, u, true).where('m.id', '=', r.maquina_id).executeTakeFirst();
  if (!visible) throw noEncontrado('Falla recurrente');
  return r;
}

/** Vincula el aviso con la orden que lo lleva a la carta Gantt (la llama la creación de órdenes). */
export async function vincularOrdenRecurrencia(trx: Trx, u: UsuarioSesion, avisoId: string, orden: { id: string; codigo: string; maquina_id: string; programa_id: string | null }, ip?: string) {
  const r = await avisoVisible(trx, u, avisoId, true).catch(() => { throw new ErrorSigi(400, 'VALIDACION', 'Falla recurrente inválida', { campos: { falla_recurrente_id: 'Falla recurrente inválida' } }); });
  if (!(ESTADOS_VIGENTES as readonly string[]).includes(r.estado)) throw new ErrorSigi(409, 'RECURRENCIA_CERRADA', 'La falla recurrente ya fue cerrada');
  if (r.maquina_id !== orden.maquina_id) throw new ErrorSigi(400, 'VALIDACION', 'La orden debe ser de la misma máquina que la falla recurrente', { campos: { maquina_id: 'Otra máquina' } });
  await trx.updateTable('falla_recurrente').set({ estado: 'EN_CARTA_GANTT', orden_id: orden.id }).where('id', '=', r.id).execute();
  await registrarEvento(trx, { tipo: 'FALLA_RECURRENTE_EN_CARTA_GANTT', usuarioId: u.id, entidad: 'falla_recurrente', entidadId: r.id, maquinaId: r.maquina_id,
    estadoAnterior: r.estado, estadoNuevo: 'EN_CARTA_GANTT', observaciones: `${r.codigo} → orden ${orden.codigo}`, datos: { orden_id: orden.id, programa_id: orden.programa_id }, ip });
  await publicarAviso(trx, { t: 'falla_recurrente', id: r.id });
}

/**
 * Fallas recurrentes (v0.14.0): avisos al supervisor cuando una falla se repite más de lo permitido dentro de la ventana,
 * su revisión, su paso a la carta Gantt y las palabras asociadas que SIGI usa para reconocer la misma falla.
 */
export const rutasRecurrencia: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const ver = exigirPermiso('preventivo.gestionar', 'supervision.panel');
  const gestionar = exigirPermiso('preventivo.gestionar');

  const columnas = (u: UsuarioSesion) => {
    const visibles = consultaMaquinas(db, u, true).clearSelect().select('m.id');
    return db.selectFrom('falla_recurrente as r').innerJoin('maquina as m', 'm.id', 'r.maquina_id').innerJoin('area as ar', 'ar.id', 'm.area_id').innerJoin('nave as nv', 'nv.id', 'ar.nave_id')
      .leftJoin('especialidad as e', 'e.id', 'r.especialidad_id').leftJoin('orden_trabajo as o', 'o.id', 'r.orden_id')
      .leftJoin('programa_mantencion as pg', 'pg.id', 'o.programa_id')
      .leftJoin('usuario as ur', 'ur.id', 'r.revisada_por').leftJoin('usuario as uc', 'uc.id', 'r.cerrada_por')
      .select(['r.id', 'r.codigo', 'r.maquina_id', 'r.especialidad_id', 'r.termino', 'r.nombre', 'r.palabras', 'r.estado', 'r.cantidad', 'r.primera_en', 'r.ultima_en',
        'r.ventana_horas', 'r.repeticiones_permitidas', 'r.orden_id', 'r.revisada_en', 'r.nota_revision', 'r.cerrada_en', 'r.motivo_cierre', 'r.detectada_en',
        'm.nombre as maquina', 'nv.nombre as nave', 'ar.nombre as area', 'e.nombre as especialidad', 'e.codigo as especialidad_codigo',
        'o.codigo as orden_codigo', 'o.estado as orden_estado', 'o.fecha_programada as orden_fecha', 'o.titulo as orden_titulo',
        'pg.id as programa_id', 'pg.codigo as programa_codigo', 'pg.titulo as programa_titulo',
        sql<string | null>`ur.nombres || ' ' || ur.apellidos`.as('revisada_por'), sql<string | null>`uc.nombres || ' ' || uc.apellidos`.as('cerrada_por')])
      .where('r.maquina_id', 'in', visibles);
  };

  app.get('/fallas-recurrentes', { preHandler: ver }, async (req) => {
    const q = z.object({ estado: z.enum(['vigentes', 'cerradas', 'todas']).default('vigentes') }).parse(req.query);
    let c = columnas(req.usuario!);
    if (q.estado === 'vigentes') c = c.where('r.estado', 'in', [...ESTADOS_VIGENTES]);
    if (q.estado === 'cerradas') c = c.where('r.estado', 'in', ['CERRADA', 'DESCARTADA']);
    return c.orderBy(sql`CASE r.estado WHEN 'ABIERTA' THEN 0 WHEN 'EN_REVISION' THEN 1 WHEN 'EN_CARTA_GANTT' THEN 2 ELSE 3 END`).orderBy('r.ultima_en', 'desc').limit(300).execute();
  });

  // ------------------------------------------------------------- Configuración y palabras asociadas
  app.get('/fallas-recurrentes/configuracion', { preHandler: ver }, async () => {
    const conf = await configuracionRecurrencia(db);
    const grupos = await db.selectFrom('recurrencia_grupo as g').leftJoin('usuario as u', 'u.id', 'g.creado_por')
      .select(['g.id', 'g.nombre', 'g.palabras', 'g.actualizado_en', sql<string | null>`u.nombres || ' ' || u.apellidos`.as('creado_por')])
      .where('g.activo', '=', true).orderBy('g.nombre').execute();
    return { ...conf, grupos };
  });

  app.put('/fallas-recurrentes/configuracion', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const d = esquemaConfiguracionRecurrencia.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const antes = await configuracionRecurrencia(trx);
      const r = await trx.updateTable('configuracion_recurrencia').set({ activo: d.activo, ventana_horas: d.ventana_horas, repeticiones_permitidas: d.repeticiones_permitidas,
        palabras_ignoradas: limpiar(d.palabras_ignoradas), actualizado_por: u.id, actualizado_en: sql`now()` as never }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'RECURRENCIA_CONFIGURADA', usuarioId: u.id, entidad: 'configuracion_recurrencia',
        observaciones: `Más de ${r.repeticiones_permitidas} veces en ${r.ventana_horas} h${r.activo ? '' : ' (desactivada)'}`,
        datos: { antes: { activo: antes.activo, ventana_horas: antes.ventana_horas, repeticiones_permitidas: antes.repeticiones_permitidas } }, ip: req.ip });
      return r;
    });
  });

  app.post('/fallas-recurrentes/grupos', { preHandler: gestionar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaGrupoRecurrencia.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      if (await trx.selectFrom('recurrencia_grupo').select('id').where('activo', '=', true).where(sql<boolean>`lower(nombre) = lower(${d.nombre})`).executeTakeFirst()) {
        throw new ErrorSigi(409, 'DUPLICADO', 'Ya existe un grupo con ese nombre', { campos: { nombre: 'Nombre repetido' } });
      }
      const g = await trx.insertInto('recurrencia_grupo').values({ nombre: d.nombre, palabras: limpiar(d.palabras), creado_por: u.id }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'RECURRENCIA_GRUPO_CREADO', usuarioId: u.id, entidad: 'recurrencia_grupo', entidadId: g.id, observaciones: `${g.nombre}: ${g.palabras.join(', ')}`, ip: req.ip });
      return g;
    });
    return reply.status(201).send(r);
  });

  app.put('/fallas-recurrentes/grupos/:id', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaGrupoRecurrencia.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      if (await trx.selectFrom('recurrencia_grupo').select('id').where('activo', '=', true).where('id', '<>', id).where(sql<boolean>`lower(nombre) = lower(${d.nombre})`).executeTakeFirst()) {
        throw new ErrorSigi(409, 'DUPLICADO', 'Ya existe un grupo con ese nombre', { campos: { nombre: 'Nombre repetido' } });
      }
      const g = await trx.updateTable('recurrencia_grupo').set({ nombre: d.nombre, palabras: limpiar(d.palabras) }).where('id', '=', id).where('activo', '=', true).returningAll().executeTakeFirst();
      if (!g) throw noEncontrado('Grupo de palabras');
      await registrarEvento(trx, { tipo: 'RECURRENCIA_GRUPO_MODIFICADO', usuarioId: u.id, entidad: 'recurrencia_grupo', entidadId: g.id, observaciones: `${g.nombre}: ${g.palabras.join(', ')}`, ip: req.ip });
      return g;
    });
  });

  app.post('/fallas-recurrentes/grupos/:id/desactivar', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    return enTransaccion(db, u.id, async (trx) => {
      const g = await trx.updateTable('recurrencia_grupo').set({ activo: false }).where('id', '=', id).where('activo', '=', true).returningAll().executeTakeFirst();
      if (!g) throw noEncontrado('Grupo de palabras');
      await registrarEvento(trx, { tipo: 'RECURRENCIA_GRUPO_DESACTIVADO', usuarioId: u.id, entidad: 'recurrencia_grupo', entidadId: g.id, observaciones: g.nombre, ip: req.ip });
      return g;
    });
  });

  /** Prueba: qué entiende SIGI de un texto de falla (para revisar las palabras asociadas). */
  app.post('/fallas-recurrentes/probar', { preHandler: ver }, async (req) => {
    const d = z.object({ texto: z.string().trim().min(1).max(2000), maquina_id: z.string().uuid().nullable().optional() }).parse(req.body);
    const conf = await configuracionRecurrencia(db);
    const m = d.maquina_id ? await consultaMaquinas(db, req.usuario!, true).where('m.id', '=', d.maquina_id).executeTakeFirst() : null;
    const terminos = terminosDeTexto(d.texto, await gruposActivos(db), [...conf.palabras_ignoradas, ...(m ? palabrasMaquina(m) : [])]);
    return { terminos: terminos.map((t) => ({ nombre: t.nombre, grupo: t.clave.startsWith('g:'), palabras: t.palabras })) };
  });

  // ------------------------------------------------------------- Detalle y decisiones del supervisor
  app.get('/fallas-recurrentes/:id', { preHandler: ver }, async (req) => {
    const { id } = idParam.parse(req.params);
    const r = await columnas(req.usuario!).where('r.id', '=', id).executeTakeFirst();
    if (!r) throw noEncontrado('Falla recurrente');
    const fallas = await db.selectFrom('falla_recurrente_falla as rf').innerJoin('falla as f', 'f.id', 'rf.falla_id')
      .innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id').innerJoin('usuario as u', 'u.id', 'f.reportado_por')
      .leftJoin('detencion as d', 'd.id', 'f.detencion_id').leftJoin('solicitud_mantenimiento as s', 's.falla_id', 'f.id')
      .select(['f.id', 'f.codigo', 'f.descripcion', 'f.observaciones', 'f.reportado_en', 'f.prioridad', 'f.estado_maquina', 't.nombre as tipo', 'd.codigo as detencion',
        's.id as solicitud_id', 's.codigo as solicitud', 's.estado as solicitud_estado',
        sql<string>`u.nombres || ' ' || u.apellidos`.as('reportado_por'),
        sql<number | null>`CASE WHEN d.id IS NULL THEN NULL ELSE round(extract(epoch FROM coalesce(d.fin, now()) - d.inicio) / 60)::int END`.as('minutos_detenida'),
        // Lo que encontró el técnico: sirve para revisar a fondo.
        sql<string | null>`(SELECT string_agg(concat_ws(' · ', nullif(i.diagnostico, ''), nullif(i.causa, ''), nullif(i.trabajo_realizado, '')), ' | ')
                             FROM intervencion i WHERE i.solicitud_id = s.id AND i.finalizada_en IS NOT NULL)`.as('lo_que_encontro_el_tecnico')])
      .where('rf.falla_recurrente_id', '=', id).orderBy('f.reportado_en').execute();
    return { ...r, fallas };
  });

  app.post('/fallas-recurrentes/:id/revisar', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaRevisarRecurrencia.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await avisoVisible(trx, u, id, true);
      if (!(ESTADOS_VIGENTES as readonly string[]).includes(r.estado)) throw new ErrorSigi(409, 'RECURRENCIA_CERRADA', 'La falla recurrente ya fue cerrada');
      // Si ya está en la carta Gantt, se conserva ese estado y se registra la nota de revisión.
      const estado = r.estado === 'EN_CARTA_GANTT' ? 'EN_CARTA_GANTT' : 'EN_REVISION';
      const x = await trx.updateTable('falla_recurrente').set({ estado, revisada_por: u.id, revisada_en: sql`now()` as never, nota_revision: d.nota })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'FALLA_RECURRENTE_EN_REVISION', usuarioId: u.id, entidad: 'falla_recurrente', entidadId: id, maquinaId: r.maquina_id,
        estadoAnterior: r.estado, estadoNuevo: estado, observaciones: d.nota, ip: req.ip });
      await publicarAviso(trx, { t: 'falla_recurrente', id });
      return x;
    });
  });

  app.post('/fallas-recurrentes/:id/cerrar', { preHandler: gestionar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCerrarRecurrencia.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await avisoVisible(trx, u, id, true);
      if (!(ESTADOS_VIGENTES as readonly string[]).includes(r.estado)) throw new ErrorSigi(409, 'RECURRENCIA_CERRADA', 'La falla recurrente ya fue cerrada');
      const estado = d.descartar ? 'DESCARTADA' : 'CERRADA';
      const x = await trx.updateTable('falla_recurrente').set({ estado, cerrada_por: u.id, cerrada_en: sql`now()` as never, motivo_cierre: d.motivo })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: d.descartar ? 'FALLA_RECURRENTE_DESCARTADA' : 'FALLA_RECURRENTE_CERRADA', usuarioId: u.id, entidad: 'falla_recurrente', entidadId: id,
        maquinaId: r.maquina_id, estadoAnterior: r.estado, estadoNuevo: estado, observaciones: d.motivo, ip: req.ip });
      await publicarAviso(trx, { t: 'falla_recurrente', id });
      return x;
    });
  });
};
