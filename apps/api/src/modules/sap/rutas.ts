import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';
import { ErrorSigi } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { esquemaAplicarUbicacionesSap } from '@sigi/shared';
import { enTransaccion } from '../../core/db';
import { noEncontrado } from '../../core/errores';
import { consultaMaquinas } from '../activos/consultas';
import { leerIh06, proponerVinculos, ubicacionesDeMaquina } from './ubicaciones';
import { aCsv, aExcel, generarExportacion, HOJAS_SAP, resumenFaltantes, type FiltroSap } from './servicio';

const fechaIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato AAAA-MM-DD');
const esquemaFiltro = z.object({
  desde: fechaIso,
  hasta: fechaIso,
  alcance: z.enum(['terminados', 'todos']).default('terminados'),
  planta_id: z.string().uuid('Planta inválida').optional().or(z.literal('').transform(() => undefined)),
}).refine((f) => f.desde <= f.hasta, { message: 'La fecha de inicio debe ser anterior o igual a la de término', path: ['hasta'] })
  .refine((f) => (Date.parse(f.hasta) - Date.parse(f.desde)) / 86_400_000 <= 366, { message: 'El periodo no puede superar un año', path: ['hasta'] });

function leerFiltro(q: unknown): FiltroSap {
  const r = esquemaFiltro.safeParse(q);
  if (!r.success) {
    const campos = Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]));
    throw new ErrorSigi(400, 'VALIDACION', r.error.issues[0]?.message ?? 'Filtro inválido', { campos });
  }
  const { planta_id, ...resto } = r.data;
  return { ...resto, plantaId: planta_id };
}

/**
 * Exportación a SAP PM (v0.10.0). Solo lectura: genera archivos con los avisos, órdenes, horas, repuestos y detenciones
 * de las máquinas que el usuario puede ver. Cada descarga queda registrada en la bitácora (quién, cuándo, qué periodo).
 */
export const rutasSap: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const exportar = exigirPermiso('reportes.exportar');
  const maquinas = exigirPermiso('admin.maquinas.gestionar');

  /**
   * Vincular máquinas con ubicaciones técnicas SAP: lee la exportación IH06 (Excel, subida antes a /api/archivos)
   * y propone una ubicación por máquina. No guarda nada: el administrador revisa y confirma en /sap/ubicaciones/aplicar.
   */
  app.post('/sap/ubicaciones/analizar', { preHandler: maquinas }, async (req) => {
    const u = req.usuario!;
    const { archivo_id } = z.object({ archivo_id: z.string().uuid('Suba el archivo IH06') }).parse(req.body);
    const a = await db.selectFrom('archivo').select(['ruta', 'tipo_mime', 'sha256', 'subido_por']).where('id', '=', archivo_id).executeTakeFirst();
    if (!a || a.subido_por !== u.id) throw noEncontrado('Archivo');
    if (!a.tipo_mime.includes('spreadsheetml')) throw new ErrorSigi(400, 'VALIDACION', 'Suba la exportación IH06 como Excel (.xlsx)', { campos: { archivo_id: 'El archivo no es .xlsx' } });
    const datos = await readFile(join(resolve(config.dirArchivos), a.ruta));
    if (createHash('sha256').update(datos).digest('hex') !== a.sha256) throw new ErrorSigi(500, 'INTEGRIDAD', 'El archivo no coincide con su huella registrada');
    let ubicaciones;
    try { ubicaciones = await leerIh06(datos); } catch (e) {
      throw new ErrorSigi(400, 'IH06_ILEGIBLE', `No se pudo leer la exportación: ${(e as Error).message}`);
    }
    const lista = await consultaMaquinas(db, u).clearSelect()
      .select(['m.id', 'm.codigo', 'm.nombre', 'nv.nombre as nave', 'm.sap_ubicacion_tecnica']).orderBy('nv.nombre').orderBy('m.nombre').execute();
    const centros = new Map<string, number>();
    for (const x of ubicaciones) if (x.centro) centros.set(x.centro, (centros.get(x.centro) ?? 0) + 1);
    return {
      total_ubicaciones: ubicaciones.length,
      centro: [...centros.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
      propuestas: proponerVinculos(lista, ubicaciones),
      candidatas: ubicacionesDeMaquina(ubicaciones).map((x) => ({ codigo: x.codigo, denominacion: x.denominacion, centro_coste: x.centro_coste, grupo_planificacion: x.grupo_planificacion })),
    };
  });

  /** Guarda los vínculos confirmados (ubicación técnica, centro de coste y grupo de planificación) y el centro SAP de la planta. */
  app.post('/sap/ubicaciones/aplicar', { preHandler: maquinas }, async (req) => {
    const u = req.usuario!;
    const d = esquemaAplicarUbicacionesSap.parse(req.body);
    const ids = d.asignaciones.map((x) => x.maquina_id);
    if (new Set(ids).size !== ids.length) throw new ErrorSigi(400, 'VALIDACION', 'Una máquina aparece dos veces');
    const uts = d.asignaciones.map((x) => x.ubicacion_tecnica);
    if (new Set(uts).size !== uts.length) throw new ErrorSigi(400, 'VALIDACION', 'Una ubicación técnica quedó asignada a dos máquinas');
    return enTransaccion(db, u.id, async (trx) => {
      const filas = await trx.selectFrom('maquina as m').innerJoin('area as ar', 'ar.id', 'm.area_id').innerJoin('nave as nv', 'nv.id', 'ar.nave_id')
        .select(['m.id', 'nv.planta_id']).where('m.id', 'in', ids).execute();
      if (filas.length !== ids.length) throw new ErrorSigi(400, 'VALIDACION', 'Una o más máquinas no existen');
      for (const x of d.asignaciones) {
        await trx.updateTable('maquina').set({ sap_ubicacion_tecnica: x.ubicacion_tecnica, sap_centro_coste: x.centro_coste ?? null,
          sap_grupo_planificacion: x.grupo_planificacion ?? null }).where('id', '=', x.maquina_id).execute();
        await registrarEvento(trx, { tipo: 'MAQUINA_VINCULADA_SAP', usuarioId: u.id, entidad: 'maquina', entidadId: x.maquina_id, maquinaId: x.maquina_id,
          observaciones: x.ubicacion_tecnica, datos: { centro_coste: x.centro_coste ?? null, grupo_planificacion: x.grupo_planificacion ?? null, origen: 'IH06' }, ip: req.ip });
      }
      const plantas = [...new Set(filas.map((f) => f.planta_id))];
      if (d.centro) await trx.updateTable('planta').set({ sap_centro: d.centro }).where('id', 'in', plantas).execute();
      return { vinculadas: d.asignaciones.length, centro: d.centro ?? null };
    });
  });

  /** Vista previa: cantidad de filas por hoja, las primeras filas y los códigos SAP que faltan. */
  app.get('/sap/exportacion', { preHandler: exportar }, async (req) => {
    const f = leerFiltro(req.query);
    const hojas = await generarExportacion(db, req.usuario!, f);
    return {
      filtro: f,
      hojas: HOJAS_SAP.map((h) => ({ clave: h, nombre: hojas[h].nombre, descripcion: hojas[h].descripcion, total: hojas[h].filas.length,
        columnas: hojas[h].columnas, filas: hojas[h].filas.slice(0, 15) })),
      faltantes: resumenFaltantes(hojas),
    };
  });

  /** Libro Excel con todas las hojas (más una hoja "Léame"). */
  app.get('/sap/exportacion.xlsx', { preHandler: exportar }, async (req, reply) => {
    const f = leerFiltro(req.query);
    const u = req.usuario!;
    const hojas = await generarExportacion(db, u, f);
    const archivo = await aExcel(hojas, { filtro: f, generadoPor: `${u.nombres} ${u.apellidos}`, generadoEn: new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' }) });
    await registrarEvento(db, { tipo: 'EXPORTACION_SAP', usuarioId: u.id, entidad: 'exportacion_sap', ip: req.ip,
      datos: { formato: 'xlsx', ...f, filas: Object.fromEntries(HOJAS_SAP.map((h) => [h, hojas[h].filas.length])) } });
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="SIGI-SAP-${f.desde}-a-${f.hasta}.xlsx"`)
      .header('Cache-Control', 'no-store').send(archivo);
  });

  /** Una hoja en CSV (punto y coma), para plantillas de carga como LSMW. */
  app.get('/sap/exportacion.csv', { preHandler: exportar }, async (req, reply) => {
    const { hoja, ...resto } = z.object({ hoja: z.enum(HOJAS_SAP) }).passthrough().parse(req.query);
    const f = leerFiltro(resto);
    const u = req.usuario!;
    const hojas = await generarExportacion(db, u, f);
    await registrarEvento(db, { tipo: 'EXPORTACION_SAP', usuarioId: u.id, entidad: 'exportacion_sap', ip: req.ip,
      datos: { formato: 'csv', hoja, ...f, filas: hojas[hoja].filas.length } });
    return reply.header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="SIGI-SAP-${hoja}-${f.desde}-a-${f.hasta}.csv"`)
      .header('Cache-Control', 'no-store').send(aCsv(hojas[hoja]));
  });
};
