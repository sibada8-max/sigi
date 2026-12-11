import type { FastifyPluginAsync } from 'fastify';
import multipart from '@fastify/multipart';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sql } from 'kysely';
import { z } from 'zod';
import { exigirSesionActiva } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi, noEncontrado } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';

/** Firmas binarias aceptadas: el tipo se determina por el contenido, no por el nombre del archivo. */
export function detectarImagen(b: Buffer): { mime: string; ext: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

/** Documentos (etapa 4): procedimientos en PDF y cartas Gantt en PDF o Excel. */
export function detectarDocumento(b: Buffer): { mime: string; ext: string } | null {
  if (b.length > 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 && b.includes(Buffer.from('xl/'))) {
    return { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  }
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return { mime: 'application/vnd.ms-excel', ext: 'xls' };
  return null;
}

/**
 * Archivos de evidencia (fotografías JPEG, PNG o WebP) y, desde la etapa 4, documentos (PDF y Excel) para procedimientos y cartas Gantt.
 * El contenido se guarda en disco con nombre aleatorio y hash SHA-256; la descarga exige sesión y acceso.
 */
export const rutasArchivos: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const raiz = resolve(config.dirArchivos);
  await app.register(multipart, { limits: { fileSize: config.maxArchivoMb * 1024 * 1024, files: 1, fields: 0 } });

  app.post('/archivos', { preHandler: exigirSesionActiva() }, async (req, reply) => {
    const u = req.usuario!;
    const parte = await req.file();
    if (!parte) throw new ErrorSigi(400, 'VALIDACION', 'Adjunte un archivo');
    const datos = await parte.toBuffer().catch(() => {
      throw new ErrorSigi(413, 'ARCHIVO_GRANDE', `El archivo supera ${config.maxArchivoMb} MB`);
    });
    const tipo = detectarImagen(datos) ?? detectarDocumento(datos);
    if (!tipo) throw new ErrorSigi(400, 'VALIDACION', 'Solo se aceptan fotografías (JPEG, PNG, WebP) y documentos PDF o Excel');
    const sha256 = createHash('sha256').update(datos).digest('hex');
    const ahora = new Date();
    const relativa = join(String(ahora.getUTCFullYear()), String(ahora.getUTCMonth() + 1).padStart(2, '0'), `${randomUUID()}.${tipo.ext}`);
    await mkdir(join(raiz, relativa, '..'), { recursive: true });
    await writeFile(join(raiz, relativa), datos, { flag: 'wx', mode: 0o640 });
    const fila = await enTransaccion(db, u.id, async (trx) => {
      const a = await trx.insertInto('archivo').values({
        nombre_original: (parte.filename || (tipo.mime.startsWith('image/') ? 'foto' : `documento.${tipo.ext}`)).slice(0, 200), tipo_mime: tipo.mime, tamano_bytes: datos.length, sha256, ruta: relativa, subido_por: u.id,
      }).returning(['id', 'nombre_original', 'tipo_mime', 'tamano_bytes', 'sha256']).executeTakeFirstOrThrow();
      await registrarEvento(trx, { tipo: 'ARCHIVO_SUBIDO', usuarioId: u.id, entidad: 'archivo', entidadId: a.id, datos: { sha256, bytes: datos.length }, ip: req.ip });
      return a;
    });
    return reply.status(201).send(fila);
  });

  app.get('/archivos/:id', { preHandler: exigirSesionActiva() }, async (req, reply) => {
    const u = req.usuario!;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const a = await db.selectFrom('archivo').selectAll().where('id', '=', id).executeTakeFirst();
    if (!a) throw noEncontrado('Archivo');
    // Acceso: quien lo subió, o quien puede ver la máquina de la falla a la que pertenece.
    if (a.subido_por !== u.id) {
      const visible = await sql<{ ok: boolean }>`
        WITH maquinas AS (
          SELECT f.maquina_id FROM falla f WHERE f.foto_id = ${id}
          UNION SELECT s.maquina_id FROM intervencion_archivo ia JOIN intervencion i ON i.id = ia.intervencion_id JOIN solicitud_mantenimiento s ON s.id = i.solicitud_id WHERE ia.archivo_id = ${id}
          UNION SELECT p.maquina_id FROM plan_preventivo p WHERE p.procedimiento_id = ${id}
          UNION SELECT pa.maquina_id FROM punto_aislamiento pa WHERE pa.foto_id = ${id}
        )
        SELECT EXISTS (
          SELECT 1 FROM maquinas x
            JOIN maquina m ON m.id = x.maquina_id
            JOIN area ar ON ar.id = m.area_id
            JOIN nave nv ON nv.id = ar.nave_id
           WHERE ${u.permisos.has('maquinas.ver_todas')} OR EXISTS (
                  SELECT 1 FROM usuario_alcance ua WHERE ua.usuario_id = ${u.id} AND ua.planta_id = nv.planta_id
                     AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id))
        ) OR (EXISTS (SELECT 1 FROM programa_mantencion pm WHERE pm.archivo_id = ${id})
              AND ${['preventivo.gestionar', 'orden.ejecutar', 'supervision.panel'].some((c) => u.permisos.has(c))})
          -- Procedimientos de trabajo publicados: los ve todo el personal de planta; los borradores, solo quien los gestiona.
          OR EXISTS (SELECT 1 FROM procedimiento_trabajo pt WHERE pt.archivo_id = ${id}
              AND (pt.estado <> 'BORRADOR' OR ${u.permisos.has('prevencion.procedimientos.gestionar')})
              AND ${['maquinas.ver', 'maquinas.ver_todas'].some((c) => u.permisos.has(c))})
          -- Documentos de un permiso de trabajo: quien lo solicita, lo autoriza o supervisa.
          OR (EXISTS (SELECT 1 FROM permiso_trabajo_archivo pa WHERE pa.archivo_id = ${id})
              AND ${['permiso_trabajo.solicitar', 'permiso_trabajo.aprobar', 'supervision.panel'].some((c) => u.permisos.has(c))})
          -- Documentos de empresas contratistas (seguros, inducciones): quien gestiona o revisa contratistas.
          -- Evidencias de trabajos de contratistas: quien programa, revisa o supervisa trabajos de contratistas.
          OR (EXISTS (SELECT 1 FROM trabajo_contratista_archivo tca WHERE tca.archivo_id = ${id})
              AND ${['contratistas.trabajos.programar', 'contratistas.revisar', 'admin.contratistas.gestionar', 'supervision.panel'].some((c) => u.permisos.has(c))})
          OR (EXISTS (SELECT 1 FROM empresa_contratista_documento ed WHERE ed.archivo_id = ${id})
              AND ${['admin.contratistas.gestionar', 'contratistas.revisar', 'supervision.panel'].some((c) => u.permisos.has(c))}) AS ok`.execute(db);
      if (!visible.rows[0]?.ok) throw noEncontrado('Archivo');
    }
    const contenido = await readFile(join(raiz, a.ruta));
    if (createHash('sha256').update(contenido).digest('hex') !== a.sha256) {
      req.log.error({ archivo: id }, 'Hash de archivo no coincide');
      throw new ErrorSigi(500, 'INTEGRIDAD', 'El archivo no supera la verificación de integridad');
    }
    if (!a.tipo_mime.startsWith('image/')) reply.header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.nombre_original)}`);
    return reply.header('Content-Type', a.tipo_mime).header('Cache-Control', 'private, max-age=3600')
      .header('X-Content-Type-Options', 'nosniff').send(contenido);
  });
};
