import type { FastifyPluginAsync } from 'fastify';
import { alertarNuevaSolicitud } from '../notificaciones/servicio';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaAsignarFormato, esquemaCambioGpm, esquemaFormatoFabricacion, esquemaCierreProduccion, esquemaFalla, esquemaInicioProduccion, esquemaReanudar } from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { bandejasVigentes, bloquearMaquina, codigo, columnasGpm, columnasTiempos, maquinaAccesible, turnoVigente } from './servicio';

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

    const [registros, detenciones, fallasAbiertas, solicitudes, ultimos, formatos] = await Promise.all([
      db.selectFrom('registro_produccion as r').innerJoin('usuario as o', 'o.id', 'r.operador_id')
        .select(['r.id', 'r.maquina_id', 'r.hora_inicio', 'r.contador_inicial', 'r.unidad', 'r.fecha_turno', 'o.nombres', 'o.apellidos', ...columnasTiempos(), ...columnasGpm()])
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
      db.selectFrom('maquina_formato as mf').innerJoin('formato_fabricacion as f', 'f.id', 'mf.formato_id')
        .innerJoin('usuario as a', 'a.id', 'mf.asignado_por')
        .distinctOn('mf.maquina_id')
        .select(['mf.maquina_id', 'f.id', 'f.codigo', 'f.nombre', 'f.piezas_por_golpe', 'mf.color', 'mf.desde', 'a.nombres', 'a.apellidos'])
        .where('mf.maquina_id', 'in', ids).orderBy('mf.maquina_id').orderBy('mf.desde', 'desc').execute(),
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
          formato_actual: formatos.find((x) => x.maquina_id === m.id) ?? null,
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
      if (m.produccion_por_gpm && !d.gpm) {
        throw new ErrorSigi(400, 'VALIDACION', 'Ingrese los golpes por minuto de la máquina', { campos: { gpm: 'Ingrese los golpes por minuto de la máquina' } });
      }
      const { turno_id, fecha_turno } = await turnoVigente(trx, m.planta_id);
      const fila = await trx.insertInto('registro_produccion').values({
        maquina_id: m.id, turno_id, fecha_turno, operador_id: u.id, hora_inicio: inicio,
        contador_inicial: d.contador_inicial ?? null, unidad: d.unidad, observaciones: d.observaciones ?? null,
      }).returningAll().executeTakeFirstOrThrow();
      const gpm = m.produccion_por_gpm && d.gpm ? d.gpm : null;
      const bandejas = await bandejasVigentes(trx, m);
      if (gpm) {
        await trx.insertInto('registro_gpm').values({
          registro_produccion_id: fila.id, maquina_id: m.id, gpm, piezas_por_golpe: bandejas.piezas, formato_id: bandejas.formato_id, color: bandejas.color,
          desde: inicio, informado_por: u.id, observaciones: null,
        }).execute();
      }
      await registrarEvento(trx, {
        tipo: 'PRODUCCION_INICIADA', usuarioId: u.id, entidad: 'registro_produccion', entidadId: fila.id, maquinaId: m.id,
        datos: { hora_declarada: inicio.toISOString(), contador_inicial: d.contador_inicial ?? null, ...(gpm ? { gpm, piezas_por_golpe: bandejas.piezas, formato_id: bandejas.formato_id } : {}) }, ip: req.ip,
      });
      return fila;
    });
    return reply.status(201).send(r);
  });

  /**
   * Informa los golpes por minuto (GPM) o un cambio de GPM durante el registro. Cada valor abre un tramo que dura
   * hasta el siguiente cambio o el cierre. La hora declarada no puede ser futura, anterior al inicio del registro
   * ni anterior al último cambio informado (los tramos quedan en orden y no se reescriben).
   */
  app.post('/produccion/registros/:id/gpm', { preHandler: exigirPermiso('produccion.registrar') }, async (req, reply) => {
    const u = req.usuario!;
    const { id } = idParam.parse(req.params);
    const d = esquemaCambioGpm.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const reg = await trx.selectFrom('registro_produccion').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!reg) throw noEncontrado('Registro de producción');
      const m = await maquinaAccesible(trx, u, reg.maquina_id);
      if (reg.hora_fin) throw new ErrorSigi(409, 'REGISTRO_CERRADO', 'El registro ya está cerrado');
      if (!m.produccion_por_gpm) throw new ErrorSigi(409, 'SIN_GPM', 'Esta máquina no registra producción por golpes por minuto');
      const ahora = (await sql<{ t: Date }>`SELECT now() AS t`.execute(trx)).rows[0]!.t;
      const desde = d.desde ? new Date(d.desde) : ahora;
      if (desde.getTime() > ahora.getTime() + 60_000) throw new ErrorSigi(400, 'VALIDACION', 'La hora del cambio no puede ser futura');
      if (desde.getTime() > ahora.getTime()) desde.setTime(ahora.getTime());
      if (desde.getTime() < new Date(reg.hora_inicio).getTime()) throw new ErrorSigi(400, 'VALIDACION', 'La hora del cambio no puede ser anterior al inicio del registro');
      const ultimo = await trx.selectFrom('registro_gpm').select(['desde', 'gpm']).where('registro_produccion_id', '=', id)
        .orderBy('desde', 'desc').limit(1).executeTakeFirst();
      if (ultimo && desde.getTime() <= new Date(ultimo.desde).getTime()) {
        throw new ErrorSigi(400, 'VALIDACION', 'La hora del cambio debe ser posterior al último cambio informado');
      }
      const { piezas, formato_id, color } = await bandejasVigentes(trx, m);
      const fila = await trx.insertInto('registro_gpm').values({
        registro_produccion_id: id, maquina_id: reg.maquina_id, gpm: d.gpm, piezas_por_golpe: piezas, formato_id, color, desde, informado_por: u.id, observaciones: d.observaciones ?? null,
      }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, {
        tipo: ultimo ? 'GPM_CAMBIADO' : 'GPM_INFORMADO', usuarioId: u.id, entidad: 'registro_produccion', entidadId: id, maquinaId: reg.maquina_id,
        estadoAnterior: ultimo ? String(Number(ultimo.gpm)) : null, estadoNuevo: String(d.gpm), observaciones: d.observaciones ?? null,
        datos: { gpm: d.gpm, piezas_por_golpe: piezas, formato_id, gpm_anterior: ultimo ? Number(ultimo.gpm) : null, desde: desde.toISOString() }, ip: req.ip,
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
      const m = await maquinaAccesible(trx, u, r.maquina_id);
      if (r.hora_fin) throw new ErrorSigi(409, 'REGISTRO_CERRADO', 'El registro ya está cerrado');
      const tramos = await trx.selectFrom('registro_gpm').select((eb) => eb.fn.countAll<string>().as('n')).where('registro_produccion_id', '=', id).executeTakeFirstOrThrow();
      const porGpm = Number(tramos.n) > 0;
      if (m.produccion_por_gpm && !porGpm) {
        throw new ErrorSigi(400, 'VALIDACION', 'Informe los golpes por minuto de la máquina antes de cerrar el registro');
      }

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
      } else if (porGpm) {
        volumen = -1; // se reemplaza por los golpes brutos calculados al cierre
      } else {
        throw new ErrorSigi(400, 'VALIDACION', inicial === null ? 'Ingrese el volumen producido' : 'Ingrese el contador final');
      }
      await trx.updateTable('registro_produccion').set({
        hora_fin: sql`greatest(now(), hora_inicio + interval '1 second')` as never, contador_final: final, volumen_producido: Math.max(volumen, 0), cerrado_por: u.id,
        observaciones: d.observaciones ? [r.observaciones, d.observaciones].filter(Boolean).join('\n') : r.observaciones,
      }).where('id', '=', id).execute();
      let brutaPiezas: number | null = null;
      if (porGpm) {
        // Producción bruta: GPM × minutos en marcha de cada tramo, hasta la hora de cierre del servidor.
        const b = (await sql<{ golpes: string; piezas: string; segundos_marcha: number }>`SELECT golpes, piezas, segundos_marcha FROM sigi_produccion_bruta(${id}::uuid)`.execute(trx)).rows[0]!;
        brutaPiezas = Number(b.piezas);
        if (volumen < 0) volumen = brutaPiezas;
        await trx.updateTable('registro_produccion').set({ golpes_brutos: b.golpes, produccion_bruta: b.piezas, segundos_marcha: b.segundos_marcha, volumen_producido: volumen })
          .where('id', '=', id).execute();
      }
      // Rechazo del turno (calidad del OEE): no puede superar lo producido.
      if (d.piezas_rechazadas != null) {
        const producido = brutaPiezas ?? Math.max(volumen, 0);
        if (d.piezas_rechazadas > producido + 0.001) {
          throw new ErrorSigi(400, 'VALIDACION', `El rechazo (${d.piezas_rechazadas}) no puede superar lo producido (${Math.round(producido)})`, { campos: { piezas_rechazadas: 'Mayor que lo producido' } });
        }
        await trx.updateTable('registro_produccion').set({ piezas_rechazadas: d.piezas_rechazadas, causa_rechazo: d.causa_rechazo ?? null }).where('id', '=', id).execute();
      }
      const cerrado = await trx.selectFrom('registro_produccion as r').selectAll('r').select(columnasTiempos()).where('r.id', '=', id).executeTakeFirstOrThrow();
      await registrarEvento(trx, {
        tipo: 'PRODUCCION_CERRADA', usuarioId: u.id, entidad: 'registro_produccion', entidadId: id, maquinaId: r.maquina_id,
        datos: { volumen, contador_final: final, segundos_totales: cerrado.segundos_totales, segundos_detenido: cerrado.segundos_detenido,
          ...(d.piezas_rechazadas != null ? { piezas_rechazadas: d.piezas_rechazadas, causa_rechazo: d.causa_rechazo ?? null } : {}),
          ...(porGpm ? { golpes_brutos: Number(cerrado.golpes_brutos), produccion_bruta: Number(cerrado.produccion_bruta), segundos_marcha: cerrado.segundos_marcha } : {}) }, ip: req.ip,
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

  /**
   * Producción bruta por golpes por minuto: registros de las máquinas con GPM en un rango de fechas de turno,
   * con sus tramos (GPM, tiempo, detenido, golpes). Los registros abiertos se calculan hasta ahora.
   */
  app.get('/produccion/bruta', { preHandler: exigirPermiso('produccion.registrar', 'produccion.ver') }, async (req) => {
    const u = req.usuario!;
    const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato AAAA-MM-DD');
    const f = z.object({ desde: fecha.optional(), hasta: fecha.optional(), maquina_id: z.string().uuid().optional() }).parse(req.query);
    const hoy = (await sql<{ f: string }>`SELECT to_char((now() AT TIME ZONE coalesce((SELECT zona_horaria FROM planta WHERE activo ORDER BY nombre LIMIT 1), 'America/Santiago'))::date, 'YYYY-MM-DD') AS f`.execute(db)).rows[0]!.f;
    const desde = f.desde ?? hoy, hasta = f.hasta ?? desde;
    if (hasta < desde) throw new ErrorSigi(400, 'VALIDACION', 'La fecha final no puede ser anterior a la inicial');
    const visibles = consultaMaquinas(db, u, true).clearSelect().select('m.id');
    let q = db.selectFrom('registro_produccion as r')
      .innerJoin('maquina as m', 'm.id', 'r.maquina_id')
      .innerJoin('usuario as o', 'o.id', 'r.operador_id')
      .leftJoin('turno as t', 't.id', 'r.turno_id')
      .select(['r.id', 'r.maquina_id', 'm.nombre as maquina', 'm.codigo as maquina_codigo', 'r.fecha_turno', 'r.turno_id', 't.nombre as turno', 't.codigo as turno_codigo',
        'r.hora_inicio', 'r.hora_fin', 'r.unidad', 'o.nombres', 'o.apellidos', ...columnasTiempos(),
        sql<string>`(SELECT golpes FROM sigi_produccion_bruta(r.id))`.as('golpes'),
        sql<string>`(SELECT piezas FROM sigi_produccion_bruta(r.id))`.as('piezas'),
        sql<number>`(SELECT segundos_marcha FROM sigi_produccion_bruta(r.id))`.as('segundos_marcha'),
        sql<{ desde: string; hasta: string; gpm: string; piezas_por_golpe: string; color: string | null; formato: string | null; segundos: number; segundos_detenido: number; golpes: string; piezas: string }[]>`(
          SELECT coalesce(json_agg(json_build_object('desde', x.desde, 'hasta', x.hasta, 'gpm', x.gpm, 'piezas_por_golpe', x.piezas_por_golpe, 'color', x.color,
                 'formato', (SELECT nombre FROM formato_fabricacion WHERE id = x.formato_id), 'segundos', x.segundos,
                 'segundos_detenido', x.segundos_detenido, 'golpes', x.golpes, 'piezas', x.piezas) ORDER BY x.desde), '[]'::json)
            FROM sigi_tramos_gpm(r.id) x)`.as('tramos')])
      .where('r.maquina_id', 'in', visibles)
      .where('r.fecha_turno', '>=', desde).where('r.fecha_turno', '<=', hasta)
      .where((eb) => eb.or([eb('m.produccion_por_gpm', '=', true), eb.exists(eb.selectFrom('registro_gpm as g').select('g.id').whereRef('g.registro_produccion_id', '=', 'r.id'))]));
    if (f.maquina_id) q = q.where('r.maquina_id', '=', f.maquina_id);
    const registros = await q.orderBy('r.fecha_turno').orderBy('r.hora_inicio').orderBy('m.nombre').execute();
    return { desde, hasta, hora_servidor: new Date().toISOString(), registros };
  });

  // ---------------------------------------------------------------- Formatos de fabricación (jefe de turno)
  app.get('/produccion/formatos', { preHandler: exigirPermiso('produccion.registrar', 'produccion.ver', 'produccion.formato.asignar') }, async () =>
    db.selectFrom('formato_fabricacion as f').selectAll('f')
      .select(sql<string[]>`coalesce((SELECT array_agg(fm.maquina_id) FROM formato_maquina fm WHERE fm.formato_id = f.id), '{}')`.as('maquinas'))
      .orderBy('f.activo', 'desc').orderBy('f.nombre').execute());

  /** Guarda un formato y sus máquinas (crear o modificar). Los tramos ya registrados conservan sus bandejas por golpe. */
  const guardarFormato = async (u: UsuarioSesion, body: unknown, ip: string, id?: string) => {
    const d = esquemaFormatoFabricacion.parse(body);
    const colores = [...new Set(d.colores.map((c) => c.charAt(0).toUpperCase() + c.slice(1)))];
    return enTransaccion(db, u.id, async (trx) => {
      if (d.maquinas.length) {
        const ok = await trx.selectFrom('maquina').select('id').where('id', 'in', d.maquinas).where('produccion_por_gpm', '=', true).execute();
        if (ok.length !== new Set(d.maquinas).size) throw new ErrorSigi(400, 'VALIDACION', 'Solo se pueden elegir máquinas que registran producción por GPM', { campos: { maquinas: 'Máquina no válida' } });
      }
      const cod = d.codigo ?? (d.nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'FORMATO');
      const valores = { nombre: d.nombre, piezas_por_golpe: d.piezas_por_golpe ?? null, colores, descripcion: d.descripcion ?? null, activo: d.activo,
        ...(d.gpm_nominal !== undefined ? { gpm_nominal: d.gpm_nominal } : {}) };
      let fila;
      let antes = null;
      if (id) {
        antes = await trx.selectFrom('formato_fabricacion').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
        if (!antes) throw noEncontrado('Formato');
        fila = await trx.updateTable('formato_fabricacion').set({ ...valores, ...(d.codigo ? { codigo: d.codigo } : {}) }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
        await trx.deleteFrom('formato_maquina').where('formato_id', '=', id).execute();
      } else {
        // Código único: si ya existe, se agrega un sufijo numérico.
        let final = cod; let i = 1;
        while (await trx.selectFrom('formato_fabricacion').select('id').where('codigo', '=', final).executeTakeFirst()) final = `${cod.slice(0, 26)}-${++i}`;
        fila = await trx.insertInto('formato_fabricacion').values({ codigo: final, ...valores }).returningAll().executeTakeFirstOrThrow();
      }
      if (d.maquinas.length) await trx.insertInto('formato_maquina').values([...new Set(d.maquinas)].map((maquina_id) => ({ formato_id: fila.id, maquina_id }))).execute();
      await registrarEvento(trx, {
        tipo: id ? 'FORMATO_MODIFICADO' : 'FORMATO_CREADO', usuarioId: u.id, entidad: 'formato_fabricacion', entidadId: fila.id,
        datos: { codigo: fila.codigo, nombre: fila.nombre, piezas_por_golpe: d.piezas_por_golpe ?? null, gpm_nominal: fila.gpm_nominal, colores, maquinas: d.maquinas, activo: d.activo,
          ...(antes ? { antes: { nombre: antes.nombre, piezas_por_golpe: antes.piezas_por_golpe, gpm_nominal: antes.gpm_nominal, colores: antes.colores, activo: antes.activo } } : {}) }, ip,
      });
      return { ...fila, maquinas: d.maquinas };
    });
  };
  app.post('/produccion/formatos', { preHandler: exigirPermiso('produccion.formato.asignar') }, async (req, reply) =>
    reply.status(201).send(await guardarFormato(req.usuario!, req.body, req.ip)));
  app.put('/produccion/formatos/:id', { preHandler: exigirPermiso('produccion.formato.asignar') }, async (req) =>
    guardarFormato(req.usuario!, req.body, req.ip, idParam.parse(req.params).id));

  /**
   * El jefe de turno asigna el formato de fabricación de una máquina. Si la máquina tiene un registro abierto con GPM,
   * se abre un tramo nuevo desde ahora con el mismo GPM y las bandejas por golpe del nuevo formato.
   */
  app.post('/produccion/maquinas/:id/formato', { preHandler: exigirPermiso('produccion.formato.asignar') }, async (req, reply) => {
    const u = req.usuario!;
    const { id } = idParam.parse(req.params);
    const d = esquemaAsignarFormato.parse(req.body);
    const m = await maquinaAccesible(db, u, id);
    const r = await enTransaccion(db, u.id, async (trx) => {
      await bloquearMaquina(trx, m.id);
      if (!m.produccion_por_gpm) throw new ErrorSigi(409, 'SIN_GPM', 'Esta máquina no registra producción por golpes por minuto');
      const f = await trx.selectFrom('formato_fabricacion').selectAll().where('id', '=', d.formato_id).where('activo', '=', true).executeTakeFirst();
      if (!f) throw new ErrorSigi(400, 'VALIDACION', 'Formato no válido o inactivo', { campos: { formato_id: 'Seleccione un formato activo' } });
      const habilitado = await trx.selectFrom('formato_maquina').select('formato_id').where('formato_id', '=', f.id).where('maquina_id', '=', m.id).executeTakeFirst();
      if (!habilitado) throw new ErrorSigi(400, 'VALIDACION', `El formato ${f.nombre} no está habilitado para ${m.nombre}`, { campos: { formato_id: 'Formato no habilitado para esta máquina' } });
      if (f.colores.length && !d.color) throw new ErrorSigi(400, 'VALIDACION', 'Seleccione el color', { campos: { color: 'Seleccione el color' } });
      const color = d.color ? (f.colores.find((c) => c.toLowerCase() === d.color!.toLowerCase()) ?? null) : null;
      if (d.color && !color) throw new ErrorSigi(400, 'VALIDACION', 'Color no válido para este formato', { campos: { color: 'Color no válido' } });
      const piezas = f.piezas_por_golpe ?? m.piezas_por_golpe;
      const anterior = await trx.selectFrom('maquina_formato as mf').innerJoin('formato_fabricacion as x', 'x.id', 'mf.formato_id')
        .select(['x.id', 'x.nombre']).where('mf.maquina_id', '=', m.id).orderBy('mf.desde', 'desc').limit(1).executeTakeFirst();
      const asig = await trx.insertInto('maquina_formato').values({ maquina_id: m.id, formato_id: f.id, color, asignado_por: u.id, observaciones: d.observaciones ?? null })
        .returningAll().executeTakeFirstOrThrow();
      let tramo = null;
      const reg = await trx.selectFrom('registro_produccion').select('id').where('maquina_id', '=', m.id).where('hora_fin', 'is', null).executeTakeFirst();
      if (reg) {
        const ultimo = await trx.selectFrom('registro_gpm').select(['gpm', 'desde']).where('registro_produccion_id', '=', reg.id).orderBy('desde', 'desc').limit(1).executeTakeFirst();
        if (ultimo) {
          const desde = new Date(Math.max(new Date(asig.desde).getTime(), new Date(ultimo.desde).getTime() + 1000));
          tramo = await trx.insertInto('registro_gpm').values({
            registro_produccion_id: reg.id, maquina_id: m.id, gpm: ultimo.gpm, piezas_por_golpe: piezas, formato_id: f.id, color,
            desde, informado_por: u.id, observaciones: `Cambio de formato: ${f.nombre}${color ? ` ${color}` : ''}`,
          }).returningAll().executeTakeFirstOrThrow();
        }
      }
      await registrarEvento(trx, {
        tipo: 'FORMATO_ASIGNADO', usuarioId: u.id, entidad: 'maquina', entidadId: m.id, maquinaId: m.id,
        estadoAnterior: anterior?.nombre ?? null, estadoNuevo: `${f.nombre}${color ? ` ${color}` : ''}`, observaciones: d.observaciones ?? null,
        datos: { formato_id: f.id, color, piezas_por_golpe: Number(piezas), formato_anterior: anterior?.id ?? null, registro_produccion_id: reg?.id ?? null }, ip: req.ip,
      });
      return { asignacion: asig, formato: f, tramo };
    });
    return reply.status(201).send(r);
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
