import type { FastifyPluginAsync } from 'fastify';
import { alertarNuevaSolicitud } from '../notificaciones/servicio';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaCierreProduccion, esquemaFalla, esquemaInicioProduccion, esquemaReanudar } from '@sigi/shared';
import { exigirPermiso } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { bloquearMaquina, codigo, columnasTiempos, maquinaAccesible, turnoVigente } from './servicio';

const idParam = z.object({ id: z.string().uuid('Identificador inválido') });

/** Módulo de producción (sección 5): panel del operador, registro de producción, notificación de fallas y detenciones. */
export const rutasProduccion: FastifyPluginAsync = async (app) => {
  const { db } = app;

  /** Estado actual de cada máquina visible para el usuario, con registros, detenciones y solicitudes abiertas. */
  app.get('/produccion/panel', { preHandler: exigirPermiso('produccion.registrar', 'falla.registrar', 'produccion.ver') }, async (req) => {
    const u = req.usuario!;
    const maquinas = await consultaMaquinas(db, u).orderBy('pl.nombre').orderBy('m.nombre').execute();
    const ids = maquinas.map((m) => m.id);
    if (!ids.length) return { hora_servidor: new Date().toISOString(), maquinas: [] };

    const [registros, detenciones, fallasAbiertas, solicitudes, ultimos] = await Promise.all([
      db.selectFrom('registro_produccion as r').innerJoin('usuario as o', 'o.id', 'r.operador_id')
        .select(['r.id', 'r.maquina_id', 'r.hora_inicio', 'r.contador_inicial', 'r.unidad', 'r.fecha_turno', 'o.nombres', 'o.apellidos', ...columnasTiempos()])
        .where('r.maquina_id', 'in', ids).where('r.hora_fin', 'is', null).execute(),
      db.selectFrom('detencion').select(['id', 'codigo', 'maquina_id', 'categoria', 'inicio'])
        .where('maquina_id', 'in', ids).where('fin', 'is', null).execute(),
      db.selectFrom('falla as f').innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id')
        .select(['f.id', 'f.codigo', 'f.maquina_id', 'f.detencion_id', 'f.descripcion', 'f.prioridad', 'f.estado_maquina', 'f.reportado_en', 't.nombre as tipo', 'f.categoria'])
        .where('f.maquina_id', 'in', ids)
        .where((eb) => eb.or([
          eb('f.detencion_id', 'in', eb.selectFrom('detencion').select('id').where('fin', 'is', null)),
          eb('f.id', 'in', eb.selectFrom('solicitud_mantenimiento').select('falla_id').where('cerrada_en', 'is', null)),
        ]))
        .orderBy('f.reportado_en').execute(),
      db.selectFrom('solicitud_mantenimiento as s').innerJoin('estado_solicitud as e', 'e.codigo', 's.estado')
        .select(['s.id', 's.codigo', 's.maquina_id', 's.falla_id', 's.prioridad', 's.estado', 'e.nombre as estado_nombre', 's.creada_en'])
        .where('s.maquina_id', 'in', ids).where('s.cerrada_en', 'is', null).execute(),
      db.selectFrom('registro_produccion').select(['maquina_id', sql<string | null>`(array_agg(contador_final ORDER BY hora_fin DESC))[1]`.as('ultimo_contador')])
        .where('maquina_id', 'in', ids).where('hora_fin', 'is not', null).groupBy('maquina_id').execute(),
    ]);

    return {
      hora_servidor: new Date().toISOString(),
      maquinas: maquinas.map((m) => {
        const det = detenciones.find((d) => d.maquina_id === m.id) ?? null;
        const sols = solicitudes.filter((s) => s.maquina_id === m.id);
        const reg = registros.find((r) => r.maquina_id === m.id) ?? null;
        const fallas = fallasAbiertas.filter((f) => f.maquina_id === m.id);
        const estado = det ? 'DETENIDA' : fallas.some((f) => f.estado_maquina === 'OPERANDO_RESTRINGIDA') ? 'RESTRINGIDA' : sols.length ? 'CON_SOLICITUD' : reg ? 'EN_PRODUCCION' : 'SIN_REGISTRO';
        return {
          ...m, estado, registro_abierto: reg, detencion_abierta: det, fallas_abiertas: fallas, solicitudes_abiertas: sols,
          ultimo_contador: ultimos.find((x) => x.maquina_id === m.id)?.ultimo_contador ?? null,
        };
      }),
    };
  });

  // ---------------------------------------------------------------- Registro de producción
  app.post('/produccion/registros', { preHandler: exigirPermiso('produccion.registrar') }, async (req, reply) => {
    const u = req.usuario!;
    const d = esquemaInicioProduccion.parse(req.body);
    const m = await maquinaAccesible(db, u, d.maquina_id);
    const r = await enTransaccion(db, u.id, async (trx) => {
      await bloquearMaquina(trx, m.id);
      // La hora de inicio declarada no puede ser futura ni anterior a 12 horas (validada con la hora del servidor).
      const ahora = (await sql<{ t: Date }>`SELECT now() AS t`.execute(trx)).rows[0]!.t;
      const inicio = d.hora_inicio ? new Date(d.hora_inicio) : ahora;
      if (inicio.getTime() > ahora.getTime() + 60_000) throw new ErrorSigi(400, 'VALIDACION', 'La hora de inicio no puede ser futura');
      if (ahora.getTime() - inicio.getTime() > 12 * 3600_000) throw new ErrorSigi(400, 'VALIDACION', 'La hora de inicio no puede ser anterior a 12 horas');
      const abierto = await trx.selectFrom('registro_produccion').select('id').where('maquina_id', '=', m.id).where('hora_fin', 'is', null).executeTakeFirst();
      if (abierto) throw new ErrorSigi(409, 'REGISTRO_ABIERTO', 'La máquina ya tiene un registro de producción abierto');
      const { turno_id, fecha_turno } = await turnoVigente(trx, m.planta_id);
      const fila = await trx.insertInto('registro_produccion').values({
        maquina_id: m.id, turno_id, fecha_turno, operador_id: u.id, hora_inicio: inicio,
        contador_inicial: d.contador_inicial ?? null, unidad: d.unidad, observaciones: d.observaciones ?? null,
      }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, {
        tipo: 'PRODUCCION_INICIADA', usuarioId: u.id, entidad: 'registro_produccion', entidadId: fila.id, maquinaId: m.id,
        datos: { hora_declarada: inicio.toISOString(), contador_inicial: d.contador_inicial ?? null }, ip: req.ip,
      });
      return fila;
    });
    return reply.status(201).send(r);
  });

  app.post('/produccion/registros/:id/cerrar', { preHandler: exigirPermiso('produccion.registrar') }, async (req) => {
    const u = req.usuario!;
    const { id } = idParam.parse(req.params);
    const d = esquemaCierreProduccion.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const r = await trx.selectFrom('registro_produccion').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw noEncontrado('Registro de producción');
      await maquinaAccesible(trx, u, r.maquina_id);
      if (r.hora_fin) throw new ErrorSigi(409, 'REGISTRO_CERRADO', 'El registro ya está cerrado');

      const inicial = r.contador_inicial === null ? null : Number(r.contador_inicial);
      const final = d.contador_final ?? null;
      let volumen: number;
      if (inicial !== null && final !== null) {
        if (final < inicial) throw new ErrorSigi(400, 'VALIDACION', 'El contador final no puede ser menor que el inicial');
        volumen = Math.round((final - inicial) * 100) / 100;
        if (d.volumen_producido != null && Math.abs(d.volumen_producido - volumen) > 0.001) {
          throw new ErrorSigi(400, 'VALIDACION', `El volumen informado (${d.volumen_producido}) no coincide con la diferencia de contadores (${volumen})`);
        }
      } else if (d.volumen_producido != null) {
        volumen = d.volumen_producido;
      } else {
        throw new ErrorSigi(400, 'VALIDACION', inicial === null ? 'Ingrese el volumen producido' : 'Ingrese el contador final');
      }
      await trx.updateTable('registro_produccion').set({
        hora_fin: sql`greatest(now(), hora_inicio + interval '1 second')` as never, contador_final: final, volumen_producido: volumen, cerrado_por: u.id,
        observaciones: d.observaciones ? [r.observaciones, d.observaciones].filter(Boolean).join('\n') : r.observaciones,
      }).where('id', '=', id).execute();
      const cerrado = await trx.selectFrom('registro_produccion as r').selectAll('r').select(columnasTiempos()).where('r.id', '=', id).executeTakeFirstOrThrow();
      await registrarEvento(trx, {
        tipo: 'PRODUCCION_CERRADA', usuarioId: u.id, entidad: 'registro_produccion', entidadId: id, maquinaId: r.maquina_id,
        datos: { volumen, contador_final: final, segundos_totales: cerrado.segundos_totales, segundos_detenido: cerrado.segundos_detenido }, ip: req.ip,
      });
      return cerrado;
    });
  });

  app.get('/produccion/registros', { preHandler: exigirPermiso('produccion.registrar', 'produccion.ver') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({
      maquina_id: z.string().uuid().optional(),
      desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      limite: z.coerce.number().int().min(1).max(500).default(100),
    }).parse(req.query);
    const visibles = consultaMaquinas(db, u, true).clearSelect().select('m.id');
    let q = db.selectFrom('registro_produccion as r')
      .innerJoin('maquina as m', 'm.id', 'r.maquina_id')
      .innerJoin('usuario as o', 'o.id', 'r.operador_id')
      .leftJoin('turno as t', 't.id', 'r.turno_id')
      .selectAll('r').select(['m.nombre as maquina', 'o.nombres', 'o.apellidos', 't.nombre as turno', ...columnasTiempos()])
      .where('r.maquina_id', 'in', visibles);
    if (f.maquina_id) q = q.where('r.maquina_id', '=', f.maquina_id);
    if (f.desde) q = q.where('r.fecha_turno', '>=', f.desde);
    if (f.hasta) q = q.where('r.fecha_turno', '<=', f.hasta);
    return q.orderBy('r.hora_inicio', 'desc').limit(f.limite).execute();
  });

  // ---------------------------------------------------------------- NOTIFICAR FALLA
  app.get('/tipos-detencion', { preHandler: exigirPermiso('falla.registrar', 'produccion.ver', 'solicitud.ver') }, async () =>
    db.selectFrom('tipo_detencion as t').leftJoin('especialidad as e', 'e.id', 't.especialidad_id')
      .select(['t.id', 't.codigo', 't.nombre', 't.categoria', 't.solicitud_modo', 'e.nombre as especialidad'])
      .where('t.activo', '=', true).orderBy('t.orden').orderBy('t.nombre').execute());

  /**
   * Registra una falla o detención (5.3): identificador único, hora del servidor, asociación con la máquina,
   * detención (si la máquina quedó detenida) y solicitud de mantenimiento cuando corresponde. El contador de espera
   * empieza en la hora de creación de la solicitud.
   */
  app.post('/fallas', { preHandler: exigirPermiso('falla.registrar') }, async (req, reply) => {
    const u = req.usuario!;
    const d = esquemaFalla.parse(req.body);
    const m = await maquinaAccesible(db, u, d.maquina_id);
    const resultado = await enTransaccion(db, u.id, async (trx) => {
      await bloquearMaquina(trx, m.id);
      const tipo = await trx.selectFrom('tipo_detencion').selectAll().where('id', '=', d.tipo_detencion_id).where('activo', '=', true).executeTakeFirst();
      if (!tipo) throw new ErrorSigi(400, 'VALIDACION', 'Tipo de falla no válido');
      if (d.foto_id) {
        const foto = await trx.selectFrom('archivo').select('subido_por').where('id', '=', d.foto_id).executeTakeFirst();
        if (!foto || foto.subido_por !== u.id) throw new ErrorSigi(400, 'VALIDACION', 'La fotografía no existe o no fue subida por usted');
      }
      const requiere = tipo.solicitud_modo === 'SIEMPRE' ? true : tipo.solicitud_modo === 'NUNCA' ? false : (d.requiere_mantenimiento ?? false);
      // Una falla técnica que no detiene la máquina igual requiere mantenimiento; una operacional sin detención no tiene sentido registrarla como detención.
      if (d.estado_maquina === 'OPERANDO' && !requiere) {
        throw new ErrorSigi(400, 'VALIDACION', 'Si la máquina sigue operando normalmente y no requiere mantenimiento, no hay detención que registrar');
      }

      // Detención: se abre una nueva o se agrega a la que ya está abierta en la máquina.
      let detencion: { id: string; codigo: string; categoria: string; nueva: boolean } | null = null;
      if (d.estado_maquina === 'DETENIDA') {
        const abierta = await trx.selectFrom('detencion').select(['id', 'codigo', 'categoria']).where('maquina_id', '=', m.id).where('fin', 'is', null).executeTakeFirst();
        if (abierta) {
          detencion = { ...abierta, nueva: false };
          if (abierta.categoria === 'OPERACIONAL' && tipo.categoria === 'TECNICA') {
            // La detención pasa a requerir reparación: ya no la puede reanudar el operador.
            await trx.updateTable('detencion').set({ categoria: 'TECNICA' }).where('id', '=', abierta.id).execute();
            await registrarEvento(trx, { tipo: 'DETENCION_RECATEGORIZADA', usuarioId: u.id, entidad: 'detencion', entidadId: abierta.id, maquinaId: m.id,
              estadoAnterior: 'OPERACIONAL', estadoNuevo: 'TECNICA', ip: req.ip });
            detencion.categoria = 'TECNICA';
          }
        } else {
          const cod = await codigo(trx, 'DET');
          const nueva = await trx.insertInto('detencion').values({ codigo: cod, maquina_id: m.id, categoria: tipo.categoria })
            .returning(['id', 'codigo', 'categoria']).executeTakeFirstOrThrow();
          detencion = { ...nueva, nueva: true };
          await registrarEvento(trx, { tipo: 'DETENCION_INICIADA', usuarioId: u.id, entidad: 'detencion', entidadId: nueva.id, maquinaId: m.id,
            estadoAnterior: 'OPERATIVA', estadoNuevo: 'DETENIDA', ip: req.ip });
        }
      }

      const { turno_id } = await turnoVigente(trx, m.planta_id);
      const registro = await trx.selectFrom('registro_produccion').select('id').where('maquina_id', '=', m.id).where('hora_fin', 'is', null).executeTakeFirst();
      const falla = await trx.insertInto('falla').values({
        codigo: await codigo(trx, 'FAL'), maquina_id: m.id, tipo_detencion_id: tipo.id, categoria: tipo.categoria,
        descripcion: d.descripcion, prioridad: d.prioridad, estado_maquina: d.estado_maquina, observaciones: d.observaciones ?? null,
        requiere_mantenimiento: requiere, foto_id: d.foto_id ?? null, detencion_id: detencion?.id ?? null,
        registro_produccion_id: registro?.id ?? null, turno_id, reportado_por: u.id,
      }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, {
        tipo: 'FALLA_REGISTRADA', usuarioId: u.id, entidad: 'falla', entidadId: falla.id, maquinaId: m.id,
        estadoNuevo: d.estado_maquina, observaciones: d.descripcion,
        datos: { codigo: falla.codigo, tipo: tipo.codigo, categoria: tipo.categoria, prioridad: d.prioridad, detencion: detencion?.codigo ?? null }, ip: req.ip,
      });

      let solicitud = null;
      if (requiere) {
        solicitud = await trx.insertInto('solicitud_mantenimiento').values({
          codigo: await codigo(trx, 'SOL'), falla_id: falla.id, maquina_id: m.id, prioridad: d.prioridad, estado: 'FALLA_REPORTADA',
          descripcion: d.descripcion, creada_por: u.id,
        }).returningAll().executeTakeFirstOrThrow();
        if (tipo.especialidad_id) {
          await trx.insertInto('solicitud_especialidad').values({ solicitud_id: solicitud.id, especialidad_id: tipo.especialidad_id }).execute();
        }
        await registrarEvento(trx, {
          tipo: 'SOLICITUD_CREADA', usuarioId: u.id, entidad: 'solicitud_mantenimiento', entidadId: solicitud.id, maquinaId: m.id,
          solicitudId: solicitud.id, estadoNuevo: 'FALLA_REPORTADA', datos: { codigo: solicitud.codigo, falla: falla.codigo, prioridad: d.prioridad }, ip: req.ip,
        });
        // Aviso automático a técnicos de la especialidad y a supervisores configurados (5.3 puntos 6 y 7; 6.2).
        await alertarNuevaSolicitud(trx, solicitud.id, u.id);
      }
      return { falla, detencion, solicitud };
    });
    return reply.status(201).send(resultado);
  });

  /**
   * Reanudar producción tras una detención operacional. Las detenciones técnicas no se cierran aquí:
   * requieren reparación terminada y confirmación de puesta en marcha (etapa 3, reglas 21.7 y 21.8).
   */
  app.post('/detenciones/:id/reanudar', { preHandler: exigirPermiso('puesta_marcha.confirmar') }, async (req) => {
    const u = req.usuario!;
    const { id } = idParam.parse(req.params);
    const d = esquemaReanudar.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const det = await trx.selectFrom('detencion').selectAll().where('id', '=', id).executeTakeFirst();
      if (!det) throw noEncontrado('Detención');
      await maquinaAccesible(trx, u, det.maquina_id);
      await bloquearMaquina(trx, det.maquina_id);
      const actual = await trx.selectFrom('detencion').select(['fin', 'categoria']).where('id', '=', id).executeTakeFirstOrThrow();
      if (actual.fin) throw new ErrorSigi(409, 'DETENCION_CERRADA', 'La detención ya fue cerrada');
      if (actual.categoria === 'TECNICA') {
        throw new ErrorSigi(409, 'REQUIERE_REPARACION',
          'Esta detención incluye una falla técnica: se cierra cuando mantenimiento termina la reparación y se confirma la puesta en marcha.');
      }
      const cerrada = await trx.updateTable('detencion').set({ fin: sql`greatest(now(), inicio + interval '1 second')` as never, cerrada_por: u.id, motivo_cierre: d.observaciones ?? null })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      const segundos = Math.round((new Date(cerrada.fin!).getTime() - new Date(cerrada.inicio).getTime()) / 1000);
      await registrarEvento(trx, {
        tipo: 'PRODUCCION_REANUDADA', usuarioId: u.id, entidad: 'detencion', entidadId: id, maquinaId: det.maquina_id,
        estadoAnterior: 'DETENIDA', estadoNuevo: 'OPERATIVA', observaciones: d.observaciones ?? null, datos: { segundos_detenido: segundos }, ip: req.ip,
      });
      return { ...cerrada, segundos_detenido: segundos };
    });
  });
};
