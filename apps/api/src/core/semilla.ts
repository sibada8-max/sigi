import { sql } from 'kysely';
import { PERMISOS, ROLES_INICIALES } from '@sigi/shared';
import { enTransaccion, type Db } from './db';
import { HORARIOS_ROTACION, CICLO_ROTACION, ROTACION_ANCLA } from './rotacion';
import { generarPasswordTemporal, hashPassword } from './password';
import { registrarEvento } from './eventos';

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
    // Eléctrica incluye instrumentación (Luis, 2026-12-11): no se crea una especialidad aparte.
    for (const e of [{ codigo: 'ELEC', nombre: 'Eléctrica e instrumentación' }, { codigo: 'MEC', nombre: 'Mecánica' },
      { codigo: 'AUTO', nombre: 'Automatización' }]) {
      await trx.insertInto('especialidad').values(e).onConflict((oc) => oc.column('codigo').doNothing()).execute();
    }
    // Tipos de detención de la sección 5.3 (editables desde administración).
    const esp = async (codigo: string) => (await trx.selectFrom('especialidad').select('id').where('codigo', '=', codigo).executeTakeFirst())?.id ?? null;
    const tipos = [
      { codigo: 'F-ELEC', nombre: 'Falla eléctrica', categoria: 'TECNICA', especialidad_id: await esp('ELEC'), solicitud_modo: 'SIEMPRE', orden: 10 },
      { codigo: 'F-MEC', nombre: 'Falla mecánica', categoria: 'TECNICA', especialidad_id: await esp('MEC'), solicitud_modo: 'SIEMPRE', orden: 20 },
      { codigo: 'F-INST', nombre: 'Falla de instrumentación', categoria: 'TECNICA', especialidad_id: await esp('ELEC'), solicitud_modo: 'SIEMPRE', orden: 30 },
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
    const dep = await trx.insertInto('departamento').values([
      { planta_id: planta.id, nombre: 'Producción' }, { planta_id: planta.id, nombre: 'Mantenimiento' },
      { planta_id: planta.id, nombre: 'Prevención de Riesgos' }, { planta_id: planta.id, nombre: 'Control de calidad' }, { planta_id: planta.id, nombre: 'Gerencia' },
    ]).returning(['id', 'nombre']).execute();
    const id = (n: string) => dep.find((d) => d.nombre === n)!.id;
    await trx.insertInto('puesto_trabajo').values([
      { departamento_id: id('Producción'), nombre: 'Operador de producción' },
      { departamento_id: id('Producción'), nombre: 'Supervisor de turno' },
      { departamento_id: id('Mantenimiento'), nombre: 'Técnico eléctrico' },
      { departamento_id: id('Mantenimiento'), nombre: 'Técnico mecánico' },
      { departamento_id: id('Mantenimiento'), nombre: 'Supervisor de electrocontrol' },
      { departamento_id: id('Mantenimiento'), nombre: 'Supervisor mecánico' },
      { departamento_id: id('Prevención de Riesgos'), nombre: 'Prevencionista de riesgos' },
      { departamento_id: id('Gerencia'), nombre: 'Gerente de planta' },
      { departamento_id: id('Control de calidad'), nombre: 'Inspector de control de calidad' },
    ]).execute();
  });
  await aplicarEstructuraPlanta(db);
  await aplicarRotacionTurnos(db);
  await crearTecnicosDeTurno(db);
  return true;
}

/**
 * Turnos rotativos A, B, C y D con el ciclo de 84 días del calendario de la planta (core/rotacion.ts).
 * Idempotente: convierte los turnos existentes con esos códigos en rotativos, crea los que faltan,
 * y crea la rotación solo si la planta no tiene una activa.
 */
export async function aplicarRotacionTurnos(db: Db, plantaCodigo = 'P1') {
  const cambios: string[] = [];
  await enTransaccion(db, null, async (trx) => {
    const planta = await trx.selectFrom('planta').select('id').where('codigo', '=', plantaCodigo).executeTakeFirst();
    if (!planta) throw new Error(`No existe la planta ${plantaCodigo}`);
    const turnos: Record<string, string> = {};
    for (const c of ['A', 'B', 'C', 'D']) {
      const t = await trx.selectFrom('turno').select(['id', 'rotativo']).where('planta_id', '=', planta.id).where('codigo', '=', c).executeTakeFirst();
      if (t) {
        if (!t.rotativo) {
          await trx.updateTable('turno').set({ rotativo: true, hora_inicio: null, hora_fin: null, nombre: `Turno ${c}`, activo: true }).where('id', '=', t.id).execute();
          cambios.push(`Turno ${c} convertido a rotativo`);
        }
        turnos[c] = t.id;
      } else {
        turnos[c] = (await trx.insertInto('turno').values({ planta_id: planta.id, codigo: c, nombre: `Turno ${c}`, rotativo: true, hora_inicio: null, hora_fin: null })
          .returning('id').executeTakeFirstOrThrow()).id;
        cambios.push(`Turno ${c} creado`);
      }
    }
    // Turnos de horario fijo que no forman parte de la rotación quedan inactivos (no se borran).
    const otros = await trx.updateTable('turno').set({ activo: false }).where('planta_id', '=', planta.id).where('rotativo', '=', false).where('activo', '=', true)
      .returning('codigo').execute();
    for (const o of otros) cambios.push(`Turno fijo ${o.codigo} desactivado`);
    const horarios: Record<string, string> = {};
    for (const h of HORARIOS_ROTACION) {
      const e = await trx.selectFrom('horario_turno').select('id').where('planta_id', '=', planta.id).where('codigo', '=', h.codigo).executeTakeFirst();
      horarios[h.codigo] = e?.id ?? (await trx.insertInto('horario_turno').values({ planta_id: planta.id, ...h }).returning('id').executeTakeFirstOrThrow()).id;
    }
    const activa = await trx.selectFrom('rotacion_turno').select('id').where('planta_id', '=', planta.id).where('activo', '=', true).executeTakeFirst();
    if (!activa) {
      const r = await trx.insertInto('rotacion_turno').values({ planta_id: planta.id, nombre: 'Calendario planta 2026 (ciclo de 84 días)', fecha_ancla: ROTACION_ANCLA, largo_dias: CICLO_ROTACION.length })
        .returning('id').executeTakeFirstOrThrow();
      const filas = CICLO_ROTACION.flatMap((linea, dia) => linea.split(' ').map((p) => p.split('=') as [string, string])
        .filter(([h]) => h !== 'L').map(([h, t]) => ({ rotacion_id: r.id, dia, horario_id: horarios[h]!, turno_id: turnos[t]! })));
      await trx.insertInto('rotacion_dia').values(filas).execute();
      cambios.push(`Rotación de ${CICLO_ROTACION.length} días creada (${filas.length} asignaciones)`);
    }
  });
  return cambios;
}

/**
 * Técnicos de turno indicados por Luis Sibada (2026-12-11). Se crean como usuarios con perfil de técnico,
 * su especialidad, alcance en la planta limitado a su turno (así reciben las alertas cuando su turno trabaja)
 * y la responsabilidad de técnico de turno. Sin contraseña conocida: el administrador debe restablecerla
 * para entregarles el acceso. Nombres, turnos y perfiles se modifican desde Administración.
 */
export const TECNICOS_DE_TURNO = [
  { turno: 'A', tipo: 'TECNICO_ELECTRICO', nombres: 'Nicolás', apellidos: 'Pérez', username: 'nperez' },
  { turno: 'A', tipo: 'TECNICO_MECANICO', nombres: 'Jhonatan', apellidos: 'Pais', username: 'jpais' },
  { turno: 'B', tipo: 'TECNICO_ELECTRICO', nombres: 'Francisco', apellidos: 'Martínez', username: 'fmartinez' },
  { turno: 'B', tipo: 'TECNICO_MECANICO', nombres: 'Benjamin', apellidos: 'Escobar', username: 'bescobar' },
  { turno: 'C', tipo: 'TECNICO_ELECTRICO', nombres: 'Luis', apellidos: 'Sibada', username: 'lsibada' },
  { turno: 'C', tipo: 'TECNICO_MECANICO', nombres: 'Christians', apellidos: 'Angel', username: 'cangel' },
  { turno: 'D', tipo: 'TECNICO_ELECTRICO', nombres: 'Kevin', apellidos: 'Chacón', username: 'kchacon' },
  { turno: 'D', tipo: 'TECNICO_MECANICO', nombres: 'Bernando', apellidos: 'Riquelme', username: 'briquelme' },
] as const;

export async function crearTecnicosDeTurno(db: Db, plantaCodigo = 'P1') {
  const cambios: string[] = [];
  const hashes = await Promise.all(TECNICOS_DE_TURNO.map(() => hashPassword(generarPasswordTemporal() + generarPasswordTemporal())));
  await enTransaccion(db, null, async (trx) => {
    const planta = await trx.selectFrom('planta').select('id').where('codigo', '=', plantaCodigo).executeTakeFirstOrThrow();
    for (const [i, t] of TECNICOS_DE_TURNO.entries()) {
      if (await trx.selectFrom('usuario').select('id').where('username', '=', t.username).executeTakeFirst()) continue;
      const turno = await trx.selectFrom('turno').select('id').where('planta_id', '=', planta.id).where('codigo', '=', t.turno).executeTakeFirstOrThrow();
      const esp = await trx.selectFrom('especialidad').select('id').where('codigo', '=', t.tipo === 'TECNICO_ELECTRICO' ? 'ELEC' : 'MEC').executeTakeFirstOrThrow();
      const rol = await trx.selectFrom('rol').select('id').where('codigo', '=', t.tipo).executeTakeFirstOrThrow();
      const u = await trx.insertInto('usuario').values({ username: t.username, nombres: t.nombres, apellidos: t.apellidos, password_hash: hashes[i]!,
        debe_cambiar_password: true, especialidad_id: esp.id }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('usuario_rol').values({ usuario_id: u.id, rol_id: rol.id }).execute();
      await trx.insertInto('usuario_alcance').values({ usuario_id: u.id, planta_id: planta.id, turno_id: turno.id }).execute();
      await trx.insertInto('responsabilidad').values({ usuario_id: u.id, tipo: t.tipo, planta_id: planta.id, turno_id: turno.id, especialidad_id: esp.id,
        descripcion: `${t.tipo === 'TECNICO_ELECTRICO' ? 'Eléctrico' : 'Mecánico'} de turno ${t.turno}` }).execute();
      await registrarEvento(trx, { tipo: 'USUARIO_CREADO', usuarioId: null, entidad: 'usuario', entidadId: u.id, observaciones: `Técnico de turno ${t.turno} (carga inicial)` });
      cambios.push(`Técnico creado: ${t.nombres} ${t.apellidos} (${t.username}), turno ${t.turno}`);
    }
  });
  return cambios;
}

/**
 * Estructura real de la planta indicada por Luis Sibada (2026-12-11): naves y máquinas.
 * Es idempotente: crea lo que falta y reubica las máquinas existentes (por código) sin borrar nada.
 * Las áreas internas de cada nave aún no están definidas; se usa un área general por nave, editable desde Administración.
 */
export const ESTRUCTURA_PLANTA = [
  { nave: { codigo: 'N1', nombre: 'Nave 1', orden: 10 }, area: { codigo: 'PROD', nombre: 'Producción Nave 1' },
    maquinas: [{ codigo: 'HARTMANN-1', nombre: 'Hartmann 1', produccion_por_gpm: true, piezas_por_golpe: 3 }, { codigo: 'KEYES-2', nombre: 'Keyes 2', produccion_por_gpm: true }] },
  { nave: { codigo: 'N2', nombre: 'Nave 2', orden: 20 }, area: { codigo: 'PROD', nombre: 'Producción Nave 2' },
    maquinas: [{ codigo: 'HARTMANN-2', nombre: 'Hartmann 2', produccion_por_gpm: true, piezas_por_golpe: 4 }, { codigo: 'HARTMANN-3', nombre: 'Hartmann 3', produccion_por_gpm: true, piezas_por_golpe: 4 },
      { codigo: 'TPM-1', nombre: 'TPM 1', unidad_velocidad: 'CICLOS' }, { codigo: 'TPM-2', nombre: 'TPM 2', unidad_velocidad: 'CICLOS' }] },
  { nave: { codigo: 'MC', nombre: 'Módulo de conversión', orden: 100 }, area: { codigo: 'CONV', nombre: 'Conversión' },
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
          // Formatos de fabricación de las Hartmann (migración 016): Tapa 20/30 y Ovo 20/30.
          if (m.codigo.startsWith('HARTMANN')) {
            await sql`INSERT INTO formato_maquina (formato_id, maquina_id)
                      SELECT id, ${mq.id}::uuid FROM formato_fabricacion WHERE codigo IN ('TAPA-20', 'TAPA-30', 'OVO-20', 'OVO-30')
                      ON CONFLICT DO NOTHING`.execute(trx);
          }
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
