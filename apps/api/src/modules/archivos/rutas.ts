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
function detectarImagen(b: Buffer): { mime: string; ext: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

/**
 * Archivos de evidencia (fotografías). Etapa 2: imágenes JPEG, PNG o WebP.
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
    const tipo = detectarImagen(datos);
    if (!tipo) throw new ErrorSigi(400, 'VALIDACION', 'Solo se aceptan fotografías JPEG, PNG o WebP');
    const sha256 = createHash('sha256').update(datos).digest('hex');
    const ahora = new Date();
    const relativa = join(String(ahora.getUTCFullYear()), String(ahora.getUTCMonth() + 1).padStart(2, '0'), `${randomUUID()}.${tipo.ext}`);
    await mkdir(join(raiz, relativa, '..'), { recursive: true });
    await writeFile(join(raiz, relativa), datos, { flag: 'wx', mode: 0o640 });
    const fila = await enTransaccion(db, u.id, async (trx) => {
      const a = await trx.insertInto('archivo').values({
        nombre_original: (parte.filename || 'foto').slice(0, 200), tipo_mime: tipo.mime, tamano_bytes: datos.length, sha256, ruta: relativa, subido_por: u.id,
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
        SELECT EXISTS (
          SELECT 1 FROM falla f
            JOIN maquina m ON m.id = f.maquina_id
            JOIN area ar ON ar.id = m.area_id
            JOIN nave nv ON nv.id = ar.nave_id
           WHERE f.foto_id = ${id}
             AND (${u.permisos.has('maquinas.ver_todas')} OR EXISTS (
                  SELECT 1 FROM usuario_alcance ua WHERE ua.usuario_id = ${u.id} AND ua.planta_id = nv.planta_id
                     AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id)))
        ) AS ok`.execute(db);
      if (!visible.rows[0]?.ok) throw noEncontrado('Archivo');
    }
    const contenido = await readFile(join(raiz, a.ruta));
    if (createHash('sha256').update(contenido).digest('hex') !== a.sha256) {
      req.log.error({ archivo: id }, 'Hash de archivo no coincide');
      throw new ErrorSigi(500, 'INTEGRIDAD', 'El archivo no supera la verificación de integridad');
    }
    return reply.header('Content-Type', a.tipo_mime).header('Cache-Control', 'private, max-age=3600')
      .header('X-Content-Type-Options', 'nosniff').send(contenido);
  });
};
