import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  esquemaAutorizarPermisoTrabajo, esquemaCerrarPermisoTrabajo, esquemaCorregirPermisoTrabajo, esquemaFirmaPermisoTrabajo, esquemaFirmaTrabajadorPermiso,
  esquemaMedicionAtmosfera, esquemaMotivo, esquemaPermisoTrabajo, esquemaTipoPermisoTrabajo, LIMITES_ATMOSFERA,
} from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { verificarCredencial } from '../../core/credencial';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { consultaMaquinas } from '../activos/consultas';
import { aprobadoresPermisoTrabajo, crearNotificacion, publicarAviso, type MotivoDestino } from '../notificaciones/servicio';

const idParam = z.object({ id: z.string().uuid() });
const nombre = (u: UsuarioSesion) => `${u.nombres} ${u.apellidos}`;
const ABIERTOS = ['SOLICITADO', 'CORRECCION', 'AUTORIZADO'] as const;
const ESTADOS_PT = ['SOLICITADO', 'CORRECCION', 'AUTORIZADO', 'RECHAZADO', 'CERRADO', 'ANULADO'] as const;

type Permiso = Awaited<ReturnType<typeof permisoParaAccion>>;

async function permisoParaAccion(trx: Trx, u: UsuarioSesion, id: string) {
  const p = await trx.selectFrom('permiso_trabajo').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!p) throw noEncontrado('Permiso de trabajo');
  if (p.maquina_id && !(await consultaMaquinas(trx as unknown as Db, u, true).where('m.id', '=', p.maquina_id).executeTakeFirst())) throw noEncontrado('Permiso de trabajo');
  return p;
}

async function trabajadores(trx: Trx | Db, id: string) {
  return (await trx.selectFrom('permiso_trabajo_trabajador').select('usuario_id').where('permiso_trabajo_id', '=', id).execute()).map((x) => x.usuario_id);
}

/** Valida y agrega trabajadores y documentos (no se quitan: quedan en el historial). */
async function agregarDetalle(trx: Trx, u: UsuarioSesion, id: string, maquinaId: string | null,
  d: { trabajadores_ids: string[]; examenes?: Record<string, boolean>; archivos: { archivo_id: string; descripcion: string }[] }) {
  for (const t of [...new Set([...d.trabajadores_ids, ...Object.keys(d.examenes ?? {})])]) {
    const ok = (await sql<{ ok: boolean }>`SELECT (u.activo AND (${maquinaId}::uuid IS NULL OR sigi_alcance_vigente(u.id, ${maquinaId}::uuid)
        OR sigi_tiene_permiso(u.id, 'maquinas.ver_todas'))) AS ok FROM usuario u WHERE u.id = ${t}::uuid`.execute(trx)).rows[0]?.ok;
    if (!ok) throw new ErrorSigi(400, 'VALIDACION', 'Hay trabajadores inactivos o sin alcance sobre la máquina', { campos: { trabajadores_ids: 'Trabajador inválido' } });
    const examen = d.examenes?.[t] ?? null;
    await trx.insertInto('permiso_trabajo_trabajador').values({ permiso_trabajo_id: id, usuario_id: t, examen })
      .onConflict((oc) => (examen === null ? oc.doNothing() : oc.columns(['permiso_trabajo_id', 'usuario_id']).doUpdateSet({ examen }))).execute();
  }
  for (const a of d.archivos) {
    if (!(await trx.selectFrom('archivo').select('id').where('id', '=', a.archivo_id).executeTakeFirst())) throw new ErrorSigi(400, 'VALIDACION', 'Documento inválido', { campos: { archivos: 'Documento inválido' } });
    await trx.insertInto('permiso_trabajo_archivo').values({ permiso_trabajo_id: id, archivo_id: a.archivo_id, descripcion: a.descripcion, agregado_por: u.id })
      .onConflict((oc) => oc.doNothing()).execute();
  }
}

/**
 * Las medidas de control las define el tipo: se aceptan solo las del tipo, en su orden. Cada una se responde SÍ o N/A, como en el
 * formato de prevención; sin respuesta queda pendiente. `cumple` (true = respondida) se mantiene para lo que ya lo usaba.
 */
export function requisitosDelTipo(tipo: { requisitos: string[] }, enviados: { requisito: string; cumple?: boolean; respuesta?: 'SI' | 'NA' | null }[]) {
  const mapa = new Map(enviados.map((r) => [r.requisito, r.respuesta ?? (r.cumple ? 'SI' : null)]));
  return tipo.requisitos.map((requisito) => { const respuesta = mapa.get(requisito) ?? null; return { requisito, cumple: respuesta !== null, respuesta }; });
}

/** Datos del encabezado del formato (N° APTS, departamento solicitante, personal propio o contratista, otra medida). */
const encabezado = (d: { n_apts?: string | null; departamento_solicitante?: string | null; personal: 'PROPIO' | 'CONTRATISTA'; empresa_contratista?: string | null; otra_medida?: string | null }) => ({
  n_apts: d.n_apts ?? null, departamento_solicitante: d.departamento_solicitante ?? null, personal: d.personal,
  empresa_contratista: d.personal === 'CONTRATISTA' ? d.empresa_contratista ?? null : null, otra_medida: d.otra_medida ?? null,
});

/** Lo que falta para que prevención pueda autorizar, en palabras (la base de datos lo exige igual). */
async function faltantesFormato(trx: Trx | Db, p: { id: string; tipo_id: string; autorizado_por?: string | null }, autorizador?: string) {
  const tipo = await trx.selectFrom('tipo_permiso_trabajo').select(['firmas', 'mediciones_atmosfera']).where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
  const faltan: string[] = [];
  const sinFirma = await trx.selectFrom('permiso_trabajo_trabajador as w').innerJoin('usuario as x', 'x.id', 'w.usuario_id')
    .select(sql<string>`x.nombres || ' ' || x.apellidos`.as('n')).where('w.permiso_trabajo_id', '=', p.id).where('w.firmado_en', 'is', null).execute();
  if (sinFirma.length) faltan.push(`firma de ${sinFirma.map((x) => x.n).join(', ')}`);
  const firmas = await trx.selectFrom('permiso_trabajo_firma').select(['rol', 'usuario_id']).where('permiso_trabajo_id', '=', p.id).where('anulada_en', 'is', null).execute();
  for (const f of tipo.firmas) if (!firmas.some((x) => x.rol === f.rol)) faltan.push(`firma: ${f.etiqueta}`);
  if (autorizador && firmas.some((x) => x.usuario_id === autorizador)) faltan.push('otra persona de prevención (usted firmó otro rol del permiso)');
  if (tipo.mediciones_atmosfera) {
    const m = await trx.selectFrom('permiso_trabajo_medicion').select('dentro_limites').where('permiso_trabajo_id', '=', p.id)
      .orderBy('medido_en', 'desc').orderBy('registrado_en', 'desc').executeTakeFirst();
    if (!m) faltan.push('medición de atmósfera');
    else if (!m.dentro_limites) faltan.push('una medición de atmósfera dentro de los límites');
  }
  return faltan;
}

async function avisar(trx: Trx, p: Pick<Permiso, 'id' | 'codigo' | 'maquina_id' | 'solicitud_id' | 'orden_id' | 'solicitado_por'>, titulo: string, cuerpo: string,
  dest: { usuarioId: string; motivo: MotivoDestino }[], prioridad = 'MEDIA', excluir?: string) {
  await crearNotificacion(trx, { tipo: 'PERMISO_TRABAJO', permisoTrabajoId: p.id, solicitudId: p.solicitud_id, ordenId: p.orden_id, maquinaId: p.maquina_id, prioridad,
    titulo: `${titulo} · ${p.codigo}`, cuerpo, destinatarios: dest.filter((x) => x.usuarioId !== excluir) });
  if (p.solicitud_id) await publicarAviso(trx, { t: 'solicitud', id: p.solicitud_id });
  if (p.orden_id) await publicarAviso(trx, { t: 'orden', id: p.orden_id });
}
const alEquipo = async (trx: Trx, p: Pick<Permiso, 'id' | 'solicitado_por'>) =>
  [{ usuarioId: p.solicitado_por, motivo: 'SOLICITANTE' as const }, ...(await trabajadores(trx, p.id)).map((x) => ({ usuarioId: x, motivo: 'PARTICIPANTE' as const }))];

/**
 * Permisos de trabajo (documento maestro 9.3; decisión 4 de la etapa 5): tipos configurables por prevención, solicitud asociada
 * a una falla o a una orden, revisión de documentos, corrección, autorización o rechazo solo por prevencionistas con firma
 * electrónica (clave o PIN), vigencia y cierre. Un trabajo con un permiso abierto no autorizado no pasa a ejecución.
 */
export const rutasPermisosTrabajo: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const ver = exigirPermiso('permiso_trabajo.solicitar', 'permiso_trabajo.aprobar', 'supervision.panel');
  const solicitar = exigirPermiso('permiso_trabajo.solicitar');
  const aprobar = exigirPermiso('permiso_trabajo.aprobar');

  // ----------------------------------------------------------------------------------------- Tipos
  app.get('/permisos-trabajo/tipos', { preHandler: ver }, async () =>
    db.selectFrom('tipo_permiso_trabajo').selectAll().orderBy('activo', 'desc').orderBy('nombre').execute());

  app.post('/permisos-trabajo/tipos', { preHandler: aprobar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaTipoPermisoTrabajo.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const t = await trx.insertInto('tipo_permiso_trabajo').values({ ...d, firmas: JSON.stringify(d.firmas), creado_por: u.id }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'TIPO_PERMISO_TRABAJO_CREADO', usuarioId: u.id, entidad: 'tipo_permiso_trabajo', entidadId: t.id, observaciones: t.nombre, ip: req.ip });
      return t;
    });
    return reply.status(201).send(r);
  });

  app.put('/permisos-trabajo/tipos/:id', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaTipoPermisoTrabajo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const t = await trx.updateTable('tipo_permiso_trabajo').set({ ...d, firmas: JSON.stringify(d.firmas) }).where('id', '=', id).returningAll().executeTakeFirst();
      if (!t) throw noEncontrado('Tipo de permiso');
      await registrarEvento(trx, { tipo: 'TIPO_PERMISO_TRABAJO_ACTUALIZADO', usuarioId: u.id, entidad: 'tipo_permiso_trabajo', entidadId: id, observaciones: t.nombre, ip: req.ip });
      return t;
    });
  });

  // ----------------------------------------------------------------------------------------- Permisos
  const consulta = (u: UsuarioSesion) => db.selectFrom('permiso_trabajo as p').innerJoin('tipo_permiso_trabajo as t', 't.id', 'p.tipo_id')
    .innerJoin('usuario as s', 's.id', 'p.solicitado_por').leftJoin('usuario as a', 'a.id', 'p.autorizado_por').leftJoin('maquina as m', 'm.id', 'p.maquina_id')
    .leftJoin('solicitud_mantenimiento as sm', 'sm.id', 'p.solicitud_id').leftJoin('orden_trabajo as o', 'o.id', 'p.orden_id')
    .select(['p.id', 'p.codigo', 'p.estado', 'p.tipo_id', 't.nombre as tipo', 't.exige_loto', 'p.maquina_id', 'm.nombre as maquina', 'p.solicitud_id', 'sm.codigo as solicitud_codigo',
      'p.orden_id', 'o.codigo as orden_codigo', 'p.descripcion', 'p.ubicacion', 'p.inicio_previsto', 'p.fin_previsto', 'p.solicitado_por', 'p.solicitado_en',
      'p.autorizado_en', 'p.autorizado_hasta', 'p.cerrado_en',
      sql<string>`s.nombres || ' ' || s.apellidos`.as('solicitante'), sql<string | null>`a.nombres || ' ' || a.apellidos`.as('autorizado_por_nombre'),
      sql<boolean>`(p.estado = 'AUTORIZADO' AND p.autorizado_hasta <= clock_timestamp())`.as('vencido')])
    .where((eb) => eb.or([eb('p.maquina_id', 'is', null), eb('p.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id'))]));

  app.get('/permisos-trabajo', { preHandler: ver }, async (req) => {
    const u = req.usuario!;
    const f = z.object({ estado: z.enum(ESTADOS_PT).optional(), abiertos: z.coerce.boolean().optional(), solicitud_id: z.string().uuid().optional(),
      orden_id: z.string().uuid().optional() }).parse(req.query);
    let q = consulta(u);
    if (f.estado) q = q.where('p.estado', '=', f.estado);
    if (f.abiertos) q = q.where('p.estado', 'in', [...ABIERTOS]);
    if (f.solicitud_id) q = q.where('p.solicitud_id', '=', f.solicitud_id);
    if (f.orden_id) q = q.where('p.orden_id', '=', f.orden_id);
    return q.orderBy(sql`CASE p.estado WHEN 'SOLICITADO' THEN 0 WHEN 'CORRECCION' THEN 1 WHEN 'AUTORIZADO' THEN 2 ELSE 3 END`).orderBy('p.solicitado_en', 'desc').limit(300).execute();
  });

  app.get('/permisos-trabajo/:id', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const p = await consulta(u).where('p.id', '=', id)
      .select(['p.requisitos', 'p.correccion_motivo', 'p.correccion_en', 'p.observaciones_prevencion', 'p.rechazado_en', 'p.motivo_rechazo', 'p.observaciones_cierre',
        't.documentos as documentos_exigidos', 't.vigencia_horas', 'p.autorizado_por', 't.formato', 't.nota', 't.examen_trabajador', 't.declaracion_trabajador',
        't.mediciones_atmosfera', 't.vigilancia_minutos', 't.firmas as firmas_formato', 't.cierre_preguntas', 'p.n_apts', 'p.departamento_solicitante', 'p.personal',
        'p.empresa_contratista', 'p.otra_medida', 'p.termino_faena', 'p.vigilancia_inicio', 'p.vigilancia_termino', 'p.cierre_respuestas', 'p.cerrado_por',
        sql<string | null>`(SELECT x.nombres || ' ' || x.apellidos FROM usuario x WHERE x.id = p.rechazado_por)`.as('rechazado_por_nombre'),
        sql<string | null>`(SELECT x.nombres || ' ' || x.apellidos FROM usuario x WHERE x.id = p.correccion_por)`.as('correccion_por_nombre'),
        sql<string | null>`(SELECT x.nombres || ' ' || x.apellidos FROM usuario x WHERE x.id = p.cerrado_por)`.as('cerrado_por_nombre')])
      .executeTakeFirst();
    if (!p) throw noEncontrado('Permiso de trabajo');
    const [archivos, equipo, eventos, loto, firmas, mediciones] = await Promise.all([
      db.selectFrom('permiso_trabajo_archivo as pa').innerJoin('archivo as a', 'a.id', 'pa.archivo_id').innerJoin('usuario as x', 'x.id', 'pa.agregado_por')
        .select(['pa.archivo_id', 'pa.descripcion', 'a.nombre_original', 'pa.agregado_en', sql<string>`x.nombres || ' ' || x.apellidos`.as('agregado_por')])
        .where('pa.permiso_trabajo_id', '=', id).orderBy('pa.agregado_en').execute(),
      db.selectFrom('permiso_trabajo_trabajador as w').innerJoin('usuario as x', 'x.id', 'w.usuario_id').leftJoin('puesto_trabajo as pt', 'pt.id', 'x.puesto_trabajo_id')
        .select(['x.id', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre'), 'pt.nombre as cargo', 'w.examen', 'w.firmado_en', 'w.declaracion_aceptada'])
        .where('w.permiso_trabajo_id', '=', id).orderBy('x.apellidos').execute(),
      db.selectFrom('evento as e').leftJoin('usuario as x', 'x.id', 'e.usuario_id')
        .select(['e.id', 'e.tipo', 'e.ocurrido_en', 'e.observaciones', sql<string | null>`x.nombres || ' ' || x.apellidos`.as('usuario')])
        .where('e.entidad', '=', 'permiso_trabajo').where('e.entidad_id', '=', id).orderBy('e.ocurrido_en').execute(),
      db.selectFrom('permiso_loto').select(['id', 'codigo', 'firmado_en']).where('retiro_declarado_en', 'is', null)
        .where((eb) => p.solicitud_id ? eb('solicitud_id', '=', p.solicitud_id) : p.orden_id ? eb('id', '=', sql<string>`sigi_permiso_activo_orden(${p.orden_id}::uuid)`) : eb.val(false))
        .executeTakeFirst(),
      db.selectFrom('permiso_trabajo_firma as f').innerJoin('usuario as x', 'x.id', 'f.usuario_id')
        .select(['f.rol', 'f.usuario_id', 'f.firmado_en', 'f.observaciones', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre')])
        .where('f.permiso_trabajo_id', '=', id).where('f.anulada_en', 'is', null).orderBy('f.firmado_en').execute(),
      db.selectFrom('permiso_trabajo_medicion as m').innerJoin('usuario as x', 'x.id', 'm.registrado_por')
        .select(['m.id', 'm.medido_en', 'm.o2', 'm.lie', 'm.co', 'm.h2s', 'm.otro', 'm.dentro_limites', sql<string>`x.nombres || ' ' || x.apellidos`.as('registrado_por')])
        .where('m.permiso_trabajo_id', '=', id).orderBy('m.medido_en').execute(),
    ]);
    const participa = p.solicitado_por === u.id || equipo.some((e) => e.id === u.id);
    const yoTrabajador = equipo.find((e) => e.id === u.id);
    const puedeRol = (rol: string) => rol === 'SOLICITANTE' ? p.solicitado_por === u.id
      : rol === 'SUPERVISOR' ? u.permisos.has('permiso_trabajo.firmar_supervisor') : u.permisos.has('supervision.panel');
    const abierto = (ABIERTOS as readonly string[]).includes(p.estado);
    return {
      ...p, archivos, trabajadores: equipo, eventos, loto: loto ?? null, firmas, mediciones, limites_atmosfera: LIMITES_ATMOSFERA,
      faltantes_autorizacion: p.estado === 'SOLICITADO' ? await faltantesFormato(db as unknown as Trx, p) : [],
      yo: {
        puede_firmar_trabajador: !!yoTrabajador && !yoTrabajador.firmado_en && (p.estado === 'SOLICITADO' || p.estado === 'CORRECCION'),
        firmas_posibles: p.estado === 'SOLICITADO' ? p.firmas_formato.filter((f) => puedeRol(f.rol) && !firmas.some((x) => x.rol === f.rol)).map((f) => f.rol) : [],
        puede_medir: p.mediciones_atmosfera && abierto && (participa || u.permisos.has('permiso_trabajo.aprobar')),
        puede_corregir: abierto && p.estado !== 'AUTORIZADO' && p.solicitado_por === u.id,
        puede_decidir: p.estado === 'SOLICITADO' && u.permisos.has('permiso_trabajo.aprobar') && !participa,
        puede_cerrar: p.estado === 'AUTORIZADO' && (participa || u.permisos.has('permiso_trabajo.aprobar')),
        puede_anular: (p.estado === 'SOLICITADO' || p.estado === 'CORRECCION') && (p.solicitado_por === u.id || u.permisos.has('permiso_trabajo.aprobar')),
      },
    };
  });

  app.post('/permisos-trabajo', { preHandler: solicitar }, async (req, reply) => {
    const u = req.usuario!; const d = esquemaPermisoTrabajo.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').selectAll().where('id', '=', d.tipo_id).where('activo', '=', true).executeTakeFirst();
      if (!tipo) throw new ErrorSigi(400, 'VALIDACION', 'Tipo de permiso inválido o inactivo', { campos: { tipo_id: 'Tipo inválido' } });
      let maquinaId = d.maquina_id ?? null;
      if (d.solicitud_id) {
        const s = await trx.selectFrom('solicitud_mantenimiento').select(['maquina_id', 'cerrada_en', 'estado']).where('id', '=', d.solicitud_id).executeTakeFirst();
        if (!s || s.cerrada_en || ['REPARACION_TERMINADA', 'PENDIENTE_PUESTA_EN_MARCHA', 'MAQUINA_OPERATIVA'].includes(s.estado)) {
          throw new ErrorSigi(400, 'VALIDACION', 'La falla no existe o su reparación ya terminó', { campos: { solicitud_id: 'Falla inválida' } });
        }
        maquinaId = s.maquina_id;
      }
      if (d.orden_id) {
        const o = await trx.selectFrom('orden_trabajo').select(['maquina_id', 'estado', 'requiere_loto']).where('id', '=', d.orden_id).forUpdate().executeTakeFirst();
        if (!o || !['PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION'].includes(o.estado)) throw new ErrorSigi(400, 'VALIDACION', 'La orden no existe o ya está cerrada', { campos: { orden_id: 'Orden inválida' } });
        maquinaId = o.maquina_id;
        if (tipo.exige_loto && !o.requiere_loto) {
          if (o.estado !== 'PROGRAMADA') throw new ErrorSigi(409, 'ESTADO', 'Este tipo de permiso exige LOTO y la orden ya comenzó sin LOTO');
          await trx.updateTable('orden_trabajo').set({ requiere_loto: true }).where('id', '=', d.orden_id).execute();
        }
      }
      if (maquinaId && !(await consultaMaquinas(trx as unknown as Db, u).where('m.id', '=', maquinaId).executeTakeFirst())) throw noEncontrado('Máquina');
      const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('PTR') AS c`.execute(trx)).rows[0]!.c;
      const p = await trx.insertInto('permiso_trabajo').values({
        codigo, tipo_id: tipo.id, maquina_id: maquinaId, solicitud_id: d.solicitud_id ?? null, orden_id: d.orden_id ?? null, descripcion: d.descripcion,
        ubicacion: d.ubicacion ?? null, inicio_previsto: d.inicio_previsto, fin_previsto: d.fin_previsto,
        requisitos: JSON.stringify(requisitosDelTipo(tipo, d.requisitos)), solicitado_por: u.id, ...encabezado(d),
      }).returningAll().executeTakeFirstOrThrow();
      await agregarDetalle(trx, u, p.id, maquinaId, d);
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_SOLICITADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: p.id, maquinaId, solicitudId: p.solicitud_id,
        observaciones: `${tipo.nombre}: ${d.descripcion}`, datos: { orden: p.orden_id }, ip: req.ip });
      const prev = await aprobadoresPermisoTrabajo(trx, maquinaId);
      await avisar(trx, p, `Permiso de trabajo por autorizar · ${tipo.nombre}`, `${nombre(u)} solicitó un permiso de ${tipo.nombre.toLowerCase()}: ${d.descripcion}. Revise la documentación y las condiciones para autorizar.`,
        prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })), 'ALTA', u.id);
      return p;
    });
    return reply.status(201).send(r);
  });

  /** El solicitante corrige (o completa) el permiso; vuelve a quedar solicitado para la revisión de prevención. */
  app.put('/permisos-trabajo/:id', { preHandler: solicitar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCorregirPermisoTrabajo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.solicitado_por !== u.id) throw new ErrorSigi(403, 'NO_SOLICITANTE', 'Solo quien solicitó el permiso lo corrige');
      if (p.estado !== 'SOLICITADO' && p.estado !== 'CORRECCION') throw new ErrorSigi(409, 'ESTADO', 'Solo se corrige un permiso solicitado o devuelto para corrección');
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').selectAll().where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      const act = await trx.updateTable('permiso_trabajo').set({ descripcion: d.descripcion, ubicacion: d.ubicacion ?? null, inicio_previsto: d.inicio_previsto,
        fin_previsto: d.fin_previsto, requisitos: JSON.stringify(requisitosDelTipo(tipo, d.requisitos)), estado: 'SOLICITADO', ...encabezado(d) })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await agregarDetalle(trx, u, id, p.maquina_id, d);
      // Se firma lo que se corrigió: las firmas de autorización anteriores quedan sin efecto (y en el historial).
      await trx.updateTable('permiso_trabajo_firma').set({ anulada_en: sql`clock_timestamp()` as never, anulada_motivo: 'Permiso corregido por el solicitante' })
        .where('permiso_trabajo_id', '=', id).where('anulada_en', 'is', null).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_CORREGIDO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, ip: req.ip });
      if (p.estado === 'CORRECCION') {
        const dest = p.correccion_por ? [p.correccion_por] : await aprobadoresPermisoTrabajo(trx, p.maquina_id);
        await avisar(trx, p, 'Permiso de trabajo corregido', `${nombre(u)} corrigió el permiso. Revíselo para autorizar.`, dest.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })), 'ALTA', u.id);
      }
      return act;
    });
  });

  /** Autorización de prevención: firma electrónica (clave o PIN), fecha y hora del servidor y vigencia. */
  app.post('/permisos-trabajo/:id/autorizar', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaAutorizarPermisoTrabajo.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', p.estado === 'CORRECCION' ? 'El permiso espera la corrección del solicitante' : 'El permiso no está pendiente de autorización');
      if (p.solicitado_por === u.id || (await trabajadores(trx, id)).includes(u.id)) throw new ErrorSigi(409, 'FIRMA_PROPIA', 'Quien solicita o trabaja bajo el permiso no lo autoriza');
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').selectAll().where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      // Trabajo de contratista con LOTO: primero los candados de bloqueo de los técnicos de turno, después la autorización (v0.16.0).
      if (p.orden_id) {
        const o = await trx.selectFrom('orden_trabajo').select(['tipo', 'requiere_loto']).where('id', '=', p.orden_id).executeTakeFirstOrThrow();
        if (o.tipo === 'CONTRATISTA' && (o.requiere_loto || tipo.exige_loto)) {
          const l = await trx.selectFrom('permiso_loto').select('terminado_en').where('id', '=', sql<string>`sigi_permiso_activo_orden(${p.orden_id}::uuid)`).executeTakeFirst();
          if (!l?.terminado_en) throw new ErrorSigi(409, 'BLOQUEOS_PENDIENTES', 'Primero los técnicos de turno instalan los bloqueos LOTO; revíselos en terreno y luego autorice');
        }
      }
      const faltan = p.requisitos.filter((r) => !r.cumple).map((r) => r.requisito);
      if (faltan.length) throw new ErrorSigi(409, 'REQUISITOS', `Hay medidas de control sin responder: ${faltan.join('; ')}. Pida la corrección al solicitante.`);
      const formato = await faltantesFormato(trx, p, u.id);
      if (formato.length) throw new ErrorSigi(409, 'FORMATO_INCOMPLETO', `Antes de autorizar falta: ${formato.join('; ')}.`);
      const horas = Math.min(d.vigencia_horas ?? tipo.vigencia_horas, tipo.vigencia_horas);
      // Una sola lectura del reloj: con dos clock_timestamp() el término quedaba microsegundos sobre el máximo del tipo y el trigger lo rechazaba.
      const ahora = (await sql<{ t: Date }>`SELECT clock_timestamp() AS t`.execute(trx)).rows[0]!.t;
      const act = await trx.updateTable('permiso_trabajo').set({ estado: 'AUTORIZADO', autorizado_por: u.id, autorizado_en: ahora,
        autorizado_hasta: new Date(ahora.getTime() + horas * 3_600_000), observaciones_prevencion: d.observaciones ?? null })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_AUTORIZADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: d.observaciones ?? null, datos: { vigencia_horas: horas, metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      await avisar(trx, p, 'Permiso de trabajo autorizado', `${nombre(u)} autorizó el permiso por ${horas} h.${d.observaciones ? ` ${d.observaciones}` : ''}`, await alEquipo(trx, p), 'MEDIA', u.id);
      return act;
    });
  });

  app.post('/permisos-trabajo/:id/correccion', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', 'El permiso no está pendiente de revisión');
      await trx.updateTable('permiso_trabajo').set({ estado: 'CORRECCION', correccion_motivo: motivo, correccion_por: u.id, correccion_en: sql`clock_timestamp()` as never })
        .where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_CORRECCION', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, observaciones: motivo, ip: req.ip });
      await avisar(trx, p, 'Corregir permiso de trabajo', `${nombre(u)} pidió corregir el permiso: ${motivo}`, await alEquipo(trx, p), 'ALTA', u.id);
      return { ok: true };
    });
  });

  app.post('/permisos-trabajo/:id/rechazar', { preHandler: aprobar }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', 'El permiso no está pendiente de revisión');
      await trx.updateTable('permiso_trabajo').set({ estado: 'RECHAZADO', rechazado_por: u.id, rechazado_en: sql`clock_timestamp()` as never, motivo_rechazo: motivo })
        .where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_RECHAZADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, observaciones: motivo, ip: req.ip });
      await avisar(trx, p, 'Permiso de trabajo rechazado', `${nombre(u)} rechazó el permiso: ${motivo}`, await alEquipo(trx, p), 'ALTA', u.id);
      return { ok: true };
    });
  });

  /** Cierre con firma: el trabajo terminó y el área quedó normalizada. */
  app.post('/permisos-trabajo/:id/cerrar', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCerrarPermisoTrabajo.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'AUTORIZADO') throw new ErrorSigi(409, 'ESTADO', 'Solo se cierra un permiso autorizado');
      const participa = p.solicitado_por === u.id || (await trabajadores(trx, id)).includes(u.id);
      if (!participa && !u.permisos.has('permiso_trabajo.aprobar')) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Cierra el permiso quien lo solicitó, quien trabaja bajo él o prevención');
      // Verificación final del formato: todas las preguntas del tipo respondidas; un incidente se informa en las observaciones.
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').select(['cierre_preguntas', 'vigilancia_minutos']).where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      const mapa = new Map(d.cierre_respuestas.map((r) => [r.pregunta, r.respuesta]));
      const sinResponder = tipo.cierre_preguntas.filter((q) => !mapa.has(q));
      if (sinResponder.length) throw new ErrorSigi(400, 'VALIDACION', `Responda la verificación final: ${sinResponder.join('; ')}`, { campos: { cierre_respuestas: 'Responda todas las preguntas' } });
      const respuestas = tipo.cierre_preguntas.map((pregunta) => ({ pregunta, respuesta: mapa.get(pregunta)! }));
      if (respuestas.some((r) => r.respuesta === 'NO') && !d.observaciones) {
        throw new ErrorSigi(400, 'VALIDACION', 'Hay una respuesta NO en la verificación final: informe lo ocurrido en las observaciones', { campos: { observaciones: 'Informe lo ocurrido' } });
      }
      const ahora = Date.now();
      if (tipo.vigilancia_minutos) {
        if (!d.vigilancia_inicio || !d.vigilancia_termino) throw new ErrorSigi(400, 'VALIDACION', 'Registre el inicio y el término de la vigilancia contra incendio', { campos: { vigilancia_inicio: 'Obligatorio' } });
        if (d.vigilancia_termino.getTime() > ahora + 60_000) throw new ErrorSigi(400, 'VALIDACION', 'El término de la vigilancia no puede ser futuro', { campos: { vigilancia_termino: 'Hora futura' } });
        const desde = d.termino_faena ?? d.vigilancia_inicio;
        if (d.vigilancia_termino.getTime() - Math.max(desde.getTime(), d.vigilancia_inicio.getTime()) < tipo.vigilancia_minutos * 60_000) {
          throw new ErrorSigi(409, 'VIGILANCIA', `La vigilancia posterior al trabajo debe durar al menos ${tipo.vigilancia_minutos} minutos desde el término de la faena`);
        }
      }
      if (d.termino_faena && d.termino_faena.getTime() > ahora + 60_000) throw new ErrorSigi(400, 'VALIDACION', 'La hora de término de la faena no puede ser futura', { campos: { termino_faena: 'Hora futura' } });
      await trx.updateTable('permiso_trabajo').set({ estado: 'CERRADO', cerrado_por: u.id, cerrado_en: sql`clock_timestamp()` as never, observaciones_cierre: d.observaciones ?? null,
        cierre_respuestas: JSON.stringify(respuestas), termino_faena: d.termino_faena ?? null, vigilancia_inicio: d.vigilancia_inicio ?? null, vigilancia_termino: d.vigilancia_termino ?? null })
        .where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_CERRADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: d.observaciones ?? null, datos: { metodo: d.credencial.pin ? 'pin' : 'password' }, ip: req.ip });
      const dest = [...await alEquipo(trx, p), ...(p.autorizado_por ? [{ usuarioId: p.autorizado_por, motivo: 'PREVENCION' as const }] : [])];
      const incidente = respuestas.some((r) => r.respuesta === 'NO');
      await avisar(trx, p, incidente ? 'Permiso de trabajo cerrado con novedad' : 'Permiso de trabajo cerrado',
        incidente ? `${nombre(u)} cerró el permiso informando una novedad: ${d.observaciones}` : `${nombre(u)} cerró el permiso: trabajo terminado y área normalizada.`,
        dest, incidente ? 'ALTA' : 'BAJA', u.id);
      return { ok: true };
    });
  });

  /** Firma de autorización de un rol del formato (supervisor solicitante, supervisor CHIMOLSA, encargado del área). */
  app.post('/permisos-trabajo/:id/firmar', { preHandler: ver }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaFirmaPermisoTrabajo.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO') throw new ErrorSigi(409, 'ESTADO', 'Solo se firma un permiso solicitado (si fue devuelto, espere la corrección)');
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').select(['firmas']).where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      const f = tipo.firmas.find((x) => x.rol === d.rol);
      if (!f) throw new ErrorSigi(400, 'VALIDACION', 'El formato de este permiso no pide esa firma', { campos: { rol: 'Firma no requerida' } });
      if (d.rol === 'SOLICITANTE' && p.solicitado_por !== u.id) throw new ErrorSigi(403, 'NO_SOLICITANTE', `Firma como "${f.etiqueta}" quien solicitó el permiso`);
      if (d.rol === 'SUPERVISOR' && !u.permisos.has('permiso_trabajo.firmar_supervisor')) throw new ErrorSigi(403, 'SIN_PERMISO', `Firma como "${f.etiqueta}" un supervisor eléctrico o mecánico`);
      if (d.rol === 'ENCARGADO_AREA' && !u.permisos.has('supervision.panel')) throw new ErrorSigi(403, 'SIN_PERMISO', `Firma como "${f.etiqueta}" un supervisor del área`);
      if (await trx.selectFrom('permiso_trabajo_firma').select('id').where('permiso_trabajo_id', '=', id).where('rol', '=', d.rol).where('anulada_en', 'is', null).executeTakeFirst()) {
        throw new ErrorSigi(409, 'YA_FIRMADO', 'Esa firma ya está registrada');
      }
      const metodo = d.credencial.pin ? 'pin' as const : 'password' as const;
      const x = await trx.insertInto('permiso_trabajo_firma').values({ permiso_trabajo_id: id, rol: d.rol, usuario_id: u.id, metodo, observaciones: d.observaciones ?? null })
        .returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_FIRMADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: `${f.etiqueta}${d.observaciones ? `: ${d.observaciones}` : ''}`, datos: { rol: d.rol, metodo }, ip: req.ip });
      if (!(await faltantesFormato(trx, p)).length) {
        const prev = await aprobadoresPermisoTrabajo(trx, p.maquina_id);
        await avisar(trx, p, 'Permiso de trabajo listo para autorizar', `${nombre(u)} firmó como ${f.etiqueta.toLowerCase()}. El permiso tiene todas las firmas: falta la autorización de prevención.`,
          prev.map((y) => ({ usuarioId: y, motivo: 'PREVENCION' as const })), 'ALTA', u.id);
      }
      return x;
    });
    return reply.status(201).send(r);
  });

  /** Firma del trabajador que realizará el trabajo: conoce los riesgos y, si el tipo la tiene, acepta la declaración. */
  app.post('/permisos-trabajo/:id/firma-trabajador', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaFirmaTrabajadorPermiso.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO' && p.estado !== 'CORRECCION') throw new ErrorSigi(409, 'ESTADO', 'El permiso ya no se firma (está autorizado, cerrado o anulado)');
      const w = await trx.selectFrom('permiso_trabajo_trabajador').selectAll().where('permiso_trabajo_id', '=', id).where('usuario_id', '=', u.id).executeTakeFirst();
      if (!w) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Usted no figura entre las personas que realizarán este trabajo');
      if (w.firmado_en) throw new ErrorSigi(409, 'YA_FIRMADO', 'Ya firmó este permiso');
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').select(['declaracion_trabajador']).where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      if (tipo.declaracion_trabajador && !d.declaracion) throw new ErrorSigi(400, 'VALIDACION', `Acepte la declaración: ${tipo.declaracion_trabajador}`, { campos: { declaracion: 'Obligatoria' } });
      const metodo = d.credencial.pin ? 'pin' as const : 'password' as const;
      await trx.updateTable('permiso_trabajo_trabajador').set({ firmado_en: sql`clock_timestamp()` as never, firma_metodo: metodo, declaracion_aceptada: !!tipo.declaracion_trabajador && d.declaracion })
        .where('permiso_trabajo_id', '=', id).where('usuario_id', '=', u.id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_FIRMA_TRABAJADOR', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: tipo.declaracion_trabajador ? `Conoce los riesgos. ${tipo.declaracion_trabajador}` : 'Conoce los riesgos y medidas de control', datos: { metodo }, ip: req.ip });
      if (p.solicitud_id) await publicarAviso(trx, { t: 'solicitud', id: p.solicitud_id });
      if (p.orden_id) await publicarAviso(trx, { t: 'orden', id: p.orden_id });
      return { ok: true };
    });
  });

  /** Medición de atmósfera (espacio confinado): antes de autorizar y durante el trabajo. Fuera de límites avisa a todos. */
  app.post('/permisos-trabajo/:id/mediciones', { preHandler: ver }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaMedicionAtmosfera.parse(req.body);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (!(ABIERTOS as readonly string[]).includes(p.estado)) throw new ErrorSigi(409, 'ESTADO', 'El permiso está cerrado');
      const tipo = await trx.selectFrom('tipo_permiso_trabajo').select(['mediciones_atmosfera']).where('id', '=', p.tipo_id).executeTakeFirstOrThrow();
      if (!tipo.mediciones_atmosfera) throw new ErrorSigi(400, 'VALIDACION', 'Este tipo de permiso no lleva mediciones de atmósfera');
      const participa = p.solicitado_por === u.id || (await trabajadores(trx, id)).includes(u.id);
      if (!participa && !u.permisos.has('permiso_trabajo.aprobar')) throw new ErrorSigi(403, 'NO_PARTICIPA', 'Registra mediciones quien participa en el permiso o prevención');
      if (d.medido_en.getTime() > Date.now() + 60_000) throw new ErrorSigi(400, 'VALIDACION', 'La hora de la medición no puede ser futura', { campos: { medido_en: 'Hora futura' } });
      const m = await trx.insertInto('permiso_trabajo_medicion').values({ permiso_trabajo_id: id, medido_en: d.medido_en, o2: d.o2, lie: d.lie, co: d.co, h2s: d.h2s,
        otro: d.otro ?? null, registrado_por: u.id }).returningAll().executeTakeFirstOrThrow();
      const texto = `O2 ${d.o2} %, LIE ${d.lie} %, CO ${d.co} ppm, H2S ${d.h2s} ppm${d.otro ? `, ${d.otro}` : ''}`;
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_MEDICION', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: `${m.dentro_limites ? 'Dentro de límites' : 'FUERA DE LÍMITES'}: ${texto}`, ip: req.ip });
      if (!m.dentro_limites) {
        const prev = (p.autorizado_por ? [p.autorizado_por] : await aprobadoresPermisoTrabajo(trx, p.maquina_id)).map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const }));
        await avisar(trx, p, 'Atmósfera fuera de límites', `Medición de ${nombre(u)}: ${texto}. Límites: O2 18,5 a 23,5 %, 0 % LIE, CO 0 ppm, H2S 0 ppm.${p.estado === 'AUTORIZADO' ? ' Evacuar y no reingresar hasta normalizar.' : ''}`,
          [...await alEquipo(trx, p), ...prev], 'CRITICA');
      }
      return m;
    });
    return reply.status(201).send(r);
  });

  app.post('/permisos-trabajo/:id/anular', { preHandler: ver }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const { motivo } = esquemaMotivo.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoParaAccion(trx, u, id);
      if (p.estado !== 'SOLICITADO' && p.estado !== 'CORRECCION') throw new ErrorSigi(409, 'ESTADO', 'Solo se anula un permiso aún no autorizado');
      if (p.solicitado_por !== u.id && !u.permisos.has('permiso_trabajo.aprobar')) throw new ErrorSigi(403, 'NO_SOLICITANTE', 'Anula el permiso quien lo solicitó o prevención');
      await trx.updateTable('permiso_trabajo').set({ estado: 'ANULADO', cerrado_por: u.id, cerrado_en: sql`clock_timestamp()` as never, observaciones_cierre: motivo }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'PERMISO_TRABAJO_ANULADO', usuarioId: u.id, entidad: 'permiso_trabajo', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id, observaciones: motivo, ip: req.ip });
      if (p.solicitud_id) await publicarAviso(trx, { t: 'solicitud', id: p.solicitud_id });
      if (p.orden_id) await publicarAviso(trx, { t: 'orden', id: p.orden_id });
      return { ok: true };
    });
  });
};
