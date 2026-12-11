import type { FastifyPluginAsync } from 'fastify';
import {
  esquemaArea, esquemaDepartamento, esquemaEspecialidad, esquemaMaquina, esquemaNave, esquemaPlanta,
  esquemaPuesto, esquemaResponsabilidad, esquemaTipoDetencion, esquemaTurno,
} from '@sigi/shared';
import { registrarCrud } from './crud';
import { exigirActivo, validarJerarquia } from './validaciones';
import { rutasUsuarios } from './usuarios';
import { rutasRoles } from './roles';

/** Panel de administración (sección 4 del documento maestro). */
export const rutasAdmin: FastifyPluginAsync = async (app) => {
  registrarCrud(app, {
    ruta: 'plantas', tabla: 'planta', entidad: 'Planta', permiso: 'admin.estructura.gestionar', esquema: esquemaPlanta,
    orden: ['nombre'], prefijoEvento: 'PLANTA', genero: 'A',
    hijos: [{ tabla: 'nave', columna: 'planta_id', nombre: 'naves' }, { tabla: 'turno', columna: 'planta_id', nombre: 'turnos' },
      { tabla: 'departamento', columna: 'planta_id', nombre: 'departamentos' }],
  });
  registrarCrud(app, {
    ruta: 'naves', tabla: 'nave', entidad: 'Nave', permiso: 'admin.estructura.gestionar', esquema: esquemaNave,
    orden: ['nombre'], prefijoEvento: 'NAVE', genero: 'A', filtros: ['planta_id'],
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

  await app.register(rutasUsuarios);
  await app.register(rutasRoles);
};
