import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sql } from 'kysely';
import { z } from 'zod';
import { requisitosDelTipo } from '../prevencion/permisos-trabajo';
import multipart from '@fastify/multipart';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { esquemaCandadoPortal, esquemaEnvioPortal, esquemaFinalizarPortal, esquemaIngresoPortal, esquemaRegistroEmpresaPortal, esquemaRetiroCandadoPortal } from '@sigi/shared';
import { hashToken, nuevoToken } from '../../core/acceso';
import { enTransaccion, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { verificarPassword, verificarSenuelo } from '../../core/password';
import { aprobadoresPermisoTrabajo, crearNotificacion, prevencionistasDestino, publicarAviso, supervisoresDestino } from '../notificaciones/servicio';
import { detectarDocumento, detectarImagen } from '../archivos/rutas';
import { avisarCajaLista, tecnicosTurnoBloqueo } from '../mantenimiento/candados';
import { avisarBloqueoPedido } from '../mantenimiento/bloqueo-pedido';
import { consultaTrabajos, permisosDelTrabajo, lotoDelTrabajo } from './trabajos';
import { conPermisoSobreMaquina, seguridadDelTrabajo } from './servicio';

export const COOKIE_PORTAL = 'sigi_portal';
const MAX_INTENTOS = 5;
const BLOQUEO_MIN = 15;
const ingresoInvalido = () => new ErrorSigi(401, 'CREDENCIALES', 'RUT o código incorrectos, o el código venció. Pida un código nuevo a su supervisor de planta.');

interface SesionPortal { sesionId: string; trabajoId: string; trabajadorId: string }

/**
 * Portal externo de contratistas (documento maestro 3 y 11). No usa la sesión interna: su cookie solo sirve bajo
 * /api/portal, está ligada a UN trabajo y a su responsable, y vence con el código. Todo queda en el historial.
 * Decisión de Luis Sibada (2026-12-11): ingreso ágil (el código trae precargado el trabajo) con los pasos de seguridad
 * obligatorios (matriz, procedimiento, personal con inducción vigente, permiso de prevención).
 */
export const rutasPortal: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const raiz = resolve(config.dirArchivos);
  await app.register(multipart, { limits: { fileSize: config.maxArchivoMb * 1024 * 1024, files: 1, fields: 1 } });

  async function sesion(req: FastifyRequest): Promise<SesionPortal> {
    const token = req.cookies[COOKIE_PORTAL];
    if (!token) throw new ErrorSigi(401, 'NO_AUTENTICADO', 'Ingrese con su RUT y el código del trabajo');
    const s = await db.selectFrom('sesion_contratista as s').innerJoin('trabajo_contratista as t', 't.id', 's.trabajo_id')
      .innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id').innerJoin('trabajador_contratista as w', 'w.id', 's.trabajador_id')
      .select(['s.id', 's.trabajo_id', 's.trabajador_id', 's.expira_en', 't.estado', 'e.estado as empresa_estado', 'w.activo'])
      .where('s.token_hash', '=', hashToken(token)).where('s.revocada_en', 'is', null).executeTakeFirst();
    if (!s || new Date(s.expira_en).getTime() <= Date.now() || s.empresa_estado !== 'ACTIVA' || !s.activo || s.estado === 'ANULADO') {
      if (s) await db.updateTable('sesion_contratista').set({ revocada_en: sql`clock_timestamp()` as never }).where('id', '=', s.id).execute();
      throw new ErrorSigi(401, 'NO_AUTENTICADO', 'La sesión del portal terminó. Ingrese de nuevo con su RUT y el código del trabajo.');
    }
    return { sesionId: s.id, trabajoId: s.trabajo_id, trabajadorId: s.trabajador_id };
  }

  app.post('/portal/ingreso', { config: { rateLimit: { max: config.loginLimitePorMinuto, timeWindow: '1 minute' } } }, async (req, reply) => {
    const d = esquemaIngresoPortal.parse(req.body);
    const candidatos = await db.selectFrom('trabajo_contratista as t').innerJoin('trabajador_contratista as w', 'w.id', 't.responsable_id')
      .innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id')
      .select(['t.id', 't.token_hash', 't.acceso_vence_en', 't.acceso_bloqueado_hasta', 't.acceso_intentos', 't.responsable_id', 't.codigo', 'e.estado as empresa_estado', 'w.activo'])
      .where('w.rut', '=', d.rut).where('t.estado', 'not in', ['CERRADO', 'ANULADO']).execute();
    const vigentes = candidatos.filter((c) => new Date(c.acceso_vence_en).getTime() > Date.now());
    let hallado: (typeof candidatos)[number] | undefined;
    for (const c of vigentes) if (await verificarPassword(c.token_hash, d.codigo)) { hallado = c; break; }
    if (!vigentes.length) await verificarSenuelo(d.codigo);
    if (!hallado) {
      // Intentos fallidos contra los trabajos de ese RUT: 5 seguidos bloquean el código 15 minutos.
      await enTransaccion(db, null, async (trx) => {
        for (const c of vigentes) {
          const n = c.acceso_intentos + 1;
          await trx.updateTable('trabajo_contratista').set(n >= MAX_INTENTOS
            ? { acceso_intentos: 0, acceso_bloqueado_hasta: sql`clock_timestamp() + make_interval(mins => ${BLOQUEO_MIN})` as never }
            : { acceso_intentos: n }).where('id', '=', c.id).execute();
        }
        await registrarEvento(trx, { tipo: 'PORTAL_INGRESO_FALLIDO', usuarioId: null, entidad: 'trabajo_contratista', datos: { rut: d.rut }, ip: req.ip });
      });
      throw ingresoInvalido();
    }
    if (hallado.acceso_bloqueado_hasta && new Date(hallado.acceso_bloqueado_hasta).getTime() > Date.now()) {
      throw new ErrorSigi(423, 'BLOQUEADO', 'Demasiados intentos fallidos. Espere 15 minutos o pida un código nuevo a su supervisor.');
    }
    if (hallado.empresa_estado !== 'ACTIVA' || !hallado.activo) throw new ErrorSigi(403, 'EMPRESA_NO_ACTIVA', 'La empresa o el responsable no están habilitados para ingresar. Consulte con prevención.');
    const token = nuevoToken();
    const expira = new Date(Math.min(new Date(hallado.acceso_vence_en).getTime(), Date.now() + config.sesionHoras * 3600_000));
    await enTransaccion(db, null, async (trx) => {
      await trx.updateTable('trabajo_contratista').set({ acceso_intentos: 0, acceso_bloqueado_hasta: null }).where('id', '=', hallado!.id).execute();
      const s = await trx.insertInto('sesion_contratista').values({ trabajo_id: hallado!.id, trabajador_id: hallado!.responsable_id, token_hash: hashToken(token), expira_en: expira,
        ip: req.ip, user_agent: (req.headers['user-agent'] ?? '').slice(0, 300) }).returning('id').executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'PORTAL_INGRESO', usuarioId: null, entidad: 'trabajo_contratista', entidadId: hallado!.id, datos: { rut: d.rut, sesion: s.id }, ip: req.ip });
    });
    reply.setCookie(COOKIE_PORTAL, token, { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure || req.protocol === 'https', path: '/api/portal', expires: expira });
    return { ok: true, trabajo: hallado.codigo };
  });

  app.post('/portal/salir', async (req, reply) => {
    const token = req.cookies[COOKIE_PORTAL];
    if (token) await db.updateTable('sesion_contratista').set({ revocada_en: sql`clock_timestamp()` as never }).where('token_hash', '=', hashToken(token)).where('revocada_en', 'is', null).execute();
    reply.clearCookie(COOKIE_PORTAL, { path: '/api/portal' });
    return { ok: true };
  });

  /** Todo lo que el contratista necesita del trabajo: datos precargados, seguridad, su personal y el estado de la autorización. */
  app.get('/portal/trabajo', async (req) => {
    const s = await sesion(req);
    const t = await consultaTrabajos(db).where('t.id', '=', s.trabajoId).executeTakeFirstOrThrow();
    const [personal, asignados, area] = await Promise.all([
      db.selectFrom('trabajador_contratista').select(['id', 'rut', 'nombres', 'apellidos', 'cargo', 'induccion_vigente_hasta',
        sql<boolean>`(induccion_vigente_hasta IS NOT NULL AND induccion_vigente_hasta >= (${t.inicio_previsto}::timestamptz AT TIME ZONE 'America/Santiago')::date)`.as('induccion_ok')])
        .where('empresa_id', '=', t.empresa_id).where('activo', '=', true).orderBy('apellidos').execute(),
      db.selectFrom('trabajo_contratista_trabajador').select('trabajador_id').where('trabajo_id', '=', s.trabajoId).execute(),
      db.selectFrom('maquina as m').innerJoin('area as a', 'a.id', 'm.area_id').innerJoin('nave as n', 'n.id', 'a.nave_id')
        .select(['a.nombre as area', 'n.nombre as nave']).where('m.id', '=', t.maquina_id).executeTakeFirst(),
    ]);
    const permisos = await permisosDelTrabajo(db, t.id);
    const { token_hash: _omit, ...resto } = t as typeof t & { token_hash?: string };
    void _omit;
    return {
      ...resto, area: area?.area ?? null, nave: area?.nave ?? null,
      personal, asignados: asignados.map((a) => a.trabajador_id),
      seguridad: await seguridadDelTrabajo(db, t),
      permisos,
      puede_enviar: t.estado === 'PROGRAMADO' || (t.estado === 'ENVIADO' && permisos.some((x) => x.permiso_estado === 'CORRECCION')),
      loto: await lotoDelTrabajo(db, t.orden_id),
      evidencias: await db.selectFrom('trabajo_contratista_archivo as x').innerJoin('archivo as a', 'a.id', 'x.archivo_id')
        .select(['x.archivo_id', 'x.descripcion', 'x.agregado_en', 'a.nombre_original', 'a.tipo_mime']).where('x.trabajo_id', '=', t.id).orderBy('x.agregado_en').execute(),
    };
  });

  /** Archivos del procedimiento vigente del trabajo (solo esos). */
  app.get('/portal/archivos/:id', async (req, reply) => {
    const s = await sesion(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const t = await consultaTrabajos(db).where('t.id', '=', s.trabajoId).executeTakeFirstOrThrow();
    const seg = await seguridadDelTrabajo(db, t);
    const evidencia = await db.selectFrom('trabajo_contratista_archivo').select('archivo_id').where('trabajo_id', '=', s.trabajoId).where('archivo_id', '=', id).executeTakeFirst();
    if (!seg.procedimientos.some((p) => p.archivo_id === id) && !evidencia) throw noEncontrado('Archivo');
    const a = await db.selectFrom('archivo').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    const contenido = await readFile(join(raiz, a.ruta));
    if (createHash('sha256').update(contenido).digest('hex') !== a.sha256) throw new ErrorSigi(500, 'INTEGRIDAD', 'El archivo no supera la verificación de integridad');
    return reply.header('Content-Type', a.tipo_mime).header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.nombre_original)}`)
      .header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'private, max-age=600').send(contenido);
  });

  /**
   * Envío de la solicitud de trabajo (11.1): personal (de la empresa, activo y con inducción vigente), declaración de que
   * conocen la matriz y el procedimiento, requisitos del tipo y observaciones. Genera (o reenvía corregido) el permiso de
   * trabajo para que prevención lo revise (11.3); lo solicita a nombre de la planta el supervisor que programó el trabajo.
   */
  app.post('/portal/trabajo/enviar', async (req) => {
    const s = await sesion(req);
    const d = esquemaEnvioPortal.parse(req.body);
    return enTransaccion(db, null, async (trx) => {
      const t = await consultaTrabajos(trx).where('t.id', '=', s.trabajoId).executeTakeFirstOrThrow();
      await trx.selectFrom('trabajo_contratista').select('id').where('id', '=', t.id).forUpdate().execute();
      const permisos = await permisosDelTrabajo(trx, t.id);
      const correccion = t.estado === 'ENVIADO' && permisos.some((x) => x.permiso_estado === 'CORRECCION');
      if (t.estado !== 'PROGRAMADO' && !correccion) throw new ErrorSigi(409, 'ESTADO', 'La solicitud ya fue enviada y está en revisión de prevención');
      if (!['PROGRAMADA'].includes(t.orden_estado) && !correccion) throw new ErrorSigi(409, 'ESTADO', 'El trabajo ya no admite cambios');
      // Personal: se reemplaza mientras no haya sido autorizado (el disparador valida empresa, estado e inducción).
      const ids = [...new Set(d.trabajadores_ids)];
      const actuales = await trx.selectFrom('trabajo_contratista_trabajador').select('trabajador_id').where('trabajo_id', '=', t.id).execute();
      const sobran = actuales.filter((a) => !ids.includes(a.trabajador_id));
      if (sobran.length) throw new ErrorSigi(409, 'PERSONAL', 'El personal ya enviado no se quita desde el portal: pida a la planta que anule y reprograme el trabajo');
      for (const w of ids.filter((x) => !actuales.some((a) => a.trabajador_id === x))) {
        try {
          await trx.insertInto('trabajo_contratista_trabajador').values({ trabajo_id: t.id, trabajador_id: w }).execute();
        } catch {
          throw new ErrorSigi(400, 'VALIDACION', 'Hay personas que no son de la empresa, no están activas o no tienen la inducción de seguridad vigente', { campos: { trabajadores_ids: 'Personal no habilitado' } });
        }
      }
      const nombres = (await trx.selectFrom('trabajador_contratista').select(['nombres', 'apellidos', 'rut']).where('id', 'in', ids).execute())
        .map((w) => `${w.nombres} ${w.apellidos} (${w.rut})`).join(', ');
      const descripcion = `Contratista ${t.empresa}: ${t.titulo}. Personal: ${nombres}.${d.observaciones ? ` Observaciones: ${d.observaciones}` : ''}`.slice(0, 2000);
      const supervisor = (await trx.selectFrom('trabajo_contratista').select('creado_por').where('id', '=', t.id).executeTakeFirstOrThrow()).creado_por;
      // Un permiso de trabajo por cada tipo que exige el trabajo (v0.9.0). En una corrección se reenvían los devueltos.
      const enviados: { id: string; codigo: string; tipo: string }[] = [];
      for (const x of permisos) {
        const requisitos = JSON.stringify(requisitosDelTipo(x, d.requisitos));
        if (x.permiso_trabajo_id) {
          if (x.permiso_estado !== 'CORRECCION') continue;
          await trx.updateTable('permiso_trabajo').set({ descripcion, requisitos, estado: 'SOLICITADO' }).where('id', '=', x.permiso_trabajo_id).execute();
          enviados.push({ id: x.permiso_trabajo_id, codigo: x.permiso_codigo!, tipo: x.tipo });
          continue;
        }
        const p = await trx.insertInto('permiso_trabajo').values({ codigo: (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('PTR') AS c`.execute(trx)).rows[0]!.c,
          tipo_id: x.tipo_permiso_id, maquina_id: t.maquina_id, orden_id: t.orden_id, descripcion, ubicacion: t.ubicacion, inicio_previsto: t.inicio_previsto, fin_previsto: t.fin_previsto,
          requisitos, solicitado_por: supervisor }).returning(['id', 'codigo']).executeTakeFirstOrThrow();
        await trx.updateTable('trabajo_contratista_tipo_permiso').set({ permiso_trabajo_id: p.id }).where('trabajo_id', '=', t.id).where('tipo_permiso_id', '=', x.tipo_permiso_id).execute();
        enviados.push({ id: p.id, codigo: p.codigo, tipo: x.tipo });
        if (x.exige_loto && !t.requiere_loto) await trx.updateTable('orden_trabajo').set({ requiere_loto: true }).where('id', '=', t.orden_id).execute();
      }
      const principal = (await trx.selectFrom('trabajo_contratista_tipo_permiso').select('permiso_trabajo_id').where('trabajo_id', '=', t.id)
        .where('tipo_permiso_id', '=', t.tipo_permiso_id).executeTakeFirst())?.permiso_trabajo_id ?? enviados[0]?.id ?? t.permiso_trabajo_id;
      const permisoId = principal;
      const permisoCodigo = enviados.map((x) => x.codigo).join(', ');
      await trx.updateTable('trabajo_contratista').set({ estado: 'ENVIADO', enviado_en: sql`clock_timestamp()` as never, instruccion_declarada: true,
        observaciones_contratista: d.observaciones ?? null, permiso_trabajo_id: permisoId }).where('id', '=', t.id).execute();
      const responsable = await trx.selectFrom('trabajador_contratista').select(['nombres', 'apellidos', 'rut']).where('id', '=', s.trabajadorId).executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: correccion ? 'TRABAJO_CONTRATISTA_CORREGIDO' : 'TRABAJO_CONTRATISTA_ENVIADO', usuarioId: null, entidad: 'trabajo_contratista', entidadId: t.id,
        maquinaId: t.maquina_id, observaciones: `${responsable.nombres} ${responsable.apellidos} (${responsable.rut}) · ${ids.length} persona(s)`, datos: { permiso: permisoCodigo, personal: ids }, ip: req.ip });
      for (const x of enviados) {
        await registrarEvento(trx, { tipo: correccion ? 'PERMISO_TRABAJO_CORREGIDO' : 'PERMISO_TRABAJO_SOLICITADO', usuarioId: null, entidad: 'permiso_trabajo', entidadId: x.id,
          maquinaId: t.maquina_id, observaciones: `Desde el portal de contratistas · ${t.empresa} · ${x.tipo}`, ip: req.ip });
      }
      const prev = await aprobadoresPermisoTrabajo(trx, t.maquina_id);
      const sup = supervisor;
      // Con LOTO, prevención autoriza después de ver los bloqueos instalados (Luis Sibada, 2026-12-19): ahora solo se le informa;
      // el aviso para revisar y autorizar le llega cuando los técnicos de turno terminan los bloqueos.
      const conLoto = t.requiere_loto || permisos.some((x) => x.exige_loto);
      await crearNotificacion(trx, { tipo: 'CONTRATISTA', trabajoContratistaId: t.id, permisoTrabajoId: permisoId, ordenId: t.orden_id, maquinaId: t.maquina_id, prioridad: conLoto ? 'MEDIA' : 'ALTA',
        titulo: `${correccion ? 'Contratista corrigió su solicitud' : 'Contratista solicita autorización'} · ${t.empresa} · ${permisoCodigo}`,
        cuerpo: `${t.titulo} en ${t.maquina}: ${ids.length} persona(s). Revise el personal, la documentación y las condiciones${conLoto ? '. Autorice cuando los técnicos de turno terminen los bloqueos LOTO (se le avisará)' : ' para autorizar'}: ${enviados.map((x) => `${x.tipo} (${x.codigo})`).join(', ')}.`,
        destinatarios: [...prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })), { usuarioId: sup, motivo: 'RESPONSABLE' as const }] });
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true, permiso: permisoCodigo };
    });
  });


  /** Datos del trabajo bloqueado para una acción del portal. */
  async function trabajoParaAccion(trx: Trx, s: SesionPortal) {
    await trx.selectFrom('trabajo_contratista').select('id').where('id', '=', s.trabajoId).forUpdate().execute();
    return consultaTrabajos(trx).where('t.id', '=', s.trabajoId).executeTakeFirstOrThrow();
  }
  /** El RUT debe ser de alguien del personal enviado para este trabajo. */
  async function personaDelTrabajo(trx: Trx, trabajoId: string, rut: string) {
    const w = await trx.selectFrom('trabajo_contratista_trabajador as x').innerJoin('trabajador_contratista as w', 'w.id', 'x.trabajador_id')
      .select(['w.id', 'w.nombres', 'w.apellidos', 'w.rut']).where('x.trabajo_id', '=', trabajoId).where('w.rut', '=', rut).executeTakeFirst();
    if (!w) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Ese RUT no figura en el personal de este trabajo', { campos: { rut: 'No es del personal del trabajo' } });
    return w;
  }
  const permisoActivo = (trx: Trx, ordenId: string) => trx.selectFrom('permiso_loto').selectAll()
    .where('id', '=', sql<string>`sigi_permiso_activo_orden(${ordenId}::uuid)`).forUpdate().executeTakeFirst();

  /** 11.2 · La contratista pide el bloqueo: avisa a los técnicos de turno (que lo ejecutan) y al supervisor. */
  app.post('/portal/trabajo/solicitar-bloqueo', async (req) => {
    const s = await sesion(req);
    return enTransaccion(db, null, async (trx) => {
      const t = await trabajoParaAccion(trx, s);
      if (!t.requiere_loto) throw new ErrorSigi(409, 'SIN_LOTO', 'Este trabajo no requiere bloqueo LOTO');
      if (t.estado !== 'ENVIADO') throw new ErrorSigi(409, 'ESTADO', 'Primero envíe la solicitud de trabajo a prevención');
      if (await permisoActivo(trx, t.orden_id)) throw new ErrorSigi(409, 'LOTO_EXISTENTE', 'Los técnicos de turno ya comenzaron el bloqueo');
      await trx.updateTable('trabajo_contratista').set({ bloqueo_solicitado_en: sql`clock_timestamp()` as never }).where('id', '=', t.id).execute();
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_BLOQUEO_SOLICITADO', usuarioId: null, entidad: 'trabajo_contratista', entidadId: t.id, maquinaId: t.maquina_id, ip: req.ip });
      // Cada técnico de turno recibe quién pide, para qué trabajo y qué equipos de su especialidad bloquear (v0.16.0).
      const sup = [t.creado_por, ...(await supervisoresDestino(trx, t.maquina_id, []))];
      const turno = await avisarBloqueoPedido(trx, t.orden_id, { quien: `${t.responsable} (${t.empresa})`, trabajoContratistaId: t.id,
        extra: sup.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })) });
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true, tecnicos_avisados: turno.length };
    });
  });

  /** Candado personal del trabajador contratista: lo registra él mismo con su RUT, después de que los técnicos terminan los bloqueos. */
  app.post('/portal/candados', async (req) => {
    const s = await sesion(req); const d = esquemaCandadoPortal.parse(req.body);
    return enTransaccion(db, null, async (trx) => {
      const t = await trabajoParaAccion(trx, s);
      const w = await personaDelTrabajo(trx, t.id, d.rut);
      const p = await permisoActivo(trx, t.orden_id);
      if (!p) throw new ErrorSigi(409, 'SIN_LOTO', 'Aún no hay bloqueo LOTO: espere a los técnicos de turno');
      if (!p.terminado_en) throw new ErrorSigi(409, 'BLOQUEOS_EN_CURSO', 'Los técnicos de turno aún están bloqueando: ponga su candado cuando terminen y dejen las llaves en la caja');
      const ya = await trx.selectFrom('loto_candado_personal').select('id').where('permiso_loto_id', '=', p.id).where('trabajador_contratista_id', '=', w.id).where('retirado_en', 'is', null).executeTakeFirst();
      if (ya) throw new ErrorSigi(409, 'YA_PUESTO', 'Ya tiene su candado registrado en esta caja');
      const c = await trx.insertInto('loto_candado_personal').values({ permiso_loto_id: p.id, usuario_id: null, trabajador_contratista_id: w.id, candado: d.candado, tipo: 'PERSONAL' })
        .returning('id').executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_CANDADO_PERSONAL_COLOCADO', usuarioId: null, entidad: 'loto_candado_personal', entidadId: c.id, maquinaId: t.maquina_id,
        observaciones: `Candado ${d.candado} de ${w.nombres} ${w.apellidos} (${w.rut}, ${t.empresa}) en ${p.codigo}`, datos: { permiso: p.id, orden: t.orden_id, trabajo: t.id }, ip: req.ip });
      await avisarCajaLista(trx, p.id, null);
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true };
    });
  });

  /** Retiro del propio candado, declarado por su dueño con su RUT. Nunca lo retira el sistema ni otra persona (salvo retiro excepcional). */
  app.post('/portal/candados/retirar', async (req) => {
    const s = await sesion(req); const d = esquemaRetiroCandadoPortal.parse(req.body);
    return enTransaccion(db, null, async (trx) => {
      const t = await trabajoParaAccion(trx, s);
      const w = await personaDelTrabajo(trx, t.id, d.rut);
      const c = await trx.selectFrom('loto_candado_personal as c').innerJoin('permiso_loto as p', 'p.id', 'c.permiso_loto_id')
        .select(['c.id', 'c.candado', 'p.id as permiso_id', 'p.codigo']).where('c.trabajador_contratista_id', '=', w.id).where('c.retirado_en', 'is', null)
        .where('p.id', '=', sql<string>`sigi_permiso_activo_orden(${t.orden_id}::uuid)`).forUpdate().executeTakeFirst();
      if (!c) throw new ErrorSigi(409, 'SIN_CANDADO', 'No tiene un candado personal puesto en este trabajo');
      await trx.updateTable('loto_candado_personal').set({ retirado_en: sql`clock_timestamp()` as never, retiro_modo: 'PROPIO' }).where('id', '=', c.id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_CANDADO_PERSONAL_RETIRADO', usuarioId: null, entidad: 'loto_candado_personal', entidadId: c.id, maquinaId: t.maquina_id,
        observaciones: `Candado ${c.candado} retirado por su dueño ${w.nombres} ${w.apellidos} (${w.rut}, ${t.empresa}) · ${c.codigo}`, datos: { permiso: c.permiso_id, orden: t.orden_id, trabajo: t.id }, ip: req.ip });
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true };
    });
  });

  /** Inicio sin LOTO: con el permiso de trabajo autorizado y vigente. Con LOTO, el inicio lo da la firma de prevención del bloqueo. */
  app.post('/portal/trabajo/iniciar', async (req) => {
    const s = await sesion(req);
    return enTransaccion(db, null, async (trx) => {
      const t = await trabajoParaAccion(trx, s);
      if (t.estado !== 'ENVIADO' || t.orden_estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', 'El trabajo no está listo para iniciar');
      if (t.requiere_loto) throw new ErrorSigi(409, 'LOTO_REQUERIDO', 'Este trabajo requiere bloqueo LOTO: inicia cuando prevención firma el bloqueo con los candados de todo su personal');
      const faltan = (await permisosDelTrabajo(trx, t.id)).filter((x) => !x.vigente);
      if (faltan.length) throw new ErrorSigi(409, 'SIN_AUTORIZACION', `Prevención aún no autoriza todos los permisos: falta ${faltan.map((x) => x.tipo.toLowerCase()).join(', ')}`);
      await trx.updateTable('orden_trabajo').set({ estado: 'EN_EJECUCION', iniciada_en: sql`clock_timestamp()` as never,
        matriz_aplicada_id: t.matriz_familia_id ? sql<string>`(SELECT id FROM matriz_riesgo WHERE familia_id = ${t.matriz_familia_id} AND estado = 'VIGENTE')` as never : null,
        procedimiento_aplicado_id: t.procedimiento_familia_id ? sql<string>`(SELECT id FROM procedimiento_trabajo WHERE familia_id = ${t.procedimiento_familia_id} AND estado = 'VIGENTE')` as never : null })
        .where('id', '=', t.orden_id).execute();
      await trx.updateTable('trabajo_contratista').set({ iniciado_por_trabajador: s.trabajadorId }).where('id', '=', t.id).execute();
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_INICIADO', usuarioId: null, entidad: 'trabajo_contratista', entidadId: t.id, maquinaId: t.maquina_id,
        observaciones: 'Permisos de trabajo autorizados', ip: req.ip });
      await registrarEvento(trx, { tipo: 'ORDEN_INICIADA', usuarioId: null, entidad: 'orden_trabajo', entidadId: t.orden_id, maquinaId: t.maquina_id, observaciones: `Contratista ${t.empresa} desde el portal`, ip: req.ip });
      await crearNotificacion(trx, { tipo: 'CONTRATISTA', trabajoContratistaId: t.id, ordenId: t.orden_id, maquinaId: t.maquina_id, prioridad: 'MEDIA',
        titulo: `Contratista inició el trabajo · ${t.empresa} · ${t.codigo}`, cuerpo: `"${t.titulo}" en ${t.maquina}.`, destinatarios: [{ usuarioId: t.creado_por, motivo: 'RESPONSABLE' }] });
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true };
    });
  });

  /** Evidencia (fotografía o PDF) del trabajo, subida por la contratista. */
  app.post('/portal/evidencias', async (req, reply) => {
    const s = await sesion(req);
    const parte = await req.file();
    if (!parte) throw new ErrorSigi(400, 'VALIDACION', 'Adjunte una fotografía o un PDF');
    const datos = await parte.toBuffer().catch(() => { throw new ErrorSigi(413, 'ARCHIVO_GRANDE', `El archivo supera ${config.maxArchivoMb} MB`); });
    const tipo = detectarImagen(datos) ?? detectarDocumento(datos);
    if (!tipo || tipo.ext.startsWith('xls')) throw new ErrorSigi(400, 'VALIDACION', 'Solo se aceptan fotografías (JPEG, PNG, WebP) o PDF');
    const descripcion = String((parte.fields.descripcion as { value?: unknown } | undefined)?.value ?? 'Evidencia del trabajo').trim().slice(0, 200) || 'Evidencia del trabajo';
    const t = await consultaTrabajos(db).where('t.id', '=', s.trabajoId).executeTakeFirstOrThrow();
    if (!['ENVIADO', 'EN_EJECUCION'].includes(t.estado)) throw new ErrorSigi(409, 'ESTADO', 'Las evidencias se suben mientras el trabajo está en curso');
    const sha256 = createHash('sha256').update(datos).digest('hex');
    const ahora = new Date();
    const relativa = join(String(ahora.getUTCFullYear()), String(ahora.getUTCMonth() + 1).padStart(2, '0'), `${randomUUID()}.${tipo.ext}`);
    await mkdir(join(raiz, relativa, '..'), { recursive: true });
    await writeFile(join(raiz, relativa), datos, { flag: 'wx', mode: 0o640 });
    const r = await enTransaccion(db, null, async (trx) => {
      const a = await trx.insertInto('archivo').values({ nombre_original: (parte.filename || `evidencia.${tipo.ext}`).slice(0, 200), tipo_mime: tipo.mime, tamano_bytes: datos.length,
        sha256, ruta: relativa, subido_por: null, subido_por_contratista: s.trabajadorId }).returning(['id', 'nombre_original']).executeTakeFirstOrThrow();
      await trx.insertInto('trabajo_contratista_archivo').values({ trabajo_id: t.id, archivo_id: a.id, descripcion: descripcion.length >= 2 ? descripcion : 'Evidencia del trabajo' }).execute();
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_EVIDENCIA', usuarioId: null, entidad: 'trabajo_contratista', entidadId: t.id, maquinaId: t.maquina_id,
        observaciones: descripcion, datos: { archivo: a.id, sha256 }, ip: req.ip });
      return a;
    });
    return reply.status(201).send(r);
  });

  /**
   * FINALIZAR TRABAJO (11.4): registra hora, trabajo realizado, observaciones y evidencias; exige que el personal
   * contratista haya retirado sus candados; avisa al supervisor (inspección final y recepción del área), a prevención y,
   * con LOTO, a los técnicos de turno que retiran los bloqueos tras la inspección.
   */
  app.post('/portal/trabajo/finalizar', async (req) => {
    const s = await sesion(req); const d = esquemaFinalizarPortal.parse(req.body);
    return enTransaccion(db, null, async (trx) => {
      const t = await trabajoParaAccion(trx, s);
      if (t.estado !== 'EN_EJECUCION' || t.orden_estado !== 'EN_EJECUCION') throw new ErrorSigi(409, 'ESTADO', 'El trabajo no está en ejecución');
      const p = await permisoActivo(trx, t.orden_id);
      if (p) {
        const quedan = await trx.selectFrom('loto_candado_personal as c').innerJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id')
          .select(sql<string>`w.nombres || ' ' || w.apellidos`.as('n')).where('c.permiso_loto_id', '=', p.id).where('c.retirado_en', 'is', null).execute();
        if (quedan.length) throw new ErrorSigi(409, 'CANDADOS_ACTIVOS', `Antes de finalizar, cada trabajador retira su candado personal: falta ${quedan.map((x) => x.n).join(', ')}`);
      }
      await trx.updateTable('orden_trabajo').set({ estado: 'EJECUTADA', ejecutada_en: sql`clock_timestamp()` as never, trabajo_realizado: d.trabajo_realizado,
        observaciones: d.observaciones ?? null }).where('id', '=', t.orden_id).execute();
      await trx.updateTable('trabajo_contratista').set({ estado: 'FINALIZADO', finalizado_en: sql`clock_timestamp()` as never, finalizado_por_trabajador: s.trabajadorId,
        trabajo_realizado: d.trabajo_realizado, observaciones_cierre_contratista: d.observaciones ?? null }).where('id', '=', t.id).execute();
      const resp = await trx.selectFrom('trabajador_contratista').select(['nombres', 'apellidos', 'rut']).where('id', '=', s.trabajadorId).executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'TRABAJO_CONTRATISTA_FINALIZADO', usuarioId: null, entidad: 'trabajo_contratista', entidadId: t.id, maquinaId: t.maquina_id,
        observaciones: `${resp.nombres} ${resp.apellidos} (${resp.rut}): ${d.trabajo_realizado}`, ip: req.ip });
      await registrarEvento(trx, { tipo: 'ORDEN_EJECUTADA', usuarioId: null, entidad: 'orden_trabajo', entidadId: t.orden_id, maquinaId: t.maquina_id, observaciones: `Contratista ${t.empresa}: ${d.trabajo_realizado}`, ip: req.ip });
      const sup = new Set([t.creado_por, ...(await supervisoresDestino(trx, t.maquina_id, []))]);
      const prev = await prevencionistasDestino(trx, t.maquina_id);
      const turno = p ? await tecnicosTurnoBloqueo(trx, t.maquina_id) : [];
      await crearNotificacion(trx, { tipo: 'CONTRATISTA', trabajoContratistaId: t.id, ordenId: t.orden_id, maquinaId: t.maquina_id, prioridad: 'ALTA', requiereReconocimiento: true,
        titulo: `Contratista finalizó: inspeccione y reciba el área · ${t.maquina} · ${t.codigo}`,
        cuerpo: `${t.empresa} finalizó "${t.titulo}": ${d.trabajo_realizado}.${p ? ' Su personal retiró sus candados. Tras la inspección, el supervisor retira el suyo y los técnicos de turno retiran los bloqueos.' : ''} Inspeccione el área y el equipo y registre la recepción.`,
        destinatarios: [...[...sup].map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })), ...prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })),
          ...turno.map((x) => ({ usuarioId: x, motivo: 'PARTICIPANTE' as const }))] });
      await publicarAviso(trx, { t: 'orden', id: t.orden_id });
      return { ok: true };
    });
  });

  /** Una empresa nueva pide su registro; queda "Por aprobar" y se avisa a quienes gestionan contratistas. */
  app.post('/portal/registro', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const d = esquemaRegistroEmpresaPortal.parse(req.body);
    const r = await enTransaccion(db, null, async (trx: Trx) => {
      const existe = await trx.selectFrom('empresa_contratista').select(['id', 'estado']).where('rut', '=', d.empresa.rut).executeTakeFirst();
      if (existe) {
        throw new ErrorSigi(409, 'DUPLICADO', existe.estado === 'PENDIENTE' ? 'La solicitud de esta empresa ya está en revisión' : 'La empresa ya está registrada: pida el código del trabajo a su supervisor de planta',
          { campos: { 'empresa.rut': 'RUT ya registrado' } });
      }
      const e = await trx.insertInto('empresa_contratista').values({ ...d.empresa, estado: 'PENDIENTE', creada_por: null, observaciones: `Solicitud desde el portal: ${d.motivo}` })
        .returning(['id', 'razon_social', 'rut']).executeTakeFirstOrThrow();
      // El responsable queda registrado inactivo: la planta lo habilita al aprobar (inducción de seguridad).
      const otra = await trx.selectFrom('trabajador_contratista').select('id').where('rut', '=', d.responsable.rut).where('activo', '=', true).executeTakeFirst();
      await trx.insertInto('trabajador_contratista').values({ empresa_id: e.id, ...d.responsable, activo: false, creado_por: null,
        observaciones: otra ? 'Figura activo en otra empresa' : null }).execute();
      await registrarEvento(trx, { tipo: 'EMPRESA_CONTRATISTA_SOLICITADA', usuarioId: null, entidad: 'empresa_contratista', entidadId: e.id, observaciones: `${e.razon_social} (${e.rut})`, ip: req.ip });
      const gestores = await conPermisoSobreMaquina(trx, 'admin.contratistas.gestionar', null);
      if (gestores.length) {
        await crearNotificacion(trx, { tipo: 'CONTRATISTA', prioridad: 'MEDIA', titulo: `Empresa contratista pide registro · ${e.razon_social}`,
          cuerpo: `${e.razon_social} (${e.rut}) pidió su registro desde el portal. Responsable: ${d.responsable.nombres} ${d.responsable.apellidos}. Motivo: ${d.motivo}`,
          destinatarios: gestores.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })) });
      }
      return { ok: true, empresa: e.razon_social };
    });
    return reply.status(201).send(r);
  });
};
