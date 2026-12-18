import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';
import { ErrorSigi } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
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
  const { db } = app;
  const exportar = exigirPermiso('reportes.exportar');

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
