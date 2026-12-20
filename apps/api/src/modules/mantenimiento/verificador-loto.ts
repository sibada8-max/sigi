import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { esquemaCierreVerificadorLoto, esquemaEncabezadoLoto, esquemaFirmaVerificadorLoto, PREGUNTAS_CIERRE_LOTO, PREGUNTAS_METODOLOGIA_LOTO } from '@sigi/shared';
import { exigirPermiso, type UsuarioSesion } from '../../core/acceso';
import { verificarCredencial } from '../../core/credencial';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import type { RespuestaLoto } from '../../core/tipos-db';
import { consultaMaquinas } from '../activos/consultas';
import { publicarAviso } from '../notificaciones/servicio';
import { ordenesPermiso } from './candados';

const idParam = z.object({ id: z.string().uuid() });
const NOMBRES_FIRMA = { SUPERVISOR_TRABAJO: 'Supervisor de trabajo', SOLICITANTE_SERVICIO: 'Solicitante del servicio' } as const;

/** Datos del verificador que se guardan al declarar los bloqueos terminados (metodología obligatoria, encabezado opcional). */
export function datosVerificador(d: { metodologia: RespuestaLoto[]; area_solicitante?: string | null; empresa?: 'PLANTA' | 'EECC' | null },
  p: { area_solicitante?: string | null; empresa?: 'PLANTA' | 'EECC' | null }) {
  return { metodologia: JSON.stringify(d.metodologia), area_solicitante: d.area_solicitante ?? p.area_solicitante ?? null, empresa: d.empresa ?? p.empresa ?? null };
}

async function permisoVisible(trx: Trx | Db, u: UsuarioSesion, id: string, bloquear = false) {
  let q = trx.selectFrom('permiso_loto').selectAll().where('id', '=', id);
  if (bloquear) q = q.forUpdate();
  const p = await q.executeTakeFirst();
  if (!p || !(await consultaMaquinas(trx as Db, u, true).where('m.id', '=', p.maquina_id).executeTakeFirst())) throw noEncontrado('Permiso LOTO');
  return p;
}
type Permiso = Awaited<ReturnType<typeof permisoVisible>>;

async function aviso(trx: Trx, p: Permiso) {
  if (p.solicitud_id) await publicarAviso(trx, { t: 'solicitud', id: p.solicitud_id });
  for (const o of await ordenesPermiso(trx, p)) await publicarAviso(trx, { t: 'orden', id: o });
}

/**
 * Verificador operacional de aislamiento, bloqueo y etiquetado de energías peligrosas (formato de prevención V 0.2), armado con
 * lo que SIGI ya registra en el permiso LOTO: encabezado, I. energías, II. ejecutantes de bloqueos, III. metodología,
 * IV. trabajadores con su candado, V. autorización y VI. cierre.
 */
export async function verificadorLoto(db: Db, p: Permiso) {
  const ordenes = p.orden_id ? [p.orden_id] : p.solicitud_id ? [] : await ordenesPermiso(db, p);
  const ordenesQ = ordenes.length ? ordenes : ['00000000-0000-0000-0000-000000000000'];
  const [maquina, trabajo, puntos, candados, firmas, personas, porEspecialidad, terminoEvento, asignados] = await Promise.all([
    db.selectFrom('maquina as m').leftJoin('area as a', 'a.id', 'm.area_id').select(['m.codigo', 'm.nombre', 'a.nombre as area']).where('m.id', '=', p.maquina_id).executeTakeFirst(),
    p.solicitud_id
      ? db.selectFrom('solicitud_mantenimiento as s').innerJoin('usuario as x', 'x.id', 's.creada_por')
        .select(['s.codigo', 's.descripcion', sql<string>`x.nombres || ' ' || x.apellidos`.as('solicitante')]).where('s.id', '=', p.solicitud_id).executeTakeFirst()
      : db.selectFrom('orden_trabajo as o').leftJoin('usuario as x', 'x.id', 'o.creada_por')
        .select(['o.codigo', 'o.titulo as descripcion', sql<string | null>`x.nombres || ' ' || x.apellidos`.as('solicitante')])
        .where('o.id', 'in', ordenesQ).orderBy('o.codigo').execute(),
    db.selectFrom('loto_punto_bloqueo as b').innerJoin('punto_aislamiento as pa', 'pa.id', 'b.punto_id').innerJoin('usuario as x', 'x.id', 'b.registrado_por')
      .leftJoin('puesto_trabajo as pt', 'pt.id', 'x.puesto_trabajo_id').leftJoin('especialidad as e', 'e.id', 'x.especialidad_id')
      .select(['pa.codigo', 'pa.tipo_energia', 'pa.dispositivo', 'pa.ubicacion', 'b.candado', 'b.registrado_en', 'b.registrado_por',
        sql<string>`x.nombres || ' ' || x.apellidos`.as('ejecutante'), sql<string | null>`coalesce(pt.nombre, e.nombre)`.as('cargo')])
      .where('b.permiso_loto_id', '=', p.id).orderBy('pa.orden').orderBy('pa.codigo').execute(),
    db.selectFrom('loto_candado_personal as c').leftJoin('usuario as x', 'x.id', 'c.usuario_id')
      .leftJoin('trabajador_contratista as w', 'w.id', 'c.trabajador_contratista_id').leftJoin('empresa_contratista as ec', 'ec.id', 'w.empresa_id')
      .select(['c.candado', 'c.tipo', 'c.colocado_en', 'c.retirado_en', 'c.retiro_modo', 'c.usuario_id', 'c.trabajador_contratista_id',
        sql<string>`coalesce(x.nombres || ' ' || x.apellidos, w.nombres || ' ' || w.apellidos)`.as('nombre'), 'ec.razon_social as empresa'])
      .where('c.permiso_loto_id', '=', p.id).orderBy('c.colocado_en').execute(),
    db.selectFrom('loto_firma as f').innerJoin('usuario as x', 'x.id', 'f.usuario_id')
      .select(['f.rol', 'f.usuario_id', 'f.firmado_en', 'f.observaciones', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre')])
      .where('f.permiso_loto_id', '=', p.id).execute(),
    db.selectFrom('usuario').select(['id', sql<string>`nombres || ' ' || apellidos`.as('nombre')])
      .where('id', 'in', [p.iniciado_por, p.firmado_por, p.cierre_por, p.revisado_por, p.en_camino_por].filter((x): x is string => !!x)).execute(),
    // Técnicos de turno que registraron sus candados por especialidad (bloqueo pedido, v0.16.0).
    db.selectFrom('loto_bloqueo_especialidad as b').innerJoin('usuario as x', 'x.id', 'b.usuario_id')
      .leftJoin('puesto_trabajo as pt', 'pt.id', 'x.puesto_trabajo_id').leftJoin('especialidad as e', 'e.id', 'x.especialidad_id')
      .select(['b.usuario_id', 'b.candados', 'b.equipos', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre'), sql<string | null>`coalesce(pt.nombre, e.nombre)`.as('cargo')])
      .where('b.permiso_loto_id', '=', p.id).orderBy('b.registrado_en').execute(),
    // Quien declaró los bloqueos terminados (el técnico de turno que bloqueó).
    db.selectFrom('evento as ev').innerJoin('usuario as x', 'x.id', 'ev.usuario_id')
      .leftJoin('puesto_trabajo as pt', 'pt.id', 'x.puesto_trabajo_id').leftJoin('especialidad as e', 'e.id', 'x.especialidad_id')
      .select(['ev.usuario_id', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre'), sql<string | null>`coalesce(pt.nombre, e.nombre)`.as('cargo')])
      .where('ev.entidad', '=', 'permiso_loto').where('ev.entidad_id', '=', p.id).where('ev.tipo', '=', 'LOTO_BLOQUEOS_TERMINADOS')
      .orderBy('ev.ocurrido_en', 'desc').executeTakeFirst(),
    // IV. Quienes ejecutan la tarea: responsable y ejecutores de la orden, y el personal contratista del trabajo.
    Promise.all([
      db.selectFrom('orden_trabajo as o').innerJoin('usuario as x', 'x.id', 'o.responsable_id')
        .select(['x.id', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre')]).where('o.id', 'in', ordenesQ).where('o.tipo', '!=', 'CONTRATISTA').execute(),
      db.selectFrom('orden_ejecutor as oe').innerJoin('usuario as x', 'x.id', 'oe.usuario_id')
        .select(['x.id', sql<string>`x.nombres || ' ' || x.apellidos`.as('nombre')]).where('oe.orden_id', 'in', ordenesQ).execute(),
      db.selectFrom('trabajo_contratista as t').innerJoin('trabajo_contratista_trabajador as tw', 'tw.trabajo_id', 't.id')
        .innerJoin('trabajador_contratista as w', 'w.id', 'tw.trabajador_id').innerJoin('empresa_contratista as ec', 'ec.id', 'w.empresa_id')
        .select(['w.id', sql<string>`w.nombres || ' ' || w.apellidos`.as('nombre'), 'ec.razon_social as empresa']).where('t.orden_id', 'in', ordenesQ).where('t.estado', '!=', 'ANULADO').execute(),
    ]).then(([resp, ejec, ctr]) => {
      const vistos = new Set<string>();
      const planta = [...resp, ...ejec].filter((x) => !vistos.has(x.id) && !!vistos.add(x.id))
        .map((x) => ({ usuario_id: x.id as string | null, trabajador_contratista_id: null as string | null, nombre: x.nombre, empresa: null as string | null }));
      return [...planta, ...ctr.map((x) => ({ usuario_id: null as string | null, trabajador_contratista_id: x.id as string | null, nombre: x.nombre, empresa: x.empresa as string | null }))];
    }),
  ]);
  const persona = (id: string | null) => (id ? personas.find((x) => x.id === id)?.nombre ?? null : null);
  const trabajos = Array.isArray(trabajo) ? trabajo : trabajo ? [trabajo] : [];
  // II. Ejecutantes de los bloqueos: los técnicos de turno que bloquearon, con sus candados (no quien pidió el bloqueo).
  // Luis Sibada (2026-12-19): va el técnico de turno que ejecutó el bloqueo, no el supervisor.
  const ejecutantes = new Map<string, { nombre: string; cargo: string | null; candados: string[] }>();
  const agregar = (id: string, nombre: string, cargo: string | null, cand: string[]) => {
    const e = ejecutantes.get(id) ?? { nombre, cargo, candados: [] };
    for (const c of cand) if (c && !e.candados.includes(c)) e.candados.push(c);
    ejecutantes.set(id, e);
  };
  for (const x of puntos) agregar(x.registrado_por, x.ejecutante, x.cargo, [`${x.codigo}: ${x.candado}`]);
  for (const x of porEspecialidad) {
    agregar(x.usuario_id, x.nombre, x.cargo, x.equipos.length ? x.equipos.map((q) => `${q.equipo}: ${q.candado}`) : [x.candados]);
  }
  if (!ejecutantes.size && terminoEvento) agregar(terminoEvento.usuario_id!, terminoEvento.nombre, terminoEvento.cargo, p.candados ? [p.candados] : []);
  if (!ejecutantes.size && p.solicitud_id && p.terminado_en) {
    // Fallas antiguas sin evento: el técnico de turno que atendió es quien comenzó los bloqueos.
    agregar(p.iniciado_por, persona(p.iniciado_por) ?? '', null, p.candados ? [p.candados] : []);
  }
  // IV. Trabajadores que ejecutan la tarea, con su candado personal en las argollas de la caja (si ya lo pusieron).
  const personales = candados.filter((c) => c.tipo === 'PERSONAL');
  const usados = new Set<(typeof personales)[number]>();
  const trabajadores = asignados.map((a) => {
    const c = personales.filter((k) => (a.usuario_id && k.usuario_id === a.usuario_id) || (a.trabajador_contratista_id && k.trabajador_contratista_id === a.trabajador_contratista_id));
    c.forEach((k) => usados.add(k));
    const k = c.find((x) => !x.retirado_en) ?? c[c.length - 1];
    return { nombre: a.nombre, empresa: a.empresa, candado: k?.candado ?? null, colocado_en: k?.colocado_en ?? null, retirado_en: k?.retirado_en ?? null, retiro_modo: k?.retiro_modo ?? null };
  });
  for (const k of personales) {
    if (!usados.has(k)) trabajadores.push({ nombre: k.nombre, empresa: k.empresa, candado: k.candado, colocado_en: k.colocado_en, retirado_en: k.retirado_en, retiro_modo: k.retiro_modo });
  }
  // V. Supervisor: el de su candado o firma; si no, el supervisor que pidió el bloqueo del trabajo desde la carta o la orden.
  const pidio = p.orden_id || p.grupal ? persona(p.iniciado_por) : null;
  const pidioEsTecnico = ejecutantes.has(p.iniciado_por);
  const energias = new Map<string, string[]>();
  for (const x of puntos) energias.set(x.tipo_energia, [...(energias.get(x.tipo_energia) ?? []), x.codigo]);
  const supCandado = candados.find((c) => c.tipo === 'SUPERVISOR');
  const firma = (rol: keyof typeof NOMBRES_FIRMA) => firmas.find((f) => f.rol === rol) ?? null;
  return {
    id: p.id, codigo: p.codigo, version: 'V 0.2',
    encabezado: {
      equipo: maquina ? `${maquina.codigo} · ${maquina.nombre}` : null, fecha: p.iniciado_en, area_solicitante: p.area_solicitante ?? maquina?.area ?? null,
      empresa: p.empresa, supervisor: supCandado?.nombre ?? firma('SUPERVISOR_TRABAJO')?.nombre ?? (pidioEsTecnico ? null : pidio),
      trabajo: trabajos.map((t) => `${t.codigo}: ${t.descripcion ?? ''}`).join(' · ') || null, grupal: p.grupal,
    },
    energias: [...energias.entries()].map(([tipo, tags]) => ({ tipo, tags })),
    candados_declarados: p.candados,
    ejecutantes: [...ejecutantes.values()],
    puntos: puntos.map(({ registrado_por: _r, ...x }) => x),
    metodologia: PREGUNTAS_METODOLOGIA_LOTO.map((pregunta, i) => {
      const r = p.metodologia?.find((x) => x.n === i + 1);
      return { n: i + 1, pregunta, respuesta: r?.respuesta ?? null, observacion: r?.observacion ?? null };
    }),
    trabajadores,
    autorizacion: {
      supervisor_trabajo: { firma: firma('SUPERVISOR_TRABAJO'), nombre: supCandado?.nombre ?? firma('SUPERVISOR_TRABAJO')?.nombre ?? (pidioEsTecnico ? null : pidio), candado: supCandado ? { nombre: supCandado.nombre, candado: supCandado.candado, colocado_en: supCandado.colocado_en } : null },
      solicitante_servicio: { firma: firma('SOLICITANTE_SERVICIO'), solicitante: trabajos[0]?.solicitante ?? null },
      prevencion: p.firmado_en ? { nombre: persona(p.firmado_por), firmado_en: p.firmado_en, modo: p.modo, observaciones: p.observaciones_prevencion,
        revisado_por: persona(p.revisado_por), revision_resultado: p.revision_resultado } : null,
      prevencion_en_camino: !p.firmado_en ? persona(p.en_camino_por) : null,
      bloqueos_por: persona(p.iniciado_por),
    },
    cierre: {
      preguntas: PREGUNTAS_CIERRE_LOTO.map((pregunta, i) => {
        if (i === 0) {
          const todos = !!p.retiro_declarado_en && candados.every((c) => c.retirado_en);
          return { n: 1, pregunta, respuesta: p.retiro_declarado_en ? (todos ? 'SI' : 'NO') : null, informacion: candados.some((c) => c.retiro_modo === 'EXCEPCIONAL') ? 'Hubo retiro excepcional' : null };
        }
        const r = p.cierre_respuestas?.find((x) => x.n === i + 1);
        return { n: i + 1, pregunta, respuesta: r?.respuesta ?? null, informacion: r?.informacion ?? null };
      }),
      responsable: persona(p.cierre_por), cerrado_en: p.cierre_en, observaciones: p.cierre_observaciones, retiro_declarado_en: p.retiro_declarado_en,
    },
  };
}

export const rutasVerificadorLoto: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const verLoto = exigirPermiso('loto.ver', 'loto.autorizar', 'loto.ejecutar', 'solicitud.atender', 'orden.ejecutar', 'supervision.panel');
  const cierra = (u: UsuarioSesion) => ['loto.ejecutar', 'loto.autorizar', 'loto.candado_supervisor'].some((x) => u.permisos.has(x as never));

  app.get('/loto/:id/verificador', { preHandler: verLoto }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params);
    const p = await permisoVisible(db, u, id);
    const v = await verificadorLoto(db, p);
    const firmado = (rol: string) => v.autorizacion[rol === 'SUPERVISOR_TRABAJO' ? 'supervisor_trabajo' : 'solicitante_servicio'].firma;
    const puedeFirmar = (rol: 'SUPERVISOR_TRABAJO' | 'SOLICITANTE_SERVICIO') => !p.cierre_en && !firmado(rol) && p.firmado_por !== u.id
      && (rol === 'SUPERVISOR_TRABAJO' ? u.permisos.has('permiso_trabajo.firmar_supervisor') || u.permisos.has('loto.candado_supervisor') : u.permisos.has('supervision.panel') || u.permisos.has('falla.registrar'));
    return {
      ...v,
      yo: {
        puede_editar_encabezado: !p.cierre_en && (u.permisos.has('loto.ejecutar') || u.permisos.has('loto.autorizar')),
        firmas_posibles: (['SUPERVISOR_TRABAJO', 'SOLICITANTE_SERVICIO'] as const).filter(puedeFirmar),
        puede_cerrar: !!p.retiro_declarado_en && !p.cierre_en && cierra(u),
      },
    };
  });

  /** Verificadores con el bloqueo ya retirado y el cierre (sección VI) sin registrar. */
  app.get('/loto/verificadores/por-cerrar', { preHandler: verLoto }, async (req) => {
    const u = req.usuario!;
    return db.selectFrom('permiso_loto as p').innerJoin('maquina as m', 'm.id', 'p.maquina_id')
      .select(['p.id', 'p.codigo', 'p.retiro_declarado_en', 'm.nombre as maquina'])
      .where('p.retiro_declarado_en', 'is not', null).where('p.cierre_en', 'is', null).where('p.metodologia', 'is not', null)
      .where('p.maquina_id', 'in', consultaMaquinas(db, u, true).clearSelect().select('m.id'))
      .orderBy('p.retiro_declarado_en', 'desc').limit(100).execute();
  });

  app.put('/loto/:id/encabezado', { preHandler: exigirPermiso('loto.ejecutar', 'loto.autorizar') }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaEncabezadoLoto.parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      if (p.cierre_en) throw new ErrorSigi(409, 'ESTADO', 'El verificador ya está cerrado');
      await trx.updateTable('permiso_loto').set({ area_solicitante: d.area_solicitante ?? null, empresa: d.empresa ?? null }).where('id', '=', id).execute();
      await registrarEvento(trx, { tipo: 'LOTO_ENCABEZADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: `Área solicitante: ${d.area_solicitante ?? '—'}. Empresa: ${d.empresa === 'EECC' ? 'EE.CC.' : d.empresa === 'PLANTA' ? 'Planta' : '—'}`, ip: req.ip });
      return { ok: true };
    });
  });

  /** V. Autorización: firma del supervisor de trabajo o del solicitante del servicio (prevención firma el permiso LOTO). */
  app.post('/loto/:id/firmas', { preHandler: verLoto }, async (req, reply) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaFirmaVerificadorLoto.parse(req.body);
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    const r = await enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      if (p.cierre_en) throw new ErrorSigi(409, 'ESTADO', 'El verificador ya está cerrado');
      if (p.firmado_por === u.id) throw new ErrorSigi(409, 'FIRMA_PROPIA', 'Quien firmó como prevención no firma otro rol del verificador');
      if (d.rol === 'SUPERVISOR_TRABAJO' && !u.permisos.has('permiso_trabajo.firmar_supervisor') && !u.permisos.has('loto.candado_supervisor')) {
        throw new ErrorSigi(403, 'SIN_PERMISO', 'Firma como supervisor de trabajo un supervisor eléctrico o mecánico');
      }
      if (d.rol === 'SOLICITANTE_SERVICIO' && !u.permisos.has('supervision.panel') && !u.permisos.has('falla.registrar')) {
        throw new ErrorSigi(403, 'SIN_PERMISO', 'Firma como solicitante del servicio el área de producción que pidió el trabajo');
      }
      if (await trx.selectFrom('loto_firma').select('rol').where('permiso_loto_id', '=', id).where('rol', '=', d.rol).executeTakeFirst()) {
        throw new ErrorSigi(409, 'YA_FIRMADO', 'Esa firma ya está registrada');
      }
      const metodo = d.credencial.pin ? 'pin' as const : 'password' as const;
      const f = await trx.insertInto('loto_firma').values({ permiso_loto_id: id, rol: d.rol, usuario_id: u.id, metodo, observaciones: d.observaciones ?? null }).returningAll().executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'LOTO_VERIFICADOR_FIRMADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: `${NOMBRES_FIRMA[d.rol]}${d.observaciones ? `: ${d.observaciones}` : ''}`, datos: { rol: d.rol, metodo }, ip: req.ip });
      await aviso(trx, p);
      return f;
    });
    return reply.status(201).send(r);
  });

  /** VI. Cierre del verificador: después del retiro de todos los candados, con responsable, fecha, hora y firma. */
  app.post('/loto/:id/cierre', { preHandler: verLoto }, async (req) => {
    const u = req.usuario!; const { id } = idParam.parse(req.params); const d = esquemaCierreVerificadorLoto.parse(req.body);
    if (!cierra(u)) throw new ErrorSigi(403, 'SIN_PERMISO', 'Cierra el verificador el técnico que bloqueó, un supervisor de especialidad o prevención');
    await verificarCredencial(db, config, u.id, d.credencial, req.ip);
    return enTransaccion(db, u.id, async (trx) => {
      const p = await permisoVisible(trx, u, id, true);
      if (!p.retiro_declarado_en) throw new ErrorSigi(409, 'ESTADO', 'El verificador se cierra cuando todos retiraron sus candados y el bloqueo se retiró');
      if (p.cierre_en) throw new ErrorSigi(409, 'YA_CERRADO', 'El verificador ya está cerrado');
      const respuestas = [...d.respuestas].sort((a, b) => a.n - b.n).map((x) => ({ n: x.n, respuesta: x.respuesta, informacion: x.informacion ?? null }));
      const metodo = d.credencial.pin ? 'pin' as const : 'password' as const;
      await trx.updateTable('permiso_loto').set({ cierre_respuestas: JSON.stringify(respuestas), cierre_por: u.id, cierre_en: sql`clock_timestamp()` as never,
        cierre_metodo: metodo, cierre_observaciones: d.observaciones ?? null }).where('id', '=', id).execute();
      const novedad = respuestas.some((x) => x.respuesta === 'NO');
      await registrarEvento(trx, { tipo: 'LOTO_VERIFICADOR_CERRADO', usuarioId: u.id, entidad: 'permiso_loto', entidadId: id, maquinaId: p.maquina_id, solicitudId: p.solicitud_id,
        observaciones: `${novedad ? 'Cierre con novedad. ' : ''}${respuestas.map((x) => `${x.n}: ${x.respuesta}${x.informacion ? ` (${x.informacion})` : ''}`).join('; ')}${d.observaciones ? `. ${d.observaciones}` : ''}`,
        datos: { metodo }, ip: req.ip });
      await aviso(trx, p);
      return { ok: true };
    });
  });
};
