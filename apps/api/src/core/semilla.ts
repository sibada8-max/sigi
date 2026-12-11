import { sql } from 'kysely';
import { PERMISOS, ROLES_INICIALES } from '@sigi/shared';
import { enTransaccion, type Db } from './db';
import { registrarEvento } from './eventos';
import { hashPassword } from './password';

/**
 * Datos base obligatorios: catálogo de permisos y perfiles iniciales (sección 4.1).
 * Es idempotente: actualiza el catálogo de permisos y crea los perfiles que falten,
 * sin sobrescribir los permisos que el administrador haya ajustado en perfiles existentes.
 */
export async function semillaBase(db: Db) {
  await enTransaccion(db, null, async (trx) => {
    const previos = new Set((await trx.selectFrom('permiso').select('codigo').execute()).map((p) => p.codigo));
    for (const p of PERMISOS) {
      await trx.insertInto('permiso').values({ codigo: p.codigo, modulo: p.modulo, descripcion: p.descripcion, etapa: p.etapa })
        .onConflict((oc) => oc.column('codigo').doUpdateSet({ modulo: p.modulo, descripcion: p.descripcion, etapa: p.etapa })).execute();
    }
    const nuevos = PERMISOS.map((p) => p.codigo).filter((c) => !previos.has(c));
    for (const r of ROLES_INICIALES) {
      const existe = await trx.selectFrom('rol').select(['id', 'es_sistema']).where('codigo', '=', r.codigo).executeTakeFirst();
      if (existe) {
        // Un permiso que aparece en una etapa nueva se agrega a los perfiles iniciales que lo incluyen.
        // Los permisos ya existentes no se tocan, para respetar los ajustes del administrador.
        const agregar = previos.size ? r.permisos.filter((c) => nuevos.includes(c)) : [];
        if (existe.es_sistema && agregar.length) {
          await trx.insertInto('rol_permiso').values(agregar.map((c) => ({ rol_id: existe.id, permiso_codigo: c })))
            .onConflict((oc) => oc.doNothing()).execute();
        }
        continue;
      }
      const rol = await trx.insertInto('rol').values({ codigo: r.codigo, nombre: r.nombre, descripcion: r.descripcion, es_sistema: true })
        .returning('id').executeTakeFirstOrThrow();
      if (r.permisos.length) {
        await trx.insertInto('rol_permiso').values(r.permisos.map((p) => ({ rol_id: rol.id, permiso_codigo: p }))).execute();
      }
    }
    for (const e of [{ codigo: 'ELEC', nombre: 'Eléctrica' }, { codigo: 'MEC', nombre: 'Mecánica' },
      { codigo: 'INST', nombre: 'Instrumentación' }, { codigo: 'AUTO', nombre: 'Automatización' }]) {
      await trx.insertInto('especialidad').values(e).onConflict((oc) => oc.column('codigo').doNothing()).execute();
    }
    // Tipos de detención de la sección 5.3 (editables desde administración).
    const esp = async (codigo: string) => (await trx.selectFrom('especialidad').select('id').where('codigo', '=', codigo).executeTakeFirst())?.id ?? null;
    const tipos = [
      { codigo: 'F-ELEC', nombre: 'Falla eléctrica', categoria: 'TECNICA', especialidad_id: await esp('ELEC'), solicitud_modo: 'SIEMPRE', orden: 10 },
      { codigo: 'F-MEC', nombre: 'Falla mecánica', categoria: 'TECNICA', especialidad_id: await esp('MEC'), solicitud_modo: 'SIEMPRE', orden: 20 },
      { codigo: 'F-INST', nombre: 'Falla de instrumentación', categoria: 'TECNICA', especialidad_id: await esp('INST'), solicitud_modo: 'SIEMPRE', orden: 30 },
      { codigo: 'F-AUTO', nombre: 'Falla de automatización', categoria: 'TECNICA', especialidad_id: await esp('AUTO'), solicitud_modo: 'SIEMPRE', orden: 40 },
      { codigo: 'D-LIMP', nombre: 'Limpieza', categoria: 'OPERACIONAL', especialidad_id: null, solicitud_modo: 'NUNCA', orden: 50 },
      { codigo: 'D-PERS', nombre: 'Falta de personal', categoria: 'OPERACIONAL', especialidad_id: null, solicitud_modo: 'NUNCA', orden: 60 },
      { codigo: 'D-MP', nombre: 'Falta de materia prima', categoria: 'OPERACIONAL', especialidad_id: null, solicitud_modo: 'NUNCA', orden: 70 },
      { codigo: 'D-AJUS', nombre: 'Ajustes operacionales', categoria: 'OPERACIONAL', especialidad_id: null, solicitud_modo: 'NUNCA', orden: 80 },
      { codigo: 'OTROS', nombre: 'Otros', categoria: 'OPERACIONAL', especialidad_id: null, solicitud_modo: 'OPCIONAL', orden: 90 },
    ] as const;
    for (const t of tipos) {
      await trx.insertInto('tipo_detencion').values(t).onConflict((oc) => oc.column('codigo').doNothing()).execute();
    }
  });
}

/** Crea el administrador inicial si no existe ningún usuario. Debe cambiar la contraseña al ingresar. */
export async function crearAdministradorInicial(db: Db, password: string, username = 'admin') {
  const hay = await db.selectFrom('usuario').select('id').limit(1).executeTakeFirst();
  if (hay) return null;
  const rol = await db.selectFrom('rol').select('id').where('codigo', '=', 'ADMIN').executeTakeFirstOrThrow();
  const hash = await hashPassword(password);
  return enTransaccion(db, null, async (trx) => {
    const u = await trx.insertInto('usuario').values({
      username, nombres: 'Administrador', apellidos: 'General', password_hash: hash, debe_cambiar_password: true,
    }).returning('id').executeTakeFirstOrThrow();
    await trx.insertInto('usuario_rol').values({ usuario_id: u.id, rol_id: rol.id }).execute();
    await registrarEvento(trx, { tipo: 'USUARIO_CREADO', usuarioId: null, entidad: 'usuario', entidadId: u.id, observaciones: 'Administrador inicial' });
    return u.id;
  });
}

/**
 * Estructura inicial de la planta con las máquinas del documento maestro (5.1).
 * Los nombres de planta, nave, área y los horarios de turno son supuestos editables desde administración.
 */
export async function semillaPlanta(db: Db) {
  const hay = await db.selectFrom('planta').select('id').limit(1).executeTakeFirst();
  if (hay) return false;
  await enTransaccion(db, null, async (trx) => {
    const planta = await trx.insertInto('planta').values({ codigo: 'P1', nombre: 'Planta Principal' }).returning('id').executeTakeFirstOrThrow();
    for (const t of [
      { codigo: 'A', nombre: 'Turno A (mañana)', hora_inicio: '07:00', hora_fin: '15:00' },
      { codigo: 'B', nombre: 'Turno B (tarde)', hora_inicio: '15:00', hora_fin: '23:00' },
      { codigo: 'C', nombre: 'Turno C (noche)', hora_inicio: '23:00', hora_fin: '07:00' },
    ]) await trx.insertInto('turno').values({ planta_id: planta.id, ...t }).execute();
    const dep = await trx.insertInto('departamento').values([
      { planta_id: planta.id, nombre: 'Producción' }, { planta_id: planta.id, nombre: 'Mantenimiento' },
      { planta_id: planta.id, nombre: 'Prevención de Riesgos' }, { planta_id: planta.id, nombre: 'Gerencia' },
    ]).returning(['id', 'nombre']).execute();
    const id = (n: string) => dep.find((d) => d.nombre === n)!.id;
    await trx.insertInto('puesto_trabajo').values([
      { departamento_id: id('Producción'), nombre: 'Operador de producción' },
      { departamento_id: id('Producción'), nombre: 'Supervisor de turno' },
      { departamento_id: id('Mantenimiento'), nombre: 'Técnico eléctrico' },
      { departamento_id: id('Mantenimiento'), nombre: 'Técnico mecánico' },
      { departamento_id: id('Mantenimiento'), nombre: 'Supervisor eléctrico' },
      { departamento_id: id('Mantenimiento'), nombre: 'Supervisor mecánico' },
      { departamento_id: id('Prevención de Riesgos'), nombre: 'Prevencionista de riesgos' },
      { departamento_id: id('Gerencia'), nombre: 'Gerente de planta' },
    ]).execute();
  });
  await aplicarEstructuraPlanta(db);
  return true;
}

/**
 * Estructura real de la planta indicada por Luis Sibada (2026-12-11): naves y máquinas.
 * Es idempotente: crea lo que falta y reubica las máquinas existentes (por código) sin borrar nada.
 * Las áreas internas de cada nave aún no están definidas; se usa un área general por nave, editable desde Administración.
 */
export const ESTRUCTURA_PLANTA = [
  { nave: { codigo: 'N1', nombre: 'Nave 1' }, area: { codigo: 'PROD', nombre: 'Producción Nave 1' },
    maquinas: [{ codigo: 'HARTMANN-1', nombre: 'Hartmann 1' }, { codigo: 'KEYES-2', nombre: 'Keyes 2' }] },
  { nave: { codigo: 'N2', nombre: 'Nave 2' }, area: { codigo: 'PROD', nombre: 'Producción Nave 2' },
    maquinas: [{ codigo: 'HARTMANN-2', nombre: 'Hartmann 2' }, { codigo: 'HARTMANN-3', nombre: 'Hartmann 3' },
      { codigo: 'TPM-1', nombre: 'TPM 1' }, { codigo: 'TPM-2', nombre: 'TPM 2' }] },
  { nave: { codigo: 'MC', nombre: 'Módulo de conversión' }, area: { codigo: 'CONV', nombre: 'Conversión' },
    maquinas: [{ codigo: 'PLANCHA-1', nombre: 'Plancha 1' }, { codigo: 'PLANCHA-2', nombre: 'Plancha 2' },
      { codigo: 'IMPRESORA-1', nombre: 'Impresora' }, { codigo: 'IMPRESORA-2', nombre: 'Impresora 2' },
      { codigo: 'ETIQUETADORA-1', nombre: 'Etiquetadora' }] },
] as const;

export async function aplicarEstructuraPlanta(db: Db, plantaCodigo = 'P1') {
  const cambios: string[] = [];
  await enTransaccion(db, null, async (trx) => {
    const planta = await trx.selectFrom('planta').select('id').where('codigo', '=', plantaCodigo).executeTakeFirst();
    if (!planta) throw new Error(`No existe la planta ${plantaCodigo}`);
    for (const g of ESTRUCTURA_PLANTA) {
      let nave = await trx.selectFrom('nave').select('id').where('planta_id', '=', planta.id).where('codigo', '=', g.nave.codigo).executeTakeFirst();
      if (!nave) {
        nave = await trx.insertInto('nave').values({ planta_id: planta.id, ...g.nave }).returning('id').executeTakeFirstOrThrow();
        cambios.push(`Nave creada: ${g.nave.nombre}`);
      }
      let area = await trx.selectFrom('area').select('id').where('nave_id', '=', nave.id).where('codigo', '=', g.area.codigo).executeTakeFirst();
      if (!area) {
        area = await trx.insertInto('area').values({ nave_id: nave.id, ...g.area }).returning('id').executeTakeFirstOrThrow();
        cambios.push(`Área creada: ${g.nave.nombre} · ${g.area.nombre}`);
      }
      for (const m of g.maquinas) {
        const existente = await trx.selectFrom('maquina as m').innerJoin('area as a', 'a.id', 'm.area_id').innerJoin('nave as n', 'n.id', 'a.nave_id')
          .select(['m.id', 'm.area_id']).where('n.planta_id', '=', planta.id).where(sql`upper(m.codigo)`, '=', m.codigo).executeTakeFirst();
        if (!existente) {
          const mq = await trx.insertInto('maquina').values({ area_id: area.id, ...m }).returning('id').executeTakeFirstOrThrow();
          await registrarEvento(trx, { tipo: 'MAQUINA_CREADA', usuarioId: null, entidad: 'maquina', entidadId: mq.id, maquinaId: mq.id, observaciones: 'Estructura de planta' });
          cambios.push(`Máquina creada: ${m.nombre} en ${g.nave.nombre}`);
        } else if (existente.area_id !== area.id) {
          await trx.updateTable('maquina').set({ area_id: area.id }).where('id', '=', existente.id).execute();
          await registrarEvento(trx, { tipo: 'MAQUINA_REUBICADA', usuarioId: null, entidad: 'maquina', entidadId: existente.id, maquinaId: existente.id,
            datos: { area_anterior: existente.area_id, area_nueva: area.id }, observaciones: `Estructura de planta: ${g.nave.nombre}` });
          cambios.push(`Máquina reubicada: ${m.nombre} → ${g.nave.nombre}`);
        }
      }
    }
  });
  return cambios;
}

/** Comprueba si la base ya tiene el esquema (para mensajes claros en la CLI). */
export async function esquemaListo(db: Db) {
  const r = await sql<{ ok: boolean }>`SELECT to_regclass('public.usuario') IS NOT NULL AS ok`.execute(db);
  return r.rows[0]?.ok ?? false;
}
