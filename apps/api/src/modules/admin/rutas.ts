import type { FastifyPluginAsync } from 'fastify';
import {
  esquemaArea, esquemaDepartamento, esquemaEspecialidad, esquemaMaquina, esquemaNave, esquemaPlanta,
  esquemaPuesto, esquemaRepuesto, esquemaResponsabilidad, esquemaTipoDetencion, esquemaTurno,
} from '@sigi/shared';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';
import { enTransaccion } from '../../core/db';
import { ErrorSigi } from '../../core/errores';
import { registrarEvento } from '../../core/eventos';
import { registrarCrud } from './crud';
import { exigirActivo, validarJerarquia } from './validaciones';
import { rutasUsuarios } from './usuarios';
import { rutasRoles } from './roles';

/** Panel de administración (sección 4 del documento maestro). */
export const rutasAdmin: FastifyPluginAsync = async (app) => {
  const { db } = app;
  registrarCrud(app, {
    ruta: 'plantas', tabla: 'planta', entidad: 'Planta', permiso: 'admin.estructura.gestionar', esquema: esquemaPlanta,
    orden: ['nombre'], prefijoEvento: 'PLANTA', genero: 'A',
    hijos: [{ tabla: 'nave', columna: 'planta_id', nombre: 'naves' }, { tabla: 'turno', columna: 'planta_id', nombre: 'turnos' },
      { tabla: 'departamento', columna: 'planta_id', nombre: 'departamentos' }],
  });
  registrarCrud(app, {
    ruta: 'naves', tabla: 'nave', entidad: 'Nave', permiso: 'admin.estructura.gestionar', esquema: esquemaNave,
    orden: ['orden', 'nombre'], prefijoEvento: 'NAVE', genero: 'A', filtros: ['planta_id'],
    hijos: [{ tabla: 'area', columna: 'nave_id', nombre: 'áreas' }],
    validar: async (trx, d) => exigirActivo(trx, 'planta', d.planta_id, 'La planta'),
  });
  registrarCrud(app, {
    ruta: 'areas', tabla: 'area', entidad: 'Área', permiso: 'admin.estructura.gestionar', esquema: esquemaArea,
    orden: ['nombre'], prefijoEvento: 'AREA', genero: 'A', filtros: ['nave_id'],
    hijos: [{ tabla: 'maquina', columna: 'area_id', nombre: 'máquinas' }],
    validar: async (trx, d) => exigirActivo(trx, 'nave', d.nave_id, 'La nave'),
  });
  registrarCrud(app, {
    ruta: 'departamentos', tabla: 'departamento', entidad: 'Departamento', permiso: 'admin.estructura.gestionar',
    esquema: esquemaDepartamento, orden: ['nombre'], prefijoEvento: 'DEPARTAMENTO', genero: 'O', filtros: ['planta_id'],
    hijos: [{ tabla: 'puesto_trabajo', columna: 'departamento_id', nombre: 'puestos de trabajo' }],
    validar: async (trx, d) => exigirActivo(trx, 'planta', d.planta_id, 'La planta'),
  });
  registrarCrud(app, {
    ruta: 'puestos', tabla: 'puesto_trabajo', entidad: 'Puesto de trabajo', permiso: 'admin.estructura.gestionar',
    esquema: esquemaPuesto, orden: ['nombre'], prefijoEvento: 'PUESTO', genero: 'O', filtros: ['departamento_id'],
    validar: async (trx, d) => exigirActivo(trx, 'departamento', d.departamento_id, 'El departamento'),
  });
  registrarCrud(app, {
    ruta: 'especialidades', tabla: 'especialidad', entidad: 'Especialidad', permiso: 'admin.estructura.gestionar',
    esquema: esquemaEspecialidad, orden: ['nombre'], prefijoEvento: 'ESPECIALIDAD', genero: 'A',
  });
  registrarCrud(app, {
    ruta: 'turnos', tabla: 'turno', entidad: 'Turno', permiso: 'admin.turnos.gestionar', esquema: esquemaTurno,
    orden: ['hora_inicio'], prefijoEvento: 'TURNO', genero: 'O', filtros: ['planta_id'],
    validar: async (trx, d) => exigirActivo(trx, 'planta', d.planta_id, 'La planta'),
  });
  registrarCrud(app, {
    ruta: 'maquinas', tabla: 'maquina', entidad: 'Máquina', permiso: 'admin.maquinas.gestionar', esquema: esquemaMaquina,
    orden: ['nombre'], prefijoEvento: 'MAQUINA', genero: 'A', filtros: ['area_id'],
    maquinaId: (r) => r.id as string,
    validar: async (trx, d) => exigirActivo(trx, 'area', d.area_id, 'El área'),
  });
  registrarCrud(app, {
    ruta: 'responsabilidades', tabla: 'responsabilidad', entidad: 'Responsabilidad', permiso: 'admin.responsabilidades.gestionar',
    esquema: esquemaResponsabilidad, orden: ['tipo'], prefijoEvento: 'RESPONSABILIDAD', genero: 'A',
    filtros: ['usuario_id', 'planta_id', 'area_id', 'maquina_id'],
    maquinaId: (r) => (r.maquina_id as string | null) ?? null,
    validar: async (trx, d) => {
      await exigirActivo(trx, 'usuario', d.usuario_id, 'El usuario');
      await validarJerarquia(trx, d);
    },
  });

  registrarCrud(app, {
    ruta: 'tipos-detencion', tabla: 'tipo_detencion', entidad: 'Tipo de detención', permiso: 'admin.tipos_detencion.gestionar',
    esquema: esquemaTipoDetencion, orden: ['orden', 'nombre'], prefijoEvento: 'TIPO_DETENCION', genero: 'O',
  });

  registrarCrud(app, {
    ruta: 'repuestos', tabla: 'repuesto', entidad: 'Repuesto', permiso: 'repuestos.gestionar', permisosLectura: ['solicitud.atender'],
    esquema: esquemaRepuesto, orden: ['nombre'], prefijoEvento: 'REPUESTO', genero: 'O',
  });

  /** Asignación de máquinas por grupo: mueve varias máquinas a un área (y con ella a su nave) en una sola operación. */
  app.post('/maquinas/mover', { preHandler: exigirPermiso('admin.maquinas.gestionar') }, async (req) => {
    const u = req.usuario!;
    const d = z.object({ maquina_ids: z.array(z.string().uuid()).min(1, 'Seleccione al menos una máquina').max(500), area_id: z.string().uuid('Seleccione el destino') }).parse(req.body);
    return enTransaccion(db, u.id, async (trx) => {
      const area = await trx.selectFrom('area as a').innerJoin('nave as n', 'n.id', 'a.nave_id').select(['a.id', 'a.nombre', 'a.activo', 'n.planta_id', 'n.nombre as nave'])
        .where('a.id', '=', d.area_id).executeTakeFirst();
      if (!area || !area.activo) throw new ErrorSigi(400, 'VALIDACION', 'El área de destino no existe o está desactivada', { campos: { area_id: 'Área inválida' } });
      const maquinas = await trx.selectFrom('maquina as m').innerJoin('area as a', 'a.id', 'm.area_id').innerJoin('nave as n', 'n.id', 'a.nave_id')
        .select(['m.id', 'm.codigo', 'm.area_id', 'n.planta_id']).where('m.id', 'in', d.maquina_ids).execute();
      if (maquinas.length !== new Set(d.maquina_ids).size) throw new ErrorSigi(400, 'VALIDACION', 'Una o más máquinas no existen');
      if (maquinas.some((m) => m.planta_id !== area.planta_id)) throw new ErrorSigi(400, 'VALIDACION', 'Las máquinas solo se pueden mover dentro de su misma planta');
      const mover = maquinas.filter((m) => m.area_id !== area.id);
      for (const m of mover) {
        await trx.updateTable('maquina').set({ area_id: area.id }).where('id', '=', m.id).execute();
        await registrarEvento(trx, { tipo: 'MAQUINA_REUBICADA', usuarioId: u.id, entidad: 'maquina', entidadId: m.id, maquinaId: m.id,
          datos: { area_anterior: m.area_id, area_nueva: area.id }, observaciones: `${area.nave} · ${area.nombre}`, ip: req.ip });
      }
      return { movidas: mover.length, destino: `${area.nave} · ${area.nombre}` };
    });
  });

  await app.register(rutasUsuarios);
  await app.register(rutasRoles);
};
