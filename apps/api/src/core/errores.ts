import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

export class ErrorSigi extends Error {
  constructor(public status: number, public codigo: string, mensaje: string, public detalles?: unknown) {
    super(mensaje);
  }
}

export const noEncontrado = (que = 'Registro') => new ErrorSigi(404, 'NO_ENCONTRADO', `${que} no encontrado`);
export const prohibido = (mensaje = 'No tiene permiso para realizar esta acción') => new ErrorSigi(403, 'PROHIBIDO', mensaje);
export const noAutenticado = () => new ErrorSigi(401, 'NO_AUTENTICADO', 'Debe iniciar sesión');

interface ErrorPg { code?: string; constraint?: string; detail?: string; message: string }

const MENSAJES_RESTRICCION: Record<string, string> = {
  planta_codigo_uk: 'Ya existe una planta con ese código',
  nave_codigo_uk: 'Ya existe una nave con ese código en la planta',
  area_codigo_uk: 'Ya existe un área con ese código en la nave',
  departamento_nombre_uk: 'Ya existe un departamento con ese nombre en la planta',
  puesto_nombre_uk: 'Ya existe un puesto con ese nombre en el departamento',
  especialidad_codigo_uk: 'Ya existe una especialidad con ese código',
  turno_codigo_uk: 'Ya existe un turno con ese código en la planta',
  maquina_codigo_planta_uk: 'Ya existe una máquina con ese código en la planta',
  rol_codigo_uk: 'Ya existe un perfil con ese código',
  usuario_username_uk: 'Ese nombre de usuario ya está en uso',
  usuario_identificacion_uk: 'Ya existe un usuario con esa identificación',
  usuario_email_uk: 'Ya existe un usuario con ese correo',
  usuario_alcance_uk: 'El alcance está repetido',
};

export function manejarError(error: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) {
  if (error instanceof ErrorSigi) {
    const campos = (error.detalles as { campos?: Record<string, string> } | undefined)?.campos;
    return reply.status(error.status).send({ error: { codigo: error.codigo, mensaje: error.message, detalles: error.detalles, ...(campos ? { campos } : {}) } });
  }
  if (error instanceof ZodError) {
    const campos: Record<string, string> = {};
    for (const i of error.issues) campos[i.path.join('.') || '_'] ??= i.message;
    return reply.status(400).send({ error: { codigo: 'VALIDACION', mensaje: 'Revise los datos ingresados', campos } });
  }
  const pgErr = error as ErrorPg;
  switch (pgErr.code) {
    case '23505':
      return reply.status(409).send({ error: { codigo: 'DUPLICADO', mensaje: MENSAJES_RESTRICCION[pgErr.constraint ?? ''] ?? pgErr.message } });
    case '23503':
      return reply.status(409).send({ error: { codigo: 'REFERENCIA', mensaje: 'El registro está relacionado con otros datos o la referencia no existe' } });
    case '23514':
    case '22P02':
    case '22007':
    case '22008':
      return reply.status(400).send({ error: { codigo: 'VALIDACION', mensaje: pgErr.message } });
    case '42501':
      return reply.status(403).send({ error: { codigo: 'PROHIBIDO', mensaje: pgErr.message } });
  }
  const fe = error as FastifyError;
  if (fe.statusCode && fe.statusCode < 500) {
    return reply.status(fe.statusCode).send({ error: { codigo: fe.code ?? 'SOLICITUD_INVALIDA', mensaje: fe.message } });
  }
  req.log.error(error);
  return reply.status(500).send({ error: { codigo: 'INTERNO', mensaje: 'Error interno del servidor' } });
}
