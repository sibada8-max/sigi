import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaFichaLoto, esquemaMatriz, esquemaProcedimiento, esquemaPublicar, esquemaPuntoAislamiento } from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { rutasPermisosTrabajo } from './permisos-trabajo';
import { tareaTipo } from './tarea-tipo';

const idParam = z.object({ id: z.string().uuid() });
const nombreUsuario = (alias: string) => sql<string | null>`(SELECT u.nombres || ' ' || u.apellidos FROM usuario u WHERE u.id = ${sql.ref(alias)})`;

/** Verifica que todas las máquinas existan y estén dentro del alcance del usuario. */
async function exigirMaquinas(trx: Trx | Db, u: UsuarioSesion, ids: string[]) {
  const unicos = [...new Set(ids)];
  if (!unicos.length) return unicos;
  const ok = await consultaMaquinas(trx as Db, u).clearSelect().select('m.id').where('m.id', 'in', unicos).execute();
  if (ok.length !== unicos.length) throw new ErrorSigi(400, 'VALIDACION', 'Hay máquinas inexistentes o fuera de su alcance', { campos: { maquinas: 'Máquina inválida' } });
  return unicos;
}

async function maquinaVisible(db: Db | Trx, u: UsuarioSesion, id: string) {
  const m = await consultaMaquinas(db as Db, u, true).where('m.id', '=', id).executeTakeFirst();
  if (!m) throw noEncontrado('Máquina');
  return m;
}

const normalizar = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[%_\\]/g, ' ');

/**
 * Etapa 5 · Prevención de riesgos: matrices de riesgo (9.1), procedimientos de trabajo (9.2) y ficha de energías
 * peligrosas con puntos de aislamiento por máquina (10). Matrices y procedimientos se versionan: solo se edita el
 * borrador; al publicar, la versión vigente anterior queda obsoleta y nunca se modifica (disparador de base de datos).
 */
export const rutasPrevencion: FastifyPluginAsync = async (app) => {
  const { db } = app;
  await app.register(rutasPermisosTrabajo);
  const ver = exigirPermiso('maquinas.ver', 'maquinas.ver_todas');
  const gestionarMatrices = exigirPermiso('prevencion.matrices.gestionar');
  const gestionarProcedimientos = exigirPermiso('prevencion.procedimientos.gestionar');
  const gestionarPuntos = exigirPermiso('loto.puntos.gestionar');

  // ------------------------------------------------------------------ Matrices de riesgo
  app.get('/matrices', { preHandler: ver }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ maquina_id: z.string().uuid().optional(), obsoletas: z.coerce.boolean().default(false) }).parse(req.query);
    let q = db.selectFrom('matriz_riesgo as r')
      .select(['r.id', 'r.familia_id', 'r.version', 'r.codigo', 'r.titulo', 'r.actividad', 'r.estado', 'r.aprobada_en', 'r.actualizado_en',
        sql<number>`(SELECT count(*)::int FROM matriz_peligro p WHERE p.matriz_id = r.id)`.as('peligros'),
        sql<number>`(SELECT coalesce(max(p.nivel), 0)::int FROM matriz_peligro p WHERE p.matriz_id = r.id)`.as('nivel_maximo'),
        sql<string | null>`(SELECT string_agg(m.nombre, ', ' ORDER BY m.nombre) FROM matriz_maquina mm JOIN maquina m ON m.id = mm.maquina_id WHERE mm.matriz_id = r.id)`.as('maquinas')])
      .orderBy('r.codigo').orderBy('r.version', 'desc');
    if (!f.obsoletas) q = q.where('r.estado', '<>', 'OBSOLETA');
    // Los borradores solo los ve quien gestiona matrices.
    if (!u.permisos.has('prevencion.matrices.gestionar')) q = q.where('r.estado', '<>', 'BORRADOR');
    if (f.maquina_id) {
      await maquinaVisible(db, u, f.maquina_id);
      q = q.where(({ exists, selectFrom }) => exists(selectFrom('matriz_maquina as mm').select('mm.matriz_id').whereRef('mm.matriz_id', '=', 'r.id').where('mm.maquina_id', '=', f.maquina_id!)));
    }
    return q.execute();
  });

  async function detalleMatriz(u: UsuarioSesion, id: string) {
    const r = await db.selectFrom('matriz_riesgo as r').selectAll('r')
      .select([nombreUsuario('r.creada_por').as('creada_por_nombre'), nombreUsuario('r.aprobada_por').as('aprobada_por_nombre')])
      .where('r.id', '=', id).executeTakeFirst();
    if (!r || (r.estado === 'BORRADOR' && !u.permisos.has('prevencion.matrices.gestionar'))) throw noEncontrado('Matriz de riesgo');
    const [peligros, maquinas, versiones] = await Promise.all([
      db.selectFrom('matriz_peligro').selectAll().where('matriz_id', '=', id).orderBy('orden').execute(),
      db.selectFrom('matriz_maquina as mm').innerJoin('maquina as m', 'm.id', 'mm.maquina_id').select(['m.id', 'm.nombre', 'm.codigo']).where('mm.matriz_id', '=', id).orderBy('m.nombre').execute(),
      db.selectFrom('matriz_riesgo as r').select(['r.id', 'r.version', 'r.estado', 'r.aprobada_en', 'r.obsoleta_en', 'r.motivo_cambio', nombreUsuario('r.aprobada_por').as('aprobada_por')])
        .where('r.familia_id', '=', r.familia_id).orderBy('r.version', 'desc').execute(),
    ]);
    return { ...r, peligros, maquinas, versiones: u.permisos.has('prevencion.matrices.gestionar') ? versiones : versiones.filter((v) => v.estado !== 'BORRADOR') };
  }

  app.get('/matrices/:id', { preHandler: ver }, async (req) => detalleMatriz(req.usuario!, idParam.parse(req.params).id));

  async function guardarHijosMatriz(trx: Trx, id: string, d: z.infer<typeof esquemaMatriz>, maquinas: string[]) {
    await trx.deleteFrom('matriz_peligro').where('matriz_id', '=', id).execute();
    await trx.deleteFrom('matriz_maquina').where('matriz_id', '=', id).execute();
    if (d.peligros.length) {
      await trx.insertInto('matriz_peligro').values(d.peligros.map((p, i) => ({ matriz_id: id, orden: i + 1, peligro: p.peligro, riesgo: p.riesgo,
        probabilidad: p.probabilidad, consecuencia: p.consecuencia, controles: p.controles, medidas_preventivas: p.medidas_preventivas ?? null, responsable: p.responsable ?? null }))).execute();
    }
    if (maquinas.length) await trx.insertInto('matriz_maquina').values(maquinas.map((m) => ({ matriz_id: id, maquina_id: m }))).execute();
  }

  app.post('/matrices', { preHandler: gestionarMatrices }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaMatriz.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const maquinas = await exigirMaquinas(trx, u, d.maquinas);
      const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('MR') AS c`.execute(trx)).rows[0]!.c;
      const id = (await sql<{ id: string }>`SELECT gen_random_uuid() AS id`.execute(trx)).rows[0]!.id;
      const m = await trx.insertInto('matriz_riesgo').values({ id, familia_id: id, version: 1, codigo, titulo: d.titulo, actividad: d.actividad ?? null,
        descripcion: d.descripcion ?? null, creada_por: u.id }).returningAll().executeTakeFirstOrThrow();
      await guardarHijosMatriz(trx, id, d, maquinas);
      await registrarEvento(trx, { tipo: 'MATRIZ_CREADA', usuarioId: u.id, entidad: 'matriz_riesgo', entidadId: id, observaciones: `${codigo} v1 · ${d.titulo}`, ip: req.ip });
      return m;
    });
    return reply.status(201).send(r);
  });

  app.put('/matrices/:id', { preHandler: gestionarMatrices }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaMatriz.parse(req.body);
    await enTransaccion(db, u.id, async (trx) => {
      const r = await trx.selectFrom('matriz_riesgo').select(['estado']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw noEncontrado('Matriz de riesgo');
      if (r.estado !== 'BORRADOR') throw new ErrorSigi(409, 'VERSION_PUBLICADA', 'Una versión publicada no se modifica: cree una nueva versión');
      const maquinas = await exigirMaquinas(trx, u, d.maquinas);
      await trx.updateTable('matriz_riesgo').set({ titulo: d.titulo, actividad: d.actividad ?? null, descripcion: d.descripcion ?? null }).where('id', '=', id).execute();
      await guardarHijosMatriz(trx, id, d, maquinas);
    });
    return detalleMatriz(u, id);
  });

  app.post('/matrices/:id/publicar', { preHandler: gestionarMatrices }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaPublicar.parse(req.body ?? {});
    await enTransaccion(db, u.id, async (trx) => {
      const r = await trx.selectFrom('matriz_riesgo').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw noEncontrado('Matriz de riesgo');
      if (r.estado !== 'BORRADOR') throw new ErrorSigi(409, 'ESTADO', 'Solo se publica un borrador');
      const n = await trx.selectFrom('matriz_peligro').select(sql<number>`count(*)::int`.as('n')).where('matriz_id', '=', id).executeTakeFirstOrThrow();
      if (!n.n) throw new ErrorSigi(400, 'VALIDACION', 'La matriz debe tener al menos un peligro con su riesgo y controles', { campos: { peligros: 'Agregue al menos un peligro' } });
      if (r.version > 1 && !d.motivo_cambio) throw new ErrorSigi(400, 'VALIDACION', 'Indique el motivo del cambio de versión', { campos: { motivo_cambio: 'Obligatorio desde la versión 2' } });
      await trx.updateTable('matriz_riesgo').set({ estado: 'OBSOLETA', obsoleta_en: new Date() }).where('familia_id', '=', r.familia_id).where('estado', '=', 'VIGENTE').execute();
      await trx.updateTable('matriz_riesgo').set({ estado: 'VIGENTE', aprobada_por: u.id, aprobada_en: new Date(), motivo_cambio: d.motivo_cambio ?? null }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'MATRIZ_PUBLICADA', usuarioId: u.id, entidad: 'matriz_riesgo', entidadId: id, observaciones: `${r.codigo} v${r.version}${d.motivo_cambio ? ` · ${d.motivo_cambio}` : ''}`, ip: req.ip });
    });
    return detalleMatriz(u, id);
  });

  app.post('/matrices/:id/nueva-version', { preHandler: gestionarMatrices }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const nueva = await enTransaccion(db, u.id, async (trx) => {
      const r = await trx.selectFrom('matriz_riesgo').selectAll().where('id', '=', id).executeTakeFirst();
      if (!r) throw noEncontrado('Matriz de riesgo');
      if (r.estado !== 'VIGENTE') throw new ErrorSigi(409, 'ESTADO', 'La nueva versión se crea a partir de la vigente');
      const borrador = await trx.selectFrom('matriz_riesgo').select('id').where('familia_id', '=', r.familia_id).where('estado', '=', 'BORRADOR').executeTakeFirst();
      if (borrador) throw new ErrorSigi(409, 'BORRADOR_EXISTE', 'Ya existe un borrador de esta matriz', { borrador: borrador.id });
      const max = await trx.selectFrom('matriz_riesgo').select(sql<number>`max(version)::int`.as('v')).where('familia_id', '=', r.familia_id).executeTakeFirstOrThrow();
      const m = await trx.insertInto('matriz_riesgo').values({ familia_id: r.familia_id, version: max.v + 1, codigo: r.codigo, titulo: r.titulo, actividad: r.actividad,
        descripcion: r.descripcion, creada_por: u.id }).returningAll().executeTakeFirstOrThrow();
      await sql`INSERT INTO matriz_peligro (matriz_id, orden, peligro, riesgo, probabilidad, consecuencia, controles, medidas_preventivas, responsable)
        SELECT ${m.id}, orden, peligro, riesgo, probabilidad, consecuencia, controles, medidas_preventivas, responsable FROM matriz_peligro WHERE matriz_id = ${id}`.execute(trx);
      await sql`INSERT INTO matriz_maquina (matriz_id, maquina_id) SELECT ${m.id}, maquina_id FROM matriz_maquina WHERE matriz_id = ${id}`.execute(trx);
      await registrarEvento(trx, { tipo: 'MATRIZ_NUEVA_VERSION', usuarioId: u.id, entidad: 'matriz_riesgo', entidadId: m.id, observaciones: `${r.codigo} v${m.version} (borrador)`, ip: req.ip });
      return m;
    });
    return reply.status(201).send(nueva);
  });

  // ------------------------------------------------------------------ Procedimientos de trabajo
  app.get('/procedimientos', { preHandler: ver }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ maquina_id: z.string().uuid().optional(), obsoletas: z.coerce.boolean().default(false) }).parse(req.query);
    let q = db.selectFrom('procedimiento_trabajo as p').leftJoin('archivo as a', 'a.id', 'p.archivo_id')
      .select(['p.id', 'p.familia_id', 'p.version', 'p.codigo', 'p.nombre_actividad', 'p.estado', 'p.aprobada_en', 'p.archivo_id', 'a.nombre_original as archivo_nombre',
        sql<number>`cardinality(p.secuencia)`.as('pasos'),
        sql<string | null>`(SELECT string_agg(m.nombre, ', ' ORDER BY m.nombre) FROM procedimiento_maquina pm JOIN maquina m ON m.id = pm.maquina_id WHERE pm.procedimiento_id = p.id)`.as('maquinas')])
      .orderBy('p.codigo').orderBy('p.version', 'desc');
    if (!f.obsoletas) q = q.where('p.estado', '<>', 'OBSOLETA');
    if (!u.permisos.has('prevencion.procedimientos.gestionar')) q = q.where('p.estado', '<>', 'BORRADOR');
    if (f.maquina_id) {
      await maquinaVisible(db, u, f.maquina_id);
      q = q.where(({ exists, selectFrom }) => exists(selectFrom('procedimiento_maquina as pm').select('pm.procedimiento_id').whereRef('pm.procedimiento_id', '=', 'p.id').where('pm.maquina_id', '=', f.maquina_id!)));
    }
    return q.execute();
  });

  async function detalleProcedimiento(u: UsuarioSesion, id: string) {
    const p = await db.selectFrom('procedimiento_trabajo as p').leftJoin('archivo as a', 'a.id', 'p.archivo_id').selectAll('p')
      .select(['a.nombre_original as archivo_nombre', nombreUsuario('p.creada_por').as('creada_por_nombre'), nombreUsuario('p.aprobada_por').as('aprobada_por_nombre'),
        sql<string | null>`(SELECT r.id FROM matriz_riesgo r WHERE r.familia_id = p.matriz_familia_id AND r.estado = 'VIGENTE')`.as('matriz_vigente_id'),
        sql<string | null>`(SELECT r.codigo || ' · ' || r.titulo FROM matriz_riesgo r WHERE r.familia_id = p.matriz_familia_id ORDER BY r.version DESC LIMIT 1)`.as('matriz_nombre')])
      .where('p.id', '=', id).executeTakeFirst();
    if (!p || (p.estado === 'BORRADOR' && !u.permisos.has('prevencion.procedimientos.gestionar'))) throw noEncontrado('Procedimiento');
    const [maquinas, versiones, tarea] = await Promise.all([
      db.selectFrom('procedimiento_maquina as pm').innerJoin('maquina as m', 'm.id', 'pm.maquina_id').select(['m.id', 'm.nombre', 'm.codigo']).where('pm.procedimiento_id', '=', id).orderBy('m.nombre').execute(),
      db.selectFrom('procedimiento_trabajo as p').select(['p.id', 'p.version', 'p.estado', 'p.aprobada_en', 'p.obsoleta_en', 'p.motivo_cambio', nombreUsuario('p.aprobada_por').as('aprobada_por')])
        .where('p.familia_id', '=', p.familia_id).orderBy('p.version', 'desc').execute(),
      tareaTipo(db, [id]),
    ]);
    return { ...p, maquinas, ...tarea.get(id)!, versiones: u.permisos.has('prevencion.procedimientos.gestionar') ? versiones : versiones.filter((v) => v.estado !== 'BORRADOR') };
  }

  /**
   * Tareas tipo (v0.9.0): mientras se escribe el trabajo a realizar, SIGI sugiere los procedimientos vigentes de la máquina
   * (o generales, sin máquina) cuyo nombre se parece, con todo lo que prevención definió: matriz, equipos, energías y
   * puntos a bloquear y permisos de trabajo requeridos.
   */
  app.get('/procedimientos/sugerencias', { preHandler: ver }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ maquina_id: z.string().uuid(), q: z.string().trim().max(200).default('') }).parse(req.query);
    await maquinaVisible(db, u, f.maquina_id);
    const palabras = normalizar(f.q).split(/\s+/).filter((w) => w.length >= 2).slice(0, 8);
    let q = db.selectFrom('procedimiento_trabajo as p')
      .select(['p.id', 'p.familia_id', 'p.codigo', 'p.version', 'p.nombre_actividad', 'p.descripcion', 'p.equipos', 'p.epp', 'p.matriz_familia_id', 'p.archivo_id',
        sql<string | null>`(SELECT r.codigo || ' · ' || r.titulo FROM matriz_riesgo r WHERE r.familia_id = p.matriz_familia_id AND r.estado = 'VIGENTE')`.as('matriz_nombre')])
      .where('p.estado', '=', 'VIGENTE')
      .where((eb) => eb.or([
        eb.exists(eb.selectFrom('procedimiento_maquina as pm').select('pm.procedimiento_id').whereRef('pm.procedimiento_id', '=', 'p.id').where('pm.maquina_id', '=', f.maquina_id)),
        eb.not(eb.exists(eb.selectFrom('procedimiento_maquina as pm').select('pm.procedimiento_id').whereRef('pm.procedimiento_id', '=', 'p.id'))),
      ]));
    for (const w of palabras) {
      q = q.where(sql<boolean>`translate(lower(p.nombre_actividad || ' ' || coalesce(p.descripcion, '') || ' ' || coalesce(p.equipos, '')), 'áéíóúüñ', 'aeiouun') LIKE ${`%${w}%`}`);
    }
    const filas = await q.orderBy('p.nombre_actividad').limit(10).execute();
    const tareas = await tareaTipo(db, filas.map((x) => x.id), f.maquina_id);
    return filas.map((x) => ({ ...x, ...tareas.get(x.id)! }));
  });

  app.get('/procedimientos/:id', { preHandler: ver }, async (req) => detalleProcedimiento(req.usuario!, idParam.parse(req.params).id));

  async function validarProcedimiento(trx: Trx, u: UsuarioSesion, d: z.infer<typeof esquemaProcedimiento>) {
    if (d.archivo_id) {
      const a = await trx.selectFrom('archivo').select(['tipo_mime']).where('id', '=', d.archivo_id).executeTakeFirst();
      if (!a || a.tipo_mime !== 'application/pdf') throw new ErrorSigi(400, 'VALIDACION', 'El procedimiento se adjunta en PDF', { campos: { archivo_id: 'Adjunte un PDF' } });
    }
    if (d.matriz_familia_id && !(await trx.selectFrom('matriz_riesgo').select('id').where('familia_id', '=', d.matriz_familia_id).executeTakeFirst())) {
      throw new ErrorSigi(400, 'VALIDACION', 'Matriz de riesgo inválida', { campos: { matriz_familia_id: 'Matriz inválida' } });
    }
    const maquinas = await exigirMaquinas(trx, u, d.maquinas);
    const tipos = [...new Set(d.tipos_permiso)];
    const filasTipo = tipos.length ? await trx.selectFrom('tipo_permiso_trabajo').select(['id', 'nombre', 'requisitos']).where('id', 'in', tipos).where('activo', '=', true).execute() : [];
    if (filasTipo.length !== tipos.length) {
      throw new ErrorSigi(400, 'VALIDACION', 'Hay tipos de permiso inexistentes o inactivos', { campos: { tipos_permiso: 'Tipo inválido' } });
    }
    // N/A por tarea: solo medidas que existan en el tipo; las de un tipo no exigido se ignoran.
    const na: Record<string, string[]> = {};
    for (const t of filasTipo) {
      const marcadas = [...new Set(d.requisitos_na[t.id] ?? [])];
      const ajenas = marcadas.filter((r) => !t.requisitos.includes(r));
      if (ajenas.length) throw new ErrorSigi(400, 'VALIDACION', `«${ajenas[0]}» no es una medida de control de ${t.nombre}`, { campos: { requisitos_na: 'Medida inexistente' } });
      if (marcadas.length) na[t.id] = marcadas;
    }
    const puntos = [...new Set(d.puntos)];
    if (puntos.length && (!maquinas.length || (await trx.selectFrom('punto_aislamiento').select('id').where('id', 'in', puntos).where('activo', '=', true)
      .where('maquina_id', 'in', maquinas).execute()).length !== puntos.length)) {
      throw new ErrorSigi(400, 'VALIDACION', 'Los puntos a bloquear deben ser puntos activos de las máquinas del procedimiento', { campos: { puntos: 'Punto inválido' } });
    }
    return { maquinas, tipos, puntos, na };
  }
  const camposProcedimiento = (d: z.infer<typeof esquemaProcedimiento>) => ({
    nombre_actividad: d.nombre_actividad, descripcion: d.descripcion ?? null, equipos: d.equipos ?? null, herramientas: d.herramientas ?? null,
    riesgos: d.riesgos ?? null, epp: d.epp ?? null, secuencia: d.secuencia, medidas_preventivas: d.medidas_preventivas ?? null,
    condiciones_seguridad: d.condiciones_seguridad ?? null, responsables: d.responsables ?? null, archivo_id: d.archivo_id ?? null, matriz_familia_id: d.matriz_familia_id ?? null,
    energias: d.energias,
  });
  async function guardarMaquinasProcedimiento(trx: Trx, id: string, v: { maquinas: string[]; tipos: string[]; puntos: string[]; na: Record<string, string[]> }) {
    await trx.deleteFrom('procedimiento_punto').where('procedimiento_id', '=', id).execute();
    await trx.deleteFrom('procedimiento_tipo_permiso').where('procedimiento_id', '=', id).execute();
    await trx.deleteFrom('procedimiento_maquina').where('procedimiento_id', '=', id).execute();
    if (v.maquinas.length) await trx.insertInto('procedimiento_maquina').values(v.maquinas.map((m) => ({ procedimiento_id: id, maquina_id: m }))).execute();
    if (v.tipos.length) await trx.insertInto('procedimiento_tipo_permiso').values(v.tipos.map((t) => ({ procedimiento_id: id, tipo_permiso_id: t, requisitos_na: v.na[t] ?? [] }))).execute();
    if (v.puntos.length) await trx.insertInto('procedimiento_punto').values(v.puntos.map((p) => ({ procedimiento_id: id, punto_id: p }))).execute();
  }

  app.post('/procedimientos', { preHandler: gestionarProcedimientos }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaProcedimiento.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const v = await validarProcedimiento(trx, u, d);
      const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('PT') AS c`.execute(trx)).rows[0]!.c;
      const id = (await sql<{ id: string }>`SELECT gen_random_uuid() AS id`.execute(trx)).rows[0]!.id;
      const p = await trx.insertInto('procedimiento_trabajo').values({ id, familia_id: id, version: 1, codigo, creada_por: u.id, ...camposProcedimiento(d) })
        .returningAll().executeTakeFirstOrThrow();
      await guardarMaquinasProcedimiento(trx, id, v);
      await registrarEvento(trx, { tipo: 'PROCEDIMIENTO_CREADO', usuarioId: u.id, entidad: 'procedimiento_trabajo', entidadId: id, observaciones: `${codigo} v1 · ${d.nombre_actividad}`, ip: req.ip });
      return p;
    });
    return reply.status(201).send(r);
  });

  app.put('/procedimientos/:id', { preHandler: gestionarProcedimientos }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaProcedimiento.parse(req.body);
    await enTransaccion(db, u.id, async (trx) => {
      const p = await trx.selectFrom('procedimiento_trabajo').select(['estado']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p) throw noEncontrado('Procedimiento');
      if (p.estado !== 'BORRADOR') throw new ErrorSigi(409, 'VERSION_PUBLICADA', 'Una versión publicada no se modifica: cree una nueva versión');
      const v = await validarProcedimiento(trx, u, d);
      await trx.updateTable('procedimiento_trabajo').set(camposProcedimiento(d)).where('id', '=', id).execute();
      await guardarMaquinasProcedimiento(trx, id, v);
    });
    return detalleProcedimiento(u, id);
  });

  app.post('/procedimientos/:id/publicar', { preHandler: gestionarProcedimientos }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaPublicar.parse(req.body ?? {});
    await enTransaccion(db, u.id, async (trx) => {
      const p = await trx.selectFrom('procedimiento_trabajo').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p) throw noEncontrado('Procedimiento');
      if (p.estado !== 'BORRADOR') throw new ErrorSigi(409, 'ESTADO', 'Solo se publica un borrador');
      if (!p.secuencia.length && !p.archivo_id) throw new ErrorSigi(400, 'VALIDACION', 'El procedimiento necesita la secuencia de trabajo o el PDF aprobado', { campos: { secuencia: 'Agregue los pasos o adjunte el PDF' } });
      if (p.version > 1 && !d.motivo_cambio) throw new ErrorSigi(400, 'VALIDACION', 'Indique el motivo del cambio de versión', { campos: { motivo_cambio: 'Obligatorio desde la versión 2' } });
      await trx.updateTable('procedimiento_trabajo').set({ estado: 'OBSOLETA', obsoleta_en: new Date() }).where('familia_id', '=', p.familia_id).where('estado', '=', 'VIGENTE').execute();
      await trx.updateTable('procedimiento_trabajo').set({ estado: 'VIGENTE', aprobada_por: u.id, aprobada_en: new Date(), motivo_cambio: d.motivo_cambio ?? null }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PROCEDIMIENTO_PUBLICADO', usuarioId: u.id, entidad: 'procedimiento_trabajo', entidadId: id, observaciones: `${p.codigo} v${p.version}${d.motivo_cambio ? ` · ${d.motivo_cambio}` : ''}`, ip: req.ip });
    });
    return detalleProcedimiento(u, id);
  });

  app.post('/procedimientos/:id/nueva-version', { preHandler: gestionarProcedimientos }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const nueva = await enTransaccion(db, u.id, async (trx) => {
      const p = await trx.selectFrom('procedimiento_trabajo').selectAll().where('id', '=', id).executeTakeFirst();
      if (!p) throw noEncontrado('Procedimiento');
      if (p.estado !== 'VIGENTE') throw new ErrorSigi(409, 'ESTADO', 'La nueva versión se crea a partir de la vigente');
      const borrador = await trx.selectFrom('procedimiento_trabajo').select('id').where('familia_id', '=', p.familia_id).where('estado', '=', 'BORRADOR').executeTakeFirst();
      if (borrador) throw new ErrorSigi(409, 'BORRADOR_EXISTE', 'Ya existe un borrador de este procedimiento', { borrador: borrador.id });
      const max = await trx.selectFrom('procedimiento_trabajo').select(sql<number>`max(version)::int`.as('v')).where('familia_id', '=', p.familia_id).executeTakeFirstOrThrow();
      const n = await trx.insertInto('procedimiento_trabajo').values({ familia_id: p.familia_id, version: max.v + 1, codigo: p.codigo, creada_por: u.id,
        nombre_actividad: p.nombre_actividad, descripcion: p.descripcion, equipos: p.equipos, herramientas: p.herramientas, riesgos: p.riesgos, epp: p.epp,
        secuencia: p.secuencia, medidas_preventivas: p.medidas_preventivas, condiciones_seguridad: p.condiciones_seguridad, responsables: p.responsables,
        archivo_id: p.archivo_id, matriz_familia_id: p.matriz_familia_id, energias: p.energias }).returningAll().executeTakeFirstOrThrow();
      await sql`INSERT INTO procedimiento_maquina (procedimiento_id, maquina_id) SELECT ${n.id}, maquina_id FROM procedimiento_maquina WHERE procedimiento_id = ${id}`.execute(trx);
      await sql`INSERT INTO procedimiento_tipo_permiso (procedimiento_id, tipo_permiso_id, requisitos_na) SELECT ${n.id}, tipo_permiso_id, requisitos_na FROM procedimiento_tipo_permiso WHERE procedimiento_id = ${id}`.execute(trx);
      await sql`INSERT INTO procedimiento_punto (procedimiento_id, punto_id) SELECT ${n.id}, pp.punto_id FROM procedimiento_punto pp
                  JOIN punto_aislamiento pa ON pa.id = pp.punto_id AND pa.activo WHERE pp.procedimiento_id = ${id}`.execute(trx);
      await registrarEvento(trx, { tipo: 'PROCEDIMIENTO_NUEVA_VERSION', usuarioId: u.id, entidad: 'procedimiento_trabajo', entidadId: n.id, observaciones: `${p.codigo} v${n.version} (borrador)`, ip: req.ip });
      return n;
    });
    return reply.status(201).send(nueva);
  });

  // ------------------------------------------------------------------ Ficha de energías y puntos de aislamiento
  /** Ficha de seguridad de la máquina: energías, puntos de aislamiento y matrices y procedimientos vigentes asociados. */
  app.get('/maquinas/:id/seguridad', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const m = await maquinaVisible(db, u, id);
    const [ficha, puntos, matrices, procedimientos] = await Promise.all([
      db.selectFrom('maquina_ficha_loto as f').selectAll('f').select([nombreUsuario('f.actualizada_por').as('actualizada_por_nombre'), nombreUsuario('f.revisada_por').as('revisada_por_nombre')])
        .where('f.maquina_id', '=', id).executeTakeFirst(),
      db.selectFrom('punto_aislamiento').selectAll().where('maquina_id', '=', id).orderBy('activo', 'desc').orderBy('orden').orderBy('codigo').execute(),
      db.selectFrom('matriz_riesgo as r').innerJoin('matriz_maquina as mm', 'mm.matriz_id', 'r.id')
        .select(['r.id', 'r.codigo', 'r.version', 'r.titulo', sql<number>`(SELECT coalesce(max(p.nivel), 0)::int FROM matriz_peligro p WHERE p.matriz_id = r.id)`.as('nivel_maximo')])
        .where('mm.maquina_id', '=', id).where('r.estado', '=', 'VIGENTE').orderBy('r.codigo').execute(),
      db.selectFrom('procedimiento_trabajo as p').innerJoin('procedimiento_maquina as pm', 'pm.procedimiento_id', 'p.id')
        .select(['p.id', 'p.codigo', 'p.version', 'p.nombre_actividad', 'p.archivo_id']).where('pm.maquina_id', '=', id).where('p.estado', '=', 'VIGENTE').orderBy('p.codigo').execute(),
    ]);
    return { maquina: { id: m.id, nombre: m.nombre, codigo: m.codigo }, ficha: ficha ?? null, puntos, matrices, procedimientos };
  });

  /** Un cambio hecho por quien no autoriza LOTO deja la ficha pendiente de revisión de prevención. */
  async function marcarRevision(trx: Trx, u: UsuarioSesion, maquinaId: string) {
    const prevencion = u.permisos.has('loto.autorizar');
    await trx.updateTable('maquina_ficha_loto').set(prevencion ? { revisada_por: u.id, revisada_en: new Date() } : { revisada_por: null, revisada_en: null })
      .where('maquina_id', '=', maquinaId).execute();
  }

  app.put('/maquinas/:id/seguridad/ficha', { preHandler: gestionarPuntos }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaFichaLoto.parse(req.body);
    await enTransaccion(db, u.id, async (trx) => {
      await maquinaVisible(trx, u, id);
      if (d.obligatoria) {
        const n = await trx.selectFrom('punto_aislamiento').select(sql<number>`count(*)::int`.as('n')).where('maquina_id', '=', id).where('activo', '=', true).executeTakeFirstOrThrow();
        if (!n.n) throw new ErrorSigi(400, 'VALIDACION', 'Para hacer obligatoria la ficha, registre al menos un punto de aislamiento', { campos: { obligatoria: 'Sin puntos de aislamiento' } });
      }
      if (d.energias.includes('OTRA') && !d.otras_energias) throw new ErrorSigi(400, 'VALIDACION', 'Describa la otra energía', { campos: { otras_energias: 'Obligatorio si marca "Otra"' } });
      const valores = { energias: d.energias, otras_energias: d.otras_energias ?? null, observaciones: d.observaciones ?? null, obligatoria: d.obligatoria, actualizada_por: u.id };
      await trx.insertInto('maquina_ficha_loto').values({ maquina_id: id, ...valores })
        .onConflict((oc) => oc.column('maquina_id').doUpdateSet(valores)).execute();
      await marcarRevision(trx, u, id);
      await registrarEvento(trx, { tipo: 'FICHA_LOTO_ACTUALIZADA', usuarioId: u.id, entidad: 'maquina_ficha_loto', entidadId: id, maquinaId: id,
        datos: { energias: d.energias, obligatoria: d.obligatoria }, ip: req.ip });
    });
    return { ok: true };
  });

  async function exigirFoto(trx: Trx, fotoId: string | null | undefined) {
    if (!fotoId) return;
    const a = await trx.selectFrom('archivo').select('tipo_mime').where('id', '=', fotoId).executeTakeFirst();
    if (!a || !a.tipo_mime.startsWith('image/')) throw new ErrorSigi(400, 'VALIDACION', 'La fotografía debe ser una imagen', { campos: { foto_id: 'Imagen inválida' } });
  }
  async function asegurarFicha(trx: Trx, u: UsuarioSesion, maquinaId: string) {
    await trx.insertInto('maquina_ficha_loto').values({ maquina_id: maquinaId, actualizada_por: u.id }).onConflict((oc) => oc.column('maquina_id').doNothing()).execute();
  }
  const codigoDuplicado = (e: unknown) => {
    if ((e as { code?: string }).code === '23505') throw new ErrorSigi(409, 'DUPLICADO', 'Ya existe un punto activo con ese identificador en la máquina', { campos: { codigo: 'Identificador repetido' } });
    throw e;
  };

  app.post('/maquinas/:id/seguridad/puntos', { preHandler: gestionarPuntos }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaPuntoAislamiento.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      await maquinaVisible(trx, u, id);
      await exigirFoto(trx, d.foto_id);
      await asegurarFicha(trx, u, id);
      const p = await trx.insertInto('punto_aislamiento').values({ maquina_id: id, codigo: d.codigo, orden: d.orden, ubicacion: d.ubicacion, descripcion: d.descripcion,
        tipo_energia: d.tipo_energia, dispositivo: d.dispositivo, foto_id: d.foto_id ?? null, instrucciones: d.instrucciones, metodo_verificacion: d.metodo_verificacion,
        activo: true, creado_por: u.id }).returningAll().executeTakeFirstOrThrow().catch(codigoDuplicado);
      await marcarRevision(trx, u, id);
      await registrarEvento(trx, { tipo: 'PUNTO_AISLAMIENTO_CREADO', usuarioId: u.id, entidad: 'punto_aislamiento', entidadId: p.id, maquinaId: id, observaciones: `${p.codigo} · ${p.descripcion}`, ip: req.ip });
      return p;
    });
    return reply.status(201).send(r);
  });

  app.put('/seguridad/puntos/:id', { preHandler: gestionarPuntos }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaPuntoAislamiento.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await trx.selectFrom('punto_aislamiento').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p) throw noEncontrado('Punto de aislamiento');
      await maquinaVisible(trx, u, p.maquina_id);
      await exigirFoto(trx, d.foto_id);
      if (p.activo && !d.activo) {
        const f = await trx.selectFrom('maquina_ficha_loto').select('obligatoria').where('maquina_id', '=', p.maquina_id).executeTakeFirst();
        const n = await trx.selectFrom('punto_aislamiento').select(sql<number>`count(*)::int`.as('n')).where('maquina_id', '=', p.maquina_id).where('activo', '=', true).executeTakeFirstOrThrow();
        if (f?.obligatoria && n.n <= 1) throw new ErrorSigi(409, 'FICHA_OBLIGATORIA', 'La ficha es obligatoria: la máquina debe conservar al menos un punto de aislamiento activo');
      }
      const act = await trx.updateTable('punto_aislamiento').set({ codigo: d.codigo, orden: d.orden, ubicacion: d.ubicacion, descripcion: d.descripcion, tipo_energia: d.tipo_energia,
        dispositivo: d.dispositivo, foto_id: d.foto_id ?? null, instrucciones: d.instrucciones, metodo_verificacion: d.metodo_verificacion, activo: d.activo })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow().catch(codigoDuplicado);
      await marcarRevision(trx, u, p.maquina_id);
      await registrarEvento(trx, { tipo: p.activo && !d.activo ? 'PUNTO_AISLAMIENTO_DESACTIVADO' : 'PUNTO_AISLAMIENTO_ACTUALIZADO', usuarioId: u.id, entidad: 'punto_aislamiento',
        entidadId: id, maquinaId: p.maquina_id, observaciones: `${act.codigo} · ${act.descripcion}`, ip: req.ip });
      return act;
    });
  });
};
