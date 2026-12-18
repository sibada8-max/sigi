import { sql, type RawBuilder } from 'kysely';
import ExcelJS from 'exceljs';
import type { Db } from '../../core/db';
import type { UsuarioSesion } from '../../core/acceso';

/**
 * Exportación a SAP PM (v0.10.0, pedido de Luis Sibada, 2026-12-18).
 *
 * SIGI no se conecta a SAP: genera archivos (Excel y CSV) con los campos estándar de SAP PM para que la planta
 * los cargue (IW21 avisos, IW31 órdenes, IW41 notificación de horas, consumo de componentes y detenciones).
 * Todo sale de los registros con hora del servidor; nada se recalcula a mano.
 *
 * Coherencia: notificaciones y repuestos se exportan solo para los avisos y órdenes incluidos en el mismo archivo,
 * para que cada hora y cada repuesto tenga su orden de referencia.
 */

export const HOJAS_SAP = ['avisos', 'ordenes', 'notificaciones', 'repuestos', 'detenciones'] as const;
export type HojaSap = (typeof HOJAS_SAP)[number];

export interface FiltroSap {
  desde: string;              // AAAA-MM-DD, en la hora local de cada planta
  hasta: string;              // AAAA-MM-DD, inclusive
  alcance: 'terminados' | 'todos';
  plantaId?: string;          // opcional: una sola planta
}

interface Columna { clave: string; titulo: string; numero?: boolean; ancho?: number }
type Fila = Record<string, string | number | null>;
export interface Hoja { nombre: string; descripcion: string; columnas: Columna[]; filas: Fila[] }

/** Columnas comunes de ubicación del objeto técnico. */
const OBJETO: Columna[] = [
  { clave: 'centro', titulo: 'Centro (IWERK)', ancho: 10 },
  { clave: 'ubicacion_tecnica', titulo: 'Ubicación técnica (TPLNR)', ancho: 24 },
  { clave: 'equipo', titulo: 'Equipo (EQUNR)', ancho: 14 },
  { clave: 'maquina_codigo', titulo: 'Máquina SIGI', ancho: 14 },
  { clave: 'maquina', titulo: 'Nombre máquina', ancho: 22 },
];
const FALTA: Columna = { clave: 'falta', titulo: 'Falta para cargar en SAP', ancho: 40 };

export const COLUMNAS: Record<HojaSap, { nombre: string; descripcion: string; columnas: Columna[] }> = {
  avisos: {
    nombre: 'Avisos', descripcion: 'Avisos de avería (IW21): una fila por falla notificada que pasó a mantenimiento.',
    columnas: [
      { clave: 'ref_sigi', titulo: 'Referencia SIGI', ancho: 16 },
      { clave: 'clase_aviso', titulo: 'Clase de aviso (QMART)', ancho: 10 },
      { clave: 'texto_breve', titulo: 'Texto breve (QMTXT, 40)', ancho: 40 },
      ...OBJETO,
      { clave: 'prioridad', titulo: 'Prioridad (PRIOK)', ancho: 9 },
      { clave: 'prioridad_sigi', titulo: 'Prioridad SIGI', ancho: 10 },
      { clave: 'fecha_aviso', titulo: 'Fecha aviso (QMDAT)', ancho: 12 },
      { clave: 'hora_aviso', titulo: 'Hora aviso (MZEIT)', ancho: 10 },
      { clave: 'autor', titulo: 'Notificado por (QMNAM)', ancho: 22 },
      { clave: 'inicio_averia_fecha', titulo: 'Inicio avería fecha (AUSVN)', ancho: 12 },
      { clave: 'inicio_averia_hora', titulo: 'Inicio avería hora (AUZTV)', ancho: 10 },
      { clave: 'fin_averia_fecha', titulo: 'Fin avería fecha (AUSBS)', ancho: 12 },
      { clave: 'fin_averia_hora', titulo: 'Fin avería hora (AUZTB)', ancho: 10 },
      { clave: 'parada', titulo: 'Parada (MSAUS)', ancho: 8 },
      { clave: 'duracion_parada_h', titulo: 'Duración parada h (AUSZT)', numero: true, ancho: 10 },
      { clave: 'grupo_planificacion', titulo: 'Grupo planificación (INGRP)', ancho: 10 },
      { clave: 'puesto_trabajo', titulo: 'Puesto trabajo resp. (ARBPL)', ancho: 12 },
      { clave: 'tipo_detencion', titulo: 'Tipo de falla SIGI', ancho: 18 },
      { clave: 'estado_sigi', titulo: 'Estado SIGI', ancho: 18 },
      { clave: 'texto_largo', titulo: 'Texto largo (descripción, diagnóstico, causa, trabajo)', ancho: 60 },
      FALTA,
    ],
  },
  ordenes: {
    nombre: 'Órdenes', descripcion: 'Órdenes de mantenimiento (IW31): correctivas (desde la falla), preventivas y programadas o de contratista.',
    columnas: [
      { clave: 'ref_sigi', titulo: 'Referencia SIGI', ancho: 16 },
      { clave: 'clase_orden', titulo: 'Clase de orden (AUART)', ancho: 10 },
      { clave: 'tipo_sigi', titulo: 'Tipo SIGI', ancho: 14 },
      { clave: 'texto_breve', titulo: 'Texto breve (KTEXT, 40)', ancho: 40 },
      ...OBJETO,
      { clave: 'puesto_trabajo', titulo: 'Puesto trabajo resp. (VAPLZ)', ancho: 12 },
      { clave: 'grupo_planificacion', titulo: 'Grupo planificación (INGRP)', ancho: 10 },
      { clave: 'centro_coste', titulo: 'Centro de coste (KOSTL)', ancho: 13 },
      { clave: 'prioridad', titulo: 'Prioridad (PRIOK)', ancho: 9 },
      { clave: 'aviso_ref', titulo: 'Aviso relacionado (ref. SIGI)', ancho: 16 },
      { clave: 'inicio_extremo', titulo: 'Fecha inicio extrema (GSTRP)', ancho: 12 },
      { clave: 'fin_extremo', titulo: 'Fecha fin extrema (GLTRP)', ancho: 12 },
      { clave: 'inicio_real_fecha', titulo: 'Inicio real fecha', ancho: 12 },
      { clave: 'inicio_real_hora', titulo: 'Inicio real hora', ancho: 10 },
      { clave: 'fin_real_fecha', titulo: 'Fin real fecha', ancho: 12 },
      { clave: 'fin_real_hora', titulo: 'Fin real hora', ancho: 10 },
      { clave: 'trabajo_plan_h', titulo: 'Trabajo planificado h (ARBEI)', numero: true, ancho: 10 },
      { clave: 'trabajo_real_h', titulo: 'Trabajo real h (ISMNW)', numero: true, ancho: 10 },
      { clave: 'responsable_np', titulo: 'Responsable N° personal', ancho: 12 },
      { clave: 'responsable', titulo: 'Responsable', ancho: 22 },
      { clave: 'estado_sigi', titulo: 'Estado SIGI', ancho: 18 },
      { clave: 'texto_largo', titulo: 'Texto largo', ancho: 60 },
      FALTA,
    ],
  },
  notificaciones: {
    nombre: 'Notificaciones', descripcion: 'Notificación de horas por persona (IW41): una fila por técnico y trabajo.',
    columnas: [
      { clave: 'orden_ref', titulo: 'Orden (ref. SIGI)', ancho: 16 },
      { clave: 'operacion', titulo: 'Operación (VORNR)', ancho: 9 },
      { clave: 'centro', titulo: 'Centro (WERKS)', ancho: 10 },
      { clave: 'puesto_trabajo', titulo: 'Puesto de trabajo (ARBPL)', ancho: 12 },
      { clave: 'numero_personal', titulo: 'N° personal (PERNR)', ancho: 12 },
      { clave: 'persona', titulo: 'Nombre', ancho: 22 },
      { clave: 'rol', titulo: 'Rol SIGI', ancho: 10 },
      { clave: 'inicio_fecha', titulo: 'Inicio fecha (ISDD)', ancho: 12 },
      { clave: 'inicio_hora', titulo: 'Inicio hora (ISDZ)', ancho: 10 },
      { clave: 'fin_fecha', titulo: 'Fin fecha (IEDD)', ancho: 12 },
      { clave: 'fin_hora', titulo: 'Fin hora (IEDZ)', ancho: 10 },
      { clave: 'trabajo_real', titulo: 'Trabajo real (ISMNW)', numero: true, ancho: 10 },
      { clave: 'unidad', titulo: 'Unidad (ISMNE)', ancho: 8 },
      { clave: 'notificacion_final', titulo: 'Notif. final (AUERU)', ancho: 9 },
      { clave: 'texto', titulo: 'Texto de notificación (LTXA1)', ancho: 40 },
      FALTA,
    ],
  },
  repuestos: {
    nombre: 'Repuestos', descripcion: 'Consumo de repuestos contra la orden (componentes / movimiento 261).',
    columnas: [
      { clave: 'orden_ref', titulo: 'Orden (ref. SIGI)', ancho: 16 },
      { clave: 'material', titulo: 'Material (MATNR)', ancho: 16 },
      { clave: 'descripcion', titulo: 'Descripción', ancho: 30 },
      { clave: 'cantidad', titulo: 'Cantidad (MENGE)', numero: true, ancho: 10 },
      { clave: 'unidad', titulo: 'Unidad (MEINS)', ancho: 9 },
      { clave: 'centro', titulo: 'Centro (WERKS)', ancho: 10 },
      { clave: 'almacen', titulo: 'Almacén (LGORT)', ancho: 9 },
      { clave: 'clase_movimiento', titulo: 'Clase movimiento (BWART)', ancho: 9 },
      { clave: 'fecha', titulo: 'Fecha', ancho: 12 },
      { clave: 'codigo_sigi', titulo: 'Código repuesto SIGI', ancho: 14 },
      { clave: 'registrado_por', titulo: 'Registrado por', ancho: 22 },
      FALTA,
    ],
  },
  detenciones: {
    nombre: 'Detenciones', descripcion: 'Tiempos de detención de máquina (para indicadores de disponibilidad y para completar la avería del aviso).',
    columnas: [
      { clave: 'ref_sigi', titulo: 'Detención SIGI', ancho: 16 },
      ...OBJETO,
      { clave: 'categoria', titulo: 'Categoría', ancho: 12 },
      { clave: 'inicio_fecha', titulo: 'Inicio fecha', ancho: 12 },
      { clave: 'inicio_hora', titulo: 'Inicio hora', ancho: 10 },
      { clave: 'fin_fecha', titulo: 'Fin fecha', ancho: 12 },
      { clave: 'fin_hora', titulo: 'Fin hora', ancho: 10 },
      { clave: 'duracion_h', titulo: 'Duración h', numero: true, ancho: 10 },
      { clave: 'avisos_ref', titulo: 'Avisos relacionados (ref. SIGI)', ancho: 24 },
      { clave: 'tipos', titulo: 'Tipo de falla SIGI', ancho: 22 },
      { clave: 'motivo_cierre', titulo: 'Cierre', ancho: 30 },
      FALTA,
    ],
  },
};

// ------------------------------------------------------------------------------------------------
// Ayudas SQL (fragmentos fijos: nunca llevan datos del usuario)
// ------------------------------------------------------------------------------------------------
const fecha = (col: string) => sql.raw(`to_char((${col}) AT TIME ZONE pl.zona_horaria, 'DD.MM.YYYY')`);
const hora = (col: string) => sql.raw(`to_char((${col}) AT TIME ZONE pl.zona_horaria, 'HH24:MI:SS')`);
const horas = (desde: string, hasta: string) => sql.raw(`round((extract(epoch FROM (${hasta}) - (${desde})) / 3600)::numeric, 2)`);
const PRIORIDAD_SAP = sql.raw(`CASE s.prioridad WHEN 'CRITICA' THEN '1' WHEN 'ALTA' THEN '2' WHEN 'MEDIA' THEN '3' ELSE '4' END`);

/** Joins de máquina → área → nave → planta, con el filtro de alcance del usuario. */
function joinsMaquina(u: UsuarioSesion, alias: string, f: FiltroSap): RawBuilder<unknown> {
  const alcance = u.permisos.has('maquinas.ver_todas') ? sql`` : sql`AND EXISTS (SELECT 1 FROM usuario_alcance ua WHERE ua.usuario_id = ${u.id}
      AND ua.planta_id = nv.planta_id AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id))`;
  return sql`JOIN maquina m ON m.id = ${sql.ref(`${alias}.maquina_id`)}
    JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id JOIN planta pl ON pl.id = nv.planta_id ${alcance}
    ${f.plantaId ? sql`AND pl.id = ${f.plantaId}::uuid` : sql``}`;
}
const colsObjeto = sql`pl.sap_centro AS centro, m.sap_ubicacion_tecnica AS ubicacion_tecnica, m.sap_equipo AS equipo, m.sap_centro_coste AS centro_coste,
  m.codigo AS maquina_codigo, m.nombre AS maquina`;
const enRango = (col: string, f: FiltroSap) =>
  sql`((${sql.raw(col)}) AT TIME ZONE pl.zona_horaria)::date BETWEEN ${f.desde}::date AND ${f.hasta}::date`;

/** Avisos y órdenes correctivas: solicitudes de mantenimiento del periodo (por fecha de la falla). */
function filtroSolicitudes(f: FiltroSap) {
  return sql`${enRango('s.creada_en', f)} ${f.alcance === 'terminados' ? sql`AND s.cerrada_en IS NOT NULL` : sql``}`;
}
/** Órdenes de trabajo: por fecha de ejecución (o programada si no se ejecutó). Las anuladas no se exportan. */
function filtroOrdenes(f: FiltroSap) {
  return sql`o.estado <> 'ANULADA'
    AND coalesce((o.ejecutada_en AT TIME ZONE pl.zona_horaria)::date, o.fecha_programada) BETWEEN ${f.desde}::date AND ${f.hasta}::date
    ${f.alcance === 'terminados' ? sql`AND o.estado = 'EJECUTADA'` : sql``}`;
}

const nombreTipo: Record<string, string> = { PREVENTIVA: 'Preventiva', PROGRAMADA: 'Programada', CONTRATISTA: 'Contratista' };
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const recortar = (t: string | null, n: number) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function faltaObjeto(r: Fila): string[] {
  const f: string[] = [];
  if (!r.centro) f.push('centro SAP de la planta');
  if (!r.equipo && !r.ubicacion_tecnica) f.push(`equipo o ubicación técnica SAP de ${r.maquina_codigo}`);
  return f;
}

// ------------------------------------------------------------------------------------------------
// Consultas
// ------------------------------------------------------------------------------------------------
export async function generarExportacion(db: Db, u: UsuarioSesion, f: FiltroSap): Promise<Record<HojaSap, Hoja>> {
  const [avisos, correctivas, ordenes, notifSol, notifOrd, repSol, repOrd, detenciones] = await Promise.all([
    sql<Fila & { descripcion: string; diagnostico: string | null; causa: string | null; trabajo: string | null }>`
      SELECT s.codigo AS ref_sigi, pl.sap_clase_aviso_falla AS clase_aviso, s.descripcion, ${colsObjeto},
             ${PRIORIDAD_SAP} AS prioridad, s.prioridad AS prioridad_sigi,
             ${fecha('s.creada_en')} AS fecha_aviso, ${hora('s.creada_en')} AS hora_aviso,
             rep.nombres || ' ' || rep.apellidos AS autor,
             ${fecha('coalesce(d.inicio, f.reportado_en)')} AS inicio_averia_fecha, ${hora('coalesce(d.inicio, f.reportado_en)')} AS inicio_averia_hora,
             ${fecha('d.fin')} AS fin_averia_fecha, ${hora('d.fin')} AS fin_averia_hora,
             CASE WHEN f.estado_maquina = 'DETENIDA' THEN 'X' ELSE '' END AS parada,
             CASE WHEN d.fin IS NOT NULL THEN ${horas('d.inicio', 'd.fin')} END AS duracion_parada_h,
             coalesce(m.sap_grupo_planificacion, pl.sap_grupo_planificacion) AS grupo_planificacion,
             coalesce(esp_t.sap_puesto_trabajo, (SELECT es.sap_puesto_trabajo FROM solicitud_especialidad se JOIN especialidad es ON es.id = se.especialidad_id
                                                  WHERE se.solicitud_id = s.id ORDER BY es.nombre LIMIT 1)) AS puesto_trabajo,
             td.nombre AS tipo_detencion, e.nombre AS estado_sigi,
             ip.diagnostico, ip.causa, ip.trabajo_realizado AS trabajo
        FROM solicitud_mantenimiento s
        ${joinsMaquina(u, 's', f)}
        JOIN falla f ON f.id = s.falla_id
        JOIN tipo_detencion td ON td.id = f.tipo_detencion_id
        JOIN usuario rep ON rep.id = f.reportado_por
        JOIN estado_solicitud e ON e.codigo = s.estado
        LEFT JOIN detencion d ON d.id = f.detencion_id
        LEFT JOIN LATERAL (SELECT i.* FROM intervencion i WHERE i.solicitud_id = s.id AND i.rol = 'PRINCIPAL'
                            ORDER BY (i.reemplazada_en IS NULL) DESC, i.aceptada_en DESC LIMIT 1) ip ON true
        LEFT JOIN usuario tp ON tp.id = ip.tecnico_id
        LEFT JOIN especialidad esp_t ON esp_t.id = tp.especialidad_id
       WHERE ${filtroSolicitudes(f)}
       ORDER BY s.creada_en`.execute(db),

    sql<Fila & { descripcion: string; trabajo: string | null }>`
      SELECT s.codigo AS ref_sigi, pl.sap_clase_orden_correctiva AS clase_orden, s.descripcion, ${colsObjeto},
             coalesce(esp_t.sap_puesto_trabajo, (SELECT es.sap_puesto_trabajo FROM solicitud_especialidad se JOIN especialidad es ON es.id = se.especialidad_id
                                                  WHERE se.solicitud_id = s.id ORDER BY es.nombre LIMIT 1)) AS puesto_trabajo,
             coalesce(m.sap_grupo_planificacion, pl.sap_grupo_planificacion) AS grupo_planificacion, ${PRIORIDAD_SAP} AS prioridad, s.codigo AS aviso_ref,
             ${fecha('s.creada_en')} AS inicio_extremo, ${fecha('s.cerrada_en')} AS fin_extremo,
             ${fecha('t.inicio')} AS inicio_real_fecha, ${hora('t.inicio')} AS inicio_real_hora,
             ${fecha('t.fin')} AS fin_real_fecha, ${hora('t.fin')} AS fin_real_hora,
             t.horas AS trabajo_real_h, tp.sap_numero_personal AS responsable_np, tp.nombres || ' ' || tp.apellidos AS responsable,
             e.nombre AS estado_sigi, ip.trabajo_realizado AS trabajo
        FROM solicitud_mantenimiento s
        ${joinsMaquina(u, 's', f)}
        JOIN estado_solicitud e ON e.codigo = s.estado
        LEFT JOIN LATERAL (SELECT i.* FROM intervencion i WHERE i.solicitud_id = s.id AND i.rol = 'PRINCIPAL'
                            ORDER BY (i.reemplazada_en IS NULL) DESC, i.aceptada_en DESC LIMIT 1) ip ON true
        LEFT JOIN usuario tp ON tp.id = ip.tecnico_id
        LEFT JOIN especialidad esp_t ON esp_t.id = tp.especialidad_id
        LEFT JOIN LATERAL (SELECT min(coalesce(i.llegada_en, i.aceptada_en)) AS inicio, max(coalesce(i.finalizada_en, i.reemplazada_en)) AS fin,
                                  sum(${horas('coalesce(i.llegada_en, i.aceptada_en)', 'coalesce(i.finalizada_en, i.reemplazada_en)')}) AS horas
                             FROM intervencion i WHERE i.solicitud_id = s.id) t ON true
       WHERE ${filtroSolicitudes(f)}
       ORDER BY s.creada_en`.execute(db),

    sql<Fila & { tipo: string; titulo: string; descripcion: string | null; trabajo: string | null; observaciones: string | null; ejecutores: number }>`
      SELECT o.codigo AS ref_sigi, o.tipo,
             CASE o.tipo WHEN 'PREVENTIVA' THEN pl.sap_clase_orden_preventiva ELSE pl.sap_clase_orden_programada END AS clase_orden,
             o.titulo, o.descripcion, ${colsObjeto}, es.sap_puesto_trabajo AS puesto_trabajo, coalesce(m.sap_grupo_planificacion, pl.sap_grupo_planificacion) AS grupo_planificacion,
             '' AS prioridad, '' AS aviso_ref,
             to_char(o.fecha_programada, 'DD.MM.YYYY') AS inicio_extremo,
             to_char(o.fecha_programada + ((o.duracion_estimada_min - 1) / 1440), 'DD.MM.YYYY') AS fin_extremo,
             ${fecha('o.iniciada_en')} AS inicio_real_fecha, ${hora('o.iniciada_en')} AS inicio_real_hora,
             ${fecha('o.ejecutada_en')} AS fin_real_fecha, ${hora('o.ejecutada_en')} AS fin_real_hora,
             round(o.duracion_estimada_min / 60.0, 2) AS trabajo_plan_h,
             CASE WHEN o.ejecutada_en IS NOT NULL THEN ${horas('o.iniciada_en', 'o.ejecutada_en')} END AS horas_orden,
             greatest(1, (SELECT count(*) FROM orden_ejecutor oe WHERE oe.orden_id = o.id))::int AS ejecutores,
             r.sap_numero_personal AS responsable_np, r.nombres || ' ' || r.apellidos AS responsable,
             o.estado AS estado_sigi, o.trabajo_realizado AS trabajo, o.observaciones
        FROM orden_trabajo o
        ${joinsMaquina(u, 'o', f)}
        LEFT JOIN especialidad es ON es.id = o.especialidad_id
        LEFT JOIN usuario r ON r.id = coalesce(o.responsable_id, o.ejecutada_por)
       WHERE ${filtroOrdenes(f)}
       ORDER BY coalesce(o.ejecutada_en, o.fecha_programada::timestamptz)`.execute(db),

    // Horas de cada técnico en cada solicitud: desde su llegada (o aceptación) hasta que finalizó o fue reemplazado.
    sql<Fila>`
      SELECT s.codigo AS orden_ref, '0010' AS operacion, pl.sap_centro AS centro, es.sap_puesto_trabajo AS puesto_trabajo,
             t.sap_numero_personal AS numero_personal, t.nombres || ' ' || t.apellidos AS persona,
             CASE WHEN i.reemplazada_en IS NOT NULL THEN 'REEMPLAZADO' ELSE i.rol END AS rol,
             ${fecha('coalesce(i.llegada_en, i.aceptada_en)')} AS inicio_fecha, ${hora('coalesce(i.llegada_en, i.aceptada_en)')} AS inicio_hora,
             ${fecha('coalesce(i.finalizada_en, i.reemplazada_en)')} AS fin_fecha, ${hora('coalesce(i.finalizada_en, i.reemplazada_en)')} AS fin_hora,
             ${horas('coalesce(i.llegada_en, i.aceptada_en)', 'coalesce(i.finalizada_en, i.reemplazada_en)')} AS trabajo_real, 'H' AS unidad,
             CASE WHEN s.cerrada_en IS NOT NULL AND i.rol = 'PRINCIPAL' AND i.reemplazada_en IS NULL THEN 'X' ELSE '' END AS notificacion_final,
             left(coalesce(i.trabajo_realizado, ''), 40) AS texto
        FROM intervencion i
        JOIN solicitud_mantenimiento s ON s.id = i.solicitud_id
        ${joinsMaquina(u, 's', f)}
        JOIN usuario t ON t.id = i.tecnico_id
        LEFT JOIN especialidad es ON es.id = t.especialidad_id
       WHERE ${filtroSolicitudes(f)} AND coalesce(i.finalizada_en, i.reemplazada_en) IS NOT NULL
       ORDER BY s.creada_en, i.aceptada_en`.execute(db),

    // Horas en órdenes ejecutadas: cada ejecutor asignado (o quien la ejecutó) trabaja de inicio a término.
    sql<Fila>`
      SELECT o.codigo AS orden_ref, '0010' AS operacion, pl.sap_centro AS centro, coalesce(es.sap_puesto_trabajo, eso.sap_puesto_trabajo) AS puesto_trabajo,
             p.sap_numero_personal AS numero_personal, p.nombres || ' ' || p.apellidos AS persona, 'EJECUTOR' AS rol,
             ${fecha('o.iniciada_en')} AS inicio_fecha, ${hora('o.iniciada_en')} AS inicio_hora,
             ${fecha('o.ejecutada_en')} AS fin_fecha, ${hora('o.ejecutada_en')} AS fin_hora,
             ${horas('o.iniciada_en', 'o.ejecutada_en')} AS trabajo_real, 'H' AS unidad, 'X' AS notificacion_final,
             left(coalesce(o.trabajo_realizado, ''), 40) AS texto
        FROM orden_trabajo o
        ${joinsMaquina(u, 'o', f)}
        JOIN LATERAL (SELECT oe.usuario_id FROM orden_ejecutor oe WHERE oe.orden_id = o.id
                      UNION SELECT o.ejecutada_por WHERE NOT EXISTS (SELECT 1 FROM orden_ejecutor oe WHERE oe.orden_id = o.id)) x ON x.usuario_id IS NOT NULL
        JOIN usuario p ON p.id = x.usuario_id
        LEFT JOIN especialidad es ON es.id = p.especialidad_id
        LEFT JOIN especialidad eso ON eso.id = o.especialidad_id
       WHERE ${filtroOrdenes(f)} AND o.estado = 'EJECUTADA'
       ORDER BY o.ejecutada_en, p.apellidos`.execute(db),

    sql<Fila & { repuesto_id: string | null }>`
      SELECT s.codigo AS orden_ref, rc.sap_material AS material, r.descripcion, r.cantidad, r.unidad, pl.sap_centro AS centro,
             '' AS almacen, '261' AS clase_movimiento, ${fecha('r.registrado_en')} AS fecha, rc.codigo AS codigo_sigi,
             t.nombres || ' ' || t.apellidos AS registrado_por, r.repuesto_id
        FROM repuesto_usado r
        JOIN intervencion i ON i.id = r.intervencion_id
        JOIN solicitud_mantenimiento s ON s.id = i.solicitud_id
        ${joinsMaquina(u, 's', f)}
        JOIN usuario t ON t.id = i.tecnico_id
        LEFT JOIN repuesto rc ON rc.id = r.repuesto_id
       WHERE ${filtroSolicitudes(f)}
       ORDER BY s.creada_en, r.registrado_en`.execute(db),

    sql<Fila & { repuesto_id: string | null }>`
      SELECT o.codigo AS orden_ref, rc.sap_material AS material, r.descripcion, r.cantidad, r.unidad, pl.sap_centro AS centro,
             '' AS almacen, '261' AS clase_movimiento, ${fecha('r.registrado_en')} AS fecha, rc.codigo AS codigo_sigi,
             p.nombres || ' ' || p.apellidos AS registrado_por, r.repuesto_id
        FROM orden_repuesto r
        JOIN orden_trabajo o ON o.id = r.orden_id
        ${joinsMaquina(u, 'o', f)}
        LEFT JOIN usuario p ON p.id = o.ejecutada_por
        LEFT JOIN repuesto rc ON rc.id = r.repuesto_id
       WHERE ${filtroOrdenes(f)}
       ORDER BY o.ejecutada_en, r.registrado_en`.execute(db),

    sql<Fila>`
      SELECT d.codigo AS ref_sigi, ${colsObjeto}, initcap(lower(d.categoria)) AS categoria,
             ${fecha('d.inicio')} AS inicio_fecha, ${hora('d.inicio')} AS inicio_hora, ${fecha('d.fin')} AS fin_fecha, ${hora('d.fin')} AS fin_hora,
             ${horas('d.inicio', 'coalesce(d.fin, now())')} AS duracion_h,
             (SELECT string_agg(s.codigo, ', ' ORDER BY s.codigo) FROM falla fa JOIN solicitud_mantenimiento s ON s.falla_id = fa.id WHERE fa.detencion_id = d.id) AS avisos_ref,
             (SELECT string_agg(DISTINCT td.nombre, ', ') FROM falla fa JOIN tipo_detencion td ON td.id = fa.tipo_detencion_id WHERE fa.detencion_id = d.id) AS tipos,
             CASE WHEN d.fin IS NULL THEN 'Abierta (duración hasta ahora)' ELSE coalesce(d.motivo_cierre, '') END AS motivo_cierre
        FROM detencion d
        ${joinsMaquina(u, 'd', f)}
       WHERE ${enRango('d.inicio', f)} ${f.alcance === 'terminados' ? sql`AND d.fin IS NOT NULL` : sql``}
       ORDER BY d.inicio`.execute(db),
  ]);

  const largo = (partes: [string, string | null | undefined][]) =>
    partes.filter(([, v]) => v && String(v).trim()).map(([k, v]) => (k ? `${k}: ${String(v).trim()}` : String(v).trim())).join('\n');

  const filasAvisos: Fila[] = avisos.rows.map(({ descripcion, diagnostico, causa, trabajo, ...r }) => {
    const fila: Fila = { ...r, texto_breve: recortar(descripcion, 40), duracion_parada_h: num(r.duracion_parada_h),
      texto_largo: largo([['', descripcion], ['Diagnóstico', diagnostico], ['Causa', causa], ['Trabajo realizado', trabajo]]) };
    const falta = faltaObjeto(fila);
    if (!fila.puesto_trabajo) falta.push('puesto de trabajo SAP de la especialidad');
    return { ...fila, falta: falta.join('; ') };
  });

  const filasOrdenes: Fila[] = [
    ...correctivas.rows.map(({ descripcion, trabajo, ...r }) => ({ ...r, tipo_sigi: 'Correctiva', texto_breve: recortar(descripcion, 40),
      trabajo_plan_h: null, trabajo_real_h: num(r.trabajo_real_h), texto_largo: largo([['', descripcion], ['Trabajo realizado', trabajo]]) })),
    ...ordenes.rows.map(({ tipo, titulo, descripcion, trabajo, observaciones, ejecutores, horas_orden, ...r }) => ({ ...r,
      tipo_sigi: nombreTipo[tipo] ?? tipo, texto_breve: recortar(titulo, 40), trabajo_plan_h: num(r.trabajo_plan_h),
      trabajo_real_h: horas_orden === null || horas_orden === undefined ? null : Math.round(Number(horas_orden) * ejecutores * 100) / 100,
      texto_largo: largo([['', titulo], ['', descripcion], ['Trabajo realizado', trabajo], ['Observaciones', observaciones]]) })),
  ].map((fila: Fila) => {
    const falta = faltaObjeto(fila);
    if (!fila.puesto_trabajo) falta.push('puesto de trabajo SAP de la especialidad');
    return { ...fila, falta: falta.join('; ') };
  });

  const filasNotif: Fila[] = [...notifSol.rows, ...notifOrd.rows].map((r) => {
    const falta: string[] = [];
    if (!r.centro) falta.push('centro SAP de la planta');
    if (!r.numero_personal) falta.push(`N° de personal SAP de ${r.persona}`);
    if (!r.puesto_trabajo) falta.push('puesto de trabajo SAP de la especialidad');
    return { ...r, trabajo_real: num(r.trabajo_real), falta: falta.join('; ') };
  });

  const filasRep: Fila[] = [...repSol.rows, ...repOrd.rows].map(({ repuesto_id, ...r }) => {
    const falta: string[] = [];
    if (!r.centro) falta.push('centro SAP de la planta');
    if (!repuesto_id) falta.push(`"${r.descripcion}" no está en el catálogo de repuestos`);
    else if (!r.material) falta.push(`material SAP del repuesto ${r.codigo_sigi}`);
    return { ...r, cantidad: num(r.cantidad), falta: falta.join('; ') };
  });

  const filasDet: Fila[] = detenciones.rows.map((r) => ({ ...r, duracion_h: num(r.duracion_h), falta: faltaObjeto(r).join('; ') }));

  const armar = (h: HojaSap, filas: Fila[]): Hoja => ({ ...COLUMNAS[h], filas });
  return {
    avisos: armar('avisos', filasAvisos), ordenes: armar('ordenes', filasOrdenes), notificaciones: armar('notificaciones', filasNotif),
    repuestos: armar('repuestos', filasRep), detenciones: armar('detenciones', filasDet),
  };
}

/** Resumen de lo que falta: cada dato SAP faltante con el número de filas afectadas, de más a menos frecuente. */
export function resumenFaltantes(hojas: Record<HojaSap, Hoja>) {
  const cuenta = new Map<string, number>();
  for (const h of Object.values(hojas)) {
    for (const f of h.filas) {
      for (const item of String(f.falta ?? '').split('; ').filter(Boolean)) cuenta.set(item, (cuenta.get(item) ?? 0) + 1);
    }
  }
  return [...cuenta.entries()].sort((a, b) => b[1] - a[1]).map(([dato, filas]) => ({ dato, filas }));
}

// ------------------------------------------------------------------------------------------------
// Archivos
// ------------------------------------------------------------------------------------------------

/**
 * CSV para Excel en español (Chile) y para cargas en SAP: separador punto y coma, coma decimal, UTF-8 con BOM.
 * Los saltos de línea del texto largo se reemplazan por " | " para que cada registro quede en una sola línea.
 */
export function aCsv(h: Hoja): string {
  const celda = (v: string | number | null, numero?: boolean) => {
    if (v === null || v === undefined) return '';
    let t = numero && typeof v === 'number' ? String(v).replace('.', ',') : String(v).replace(/\r?\n/g, ' | ');
    if (/^[=+\-@]/.test(t) && !numero) t = `'${t}`;       // evita que Excel lo interprete como fórmula
    return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lineas = [h.columnas.map((c) => celda(c.titulo)).join(';'), ...h.filas.map((f) => h.columnas.map((c) => celda(f[c.clave] ?? null, c.numero)).join(';'))];
  return `\uFEFF${lineas.join('\r\n')}\r\n`;
}

export async function aExcel(hojas: Record<HojaSap, Hoja>, info: { filtro: FiltroSap; generadoPor: string; generadoEn: string }): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'SIGI';
  libro.created = new Date();
  const verde = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F5130' } } as const;

  const leame = libro.addWorksheet('Léame');
  leame.columns = [{ width: 34 }, { width: 90 }];
  const filasInfo: [string, string][] = [
    ['SIGI · Exportación para SAP PM', ''],
    ['Periodo', `${info.filtro.desde.split('-').reverse().join('.')} al ${info.filtro.hasta.split('-').reverse().join('.')}`],
    ['Incluye', info.filtro.alcance === 'terminados' ? 'Solo trabajos terminados (solicitudes cerradas, órdenes ejecutadas, detenciones cerradas)' : 'Todos los registros del periodo (también los abiertos)'],
    ['Generado por', info.generadoPor],
    ['Generado el', info.generadoEn],
    ['', ''],
    ['Cómo usarlo', 'Cada hoja corresponde a una carga de SAP PM. La columna "Referencia SIGI" une avisos, órdenes, horas y repuestos.'],
    ['', 'Fechas en formato DD.MM.AAAA y horas HH:MM:SS, en la hora local de la planta.'],
    ['', 'La última columna de cada hoja ("Falta para cargar en SAP") avisa qué código SAP falta registrar en SIGI.'],
    ['', 'SIGI no escribe en SAP: este archivo se revisa y se carga en SAP por el procedimiento de la planta.'],
    ['', ''],
  ];
  for (const h of HOJAS_SAP) filasInfo.push([`${hojas[h].nombre} (${hojas[h].filas.length})`, hojas[h].descripcion]);
  const faltantes = resumenFaltantes(hojas);
  filasInfo.push(['', ''], ['Datos SAP que faltan en SIGI', faltantes.length ? '' : 'Ninguno: todos los registros tienen sus códigos SAP.']);
  for (const x of faltantes) filasInfo.push([`${x.filas} fila(s)`, x.dato]);
  for (const r of filasInfo) leame.addRow(r);
  leame.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0F5130' } };
  leame.getColumn(1).font = { bold: true };
  leame.getColumn(2).alignment = { wrapText: true, vertical: 'top' };

  for (const clave of HOJAS_SAP) {
    const h = hojas[clave];
    const ws = libro.addWorksheet(h.nombre, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = h.columnas.map((c) => ({ header: c.titulo, key: c.clave, width: c.ancho ?? 14,
      style: c.numero ? { numFmt: '0.00' } : { numFmt: '@' } }));
    const cab = ws.getRow(1);
    cab.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cab.fill = verde;
    cab.alignment = { wrapText: true, vertical: 'middle' };
    cab.height = 32;
    for (const f of h.filas) {
      const fila = ws.addRow(Object.fromEntries(h.columnas.map((c) => [c.clave, f[c.clave] ?? null])));
      if (f.falta) fila.getCell('falta').font = { color: { argb: 'FFB45309' } };
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: h.columnas.length } };
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
