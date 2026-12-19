import { sql } from 'kysely';
import { enTransaccion, type Db, type Trx } from '../../core/db';
import { registrarEvento } from '../../core/eventos';
import { crearNotificacion, publicarAviso } from '../notificaciones/servicio';
import { mismoTermino, prepararGrupos, terminosDeTexto, type GruposPreparados, type Termino } from './palabras';

/** Estados en que el aviso sigue vigente (los reportes nuevos se suman a él). */
export const ESTADOS_VIGENTES = ['ABIERTA', 'EN_REVISION', 'EN_CARTA_GANTT'] as const;

export async function configuracionRecurrencia(db: Db | Trx) {
  return db.selectFrom('configuracion_recurrencia').selectAll().executeTakeFirstOrThrow();
}

export async function gruposActivos(db: Db | Trx): Promise<GruposPreparados> {
  const g = await db.selectFrom('recurrencia_grupo').select(['id', 'nombre', 'palabras']).where('activo', '=', true).orderBy('nombre').execute();
  return prepararGrupos(g);
}

/** Palabras del nombre y código de la máquina: no identifican la pieza ("Hartmann 2", "TPM 1"). */
export const palabrasMaquina = (m: { nombre: string; codigo?: string | null }) => `${m.nombre} ${m.codigo ?? ''}`.split(/\s+/).filter(Boolean);

/**
 * Supervisores que reciben el aviso: el supervisor eléctrico (electrocontrol) para fallas eléctricas, de instrumentación
 * o automatización; el mecánico para las mecánicas; ambos si el tipo de falla no tiene especialidad.
 * Se avisa a quien tenga la responsabilidad configurada sobre la máquina y a quien tenga el perfil con alcance sobre ella.
 */
export async function supervisoresRecurrencia(db: Db | Trx, maquinaId: string, especialidadId: string | null): Promise<string[]> {
  const esp = especialidadId ? await db.selectFrom('especialidad').select('codigo').where('id', '=', especialidadId).executeTakeFirst() : null;
  const tipos = !esp ? ['SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO'] : esp.codigo === 'MEC' ? ['SUPERVISOR_MECANICO'] : ['SUPERVISOR_ELECTRICO'];
  const especialidades = especialidadId ? [especialidadId] : [];
  const r = await sql<{ id: string }>`
    SELECT usuario_id AS id FROM sigi_responsables(${maquinaId}::uuid, ${tipos}::text[], ${especialidades}::uuid[])
    UNION
    SELECT u.id FROM usuario u
      JOIN usuario_rol ur ON ur.usuario_id = u.id JOIN rol r ON r.id = ur.rol_id AND r.activo
      JOIN maquina m ON m.id = ${maquinaId}::uuid JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id
     WHERE u.activo AND r.codigo = ANY(${tipos}::text[])
       AND (sigi_tiene_permiso(u.id, 'maquinas.ver_todas') OR EXISTS (
            SELECT 1 FROM usuario_alcance ua WHERE ua.usuario_id = u.id AND ua.planta_id = nv.planta_id
               AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id)))`.execute(db);
  return [...new Set(r.rows.map((x) => x.id))];
}

interface ReporteVentana {
  id: string; codigo: string; detencion_id: string | null; descripcion: string; observaciones: string | null; reportado_en: Date;
}

/** Varios reportes de una misma detención cuentan como una sola repetición. */
const unidades = (fallas: ReporteVentana[]) => new Set(fallas.map((f) => f.detencion_id ?? f.id)).size;

/**
 * Revisa si la falla recién registrada es una repetición. Corre DESPUÉS de confirmar el registro de la falla
 * (si algo falla aquí, la falla igual queda registrada). Devuelve los avisos creados o actualizados.
 */
export async function detectarRecurrencia(db: Db, fallaId: string): Promise<{ creados: string[]; actualizados: string[] }> {
  return enTransaccion(db, null, async (trx) => {
    const salida = { creados: [] as string[], actualizados: [] as string[] };
    const conf = await configuracionRecurrencia(trx);
    if (!conf.activo) return salida;
    const f = await trx.selectFrom('falla as f').innerJoin('tipo_detencion as t', 't.id', 'f.tipo_detencion_id').innerJoin('maquina as m', 'm.id', 'f.maquina_id')
      .select(['f.id', 'f.maquina_id', 'f.categoria', 'f.requiere_mantenimiento', 'f.descripcion', 'f.observaciones', 'f.reportado_en', 't.especialidad_id', 'm.nombre as maquina', 'm.codigo as maquina_codigo'])
      .where('f.id', '=', fallaId).executeTakeFirst();
    // Solo fallas técnicas (eléctricas, mecánicas...) o que piden mantenimiento.
    if (!f || (f.categoria !== 'TECNICA' && !f.requiere_mantenimiento)) return salida;

    // Un aviso a la vez por máquina (dos reportes simultáneos no crean dos avisos).
    await sql`SELECT pg_advisory_xact_lock(735003, hashtext(${f.maquina_id}))`.execute(trx);

    const grupos = await gruposActivos(trx);
    const ignorar = [...conf.palabras_ignoradas, ...palabrasMaquina({ nombre: f.maquina, codigo: f.maquina_codigo })];
    const terminosDe = (x: { descripcion: string; observaciones: string | null }) => terminosDeTexto(`${x.descripcion} ${x.observaciones ?? ''}`, grupos, ignorar);
    const propios = terminosDe(f);
    if (!propios.length) return salida;

    // Reportes de la misma máquina y especialidad dentro de la ventana (hasta la hora de esta falla).
    const ventana = await trx.selectFrom('falla as x').innerJoin('tipo_detencion as t', 't.id', 'x.tipo_detencion_id')
      .select(['x.id', 'x.codigo', 'x.detencion_id', 'x.descripcion', 'x.observaciones', 'x.reportado_en'])
      .where('x.maquina_id', '=', f.maquina_id)
      .where(sql<boolean>`t.especialidad_id IS NOT DISTINCT FROM ${f.especialidad_id}::uuid`)
      .where((eb) => eb.or([eb('x.categoria', '=', 'TECNICA'), eb('x.requiere_mantenimiento', '=', true)]))
      // La hora se compara en la base (con microsegundos), no con la copia en JavaScript.
      .where(sql<boolean>`x.reportado_en <= (SELECT reportado_en FROM falla WHERE id = ${fallaId}::uuid)`)
      .where(sql<boolean>`x.reportado_en > (SELECT reportado_en FROM falla WHERE id = ${fallaId}::uuid) - make_interval(hours => ${conf.ventana_horas})`)
      .orderBy('x.reportado_en').execute();
    const conTerminos = ventana.map((x) => ({ ...x, terminos: terminosDe(x) }));

    const vigentes = await trx.selectFrom('falla_recurrente').selectAll()
      .where('maquina_id', '=', f.maquina_id).where(sql<boolean>`especialidad_id IS NOT DISTINCT FROM ${f.especialidad_id}::uuid`)
      .where('estado', 'in', [...ESTADOS_VIGENTES]).forUpdate().execute();
    // Reportes que ya formaron un aviso cerrado o descartado del mismo término: después del cierre se cuenta desde cero.
    const yaAvisados = await trx.selectFrom('falla_recurrente_falla as rf').innerJoin('falla_recurrente as r', 'r.id', 'rf.falla_recurrente_id')
      .select(['rf.falla_id', 'r.termino']).where('r.maquina_id', '=', f.maquina_id).where('r.estado', 'in', ['CERRADA', 'DESCARTADA'])
      .where('rf.falla_id', 'in', ventana.length ? ventana.map((x) => x.id) : ['00000000-0000-0000-0000-000000000000']).execute();

    // Candidatos: por cada término de esta falla, los reportes de la ventana que lo mencionan.
    const candidatos = propios.map((t) => {
      const fallas = conTerminos.filter((x) => x.terminos.some((o) => mismoTermino(o.clave, t.clave))
        && !yaAvisados.some((y) => y.falla_id === x.id && mismoTermino(y.termino, t.clave)));
      const palabras = new Set(t.palabras);
      for (const x of fallas) for (const o of x.terminos) if (mismoTermino(o.clave, t.clave)) for (const p of o.palabras) palabras.add(p);
      return { termino: t, fallas, palabras: [...palabras] };
    }).sort((a, b) => Number(b.termino.clave.startsWith('g:')) - Number(a.termino.clave.startsWith('g:')) || unidades(b.fallas) - unidades(a.fallas));

    const cubiertos: Set<string>[] = [];
    const cubierto = (ids: string[]) => cubiertos.some((c) => ids.every((id) => c.has(id)));
    for (const c of candidatos) {
      const ids = c.fallas.map((x) => x.id);
      if (!ids.length || cubierto(ids)) continue;
      const aviso = vigentes.find((v) => mismoTermino(v.termino, c.termino.clave));
      if (aviso) {
        const previas = (await trx.selectFrom('falla_recurrente_falla').select('falla_id').where('falla_recurrente_id', '=', aviso.id).execute()).map((x) => x.falla_id);
        const nuevas = ids.filter((id) => !previas.includes(id));
        if (nuevas.length) {
          await trx.insertInto('falla_recurrente_falla').values(nuevas.map((id) => ({ falla_recurrente_id: aviso.id, falla_id: id }))).execute();
          const todas = await trx.selectFrom('falla_recurrente_falla as rf').innerJoin('falla as x', 'x.id', 'rf.falla_id')
            .select(['x.id', 'x.detencion_id', 'x.reportado_en']).where('rf.falla_recurrente_id', '=', aviso.id).execute();
          const cantidad = new Set(todas.map((x) => x.detencion_id ?? x.id)).size;
          await trx.updateTable('falla_recurrente').set({
            cantidad, ultima_en: sql`greatest(ultima_en, ${f.reportado_en}::timestamptz)` as never, palabras: [...new Set([...aviso.palabras, ...c.palabras])],
          }).where('id', '=', aviso.id).execute();
          await registrarEvento(trx, { tipo: 'FALLA_RECURRENTE_REPETIDA', usuarioId: null, entidad: 'falla_recurrente', entidadId: aviso.id, maquinaId: f.maquina_id,
            observaciones: `${aviso.codigo} · ${aviso.nombre}: ${cantidad} repeticiones`, datos: { falla_id: fallaId, cantidad } });
          await publicarAviso(trx, { t: 'falla_recurrente', id: aviso.id });
          salida.actualizados.push(aviso.id);
          cubiertos.push(new Set([...previas, ...ids]));
        } else cubiertos.push(new Set(previas));
        continue;
      }
      const cantidad = unidades(c.fallas);
      if (cantidad <= conf.repeticiones_permitidas) continue;
      const id = await crearAviso(trx, { maquinaId: f.maquina_id, maquina: f.maquina, especialidadId: f.especialidad_id, termino: c.termino,
        palabras: c.palabras, fallas: c.fallas, cantidad, ventanaHoras: conf.ventana_horas, permitidas: conf.repeticiones_permitidas });
      salida.creados.push(id);
      cubiertos.push(new Set(ids));
    }
    return salida;
  });
}

async function crearAviso(trx: Trx, d: {
  maquinaId: string; maquina: string; especialidadId: string | null; termino: Termino; palabras: string[]; fallas: ReporteVentana[];
  cantidad: number; ventanaHoras: number; permitidas: number;
}) {
  const codigo = (await sql<{ c: string }>`SELECT sigi_siguiente_codigo('REC') AS c`.execute(trx)).rows[0]!.c;
  const nombre = d.termino.clave.startsWith('g:') ? d.termino.nombre : d.termino.nombre.charAt(0).toUpperCase() + d.termino.nombre.slice(1);
  const r = await trx.insertInto('falla_recurrente').values({
    codigo, maquina_id: d.maquinaId, especialidad_id: d.especialidadId, termino: d.termino.clave, nombre, palabras: d.palabras,
    cantidad: d.cantidad, primera_en: d.fallas[0]!.reportado_en, ultima_en: d.fallas[d.fallas.length - 1]!.reportado_en,
    ventana_horas: d.ventanaHoras, repeticiones_permitidas: d.permitidas,
  }).returning('id').executeTakeFirstOrThrow();
  await trx.insertInto('falla_recurrente_falla').values(d.fallas.map((x) => ({ falla_recurrente_id: r.id, falla_id: x.id }))).execute();
  const esp = d.especialidadId ? (await trx.selectFrom('especialidad').select('nombre').where('id', '=', d.especialidadId).executeTakeFirst())?.nombre : null;
  await registrarEvento(trx, { tipo: 'FALLA_RECURRENTE_DETECTADA', usuarioId: null, entidad: 'falla_recurrente', entidadId: r.id, maquinaId: d.maquinaId,
    observaciones: `${codigo} · ${nombre} en ${d.maquina}: ${d.cantidad} veces en ${d.ventanaHoras} h`,
    datos: { termino: d.termino.clave, palabras: d.palabras, fallas: d.fallas.map((x) => x.codigo), especialidad: esp ?? null } });
  const destinatarios = await supervisoresRecurrencia(trx, d.maquinaId, d.especialidadId);
  const dias = d.ventanaHoras % 24 === 0 ? `${d.ventanaHoras / 24} día${d.ventanaHoras === 24 ? '' : 's'}` : `${d.ventanaHoras} horas`;
  const ejemplos = [...new Set(d.fallas.map((x) => `"${x.descripcion.slice(0, 60)}"`))].slice(0, 3).join(', ');
  await crearNotificacion(trx, {
    tipo: 'FALLA_RECURRENTE', maquinaId: d.maquinaId, prioridad: 'ALTA', fallaRecurrenteId: r.id,
    titulo: `Falla recurrente · ${d.maquina} · ${nombre}`,
    cuerpo: `${nombre}${esp ? ` (${esp})` : ''} se repitió ${d.cantidad} veces en ${dias} en ${d.maquina}. Reportes: ${ejemplos}. `
      + 'Inclúyala en la carta Gantt o revísela a fondo.',
    destinatarios: destinatarios.map((usuarioId) => ({ usuarioId, motivo: 'RESPONSABLE' as const })),
  });
  if (!destinatarios.length) {
    await registrarEvento(trx, { tipo: 'FALLA_RECURRENTE_SIN_SUPERVISOR', usuarioId: null, entidad: 'falla_recurrente', entidadId: r.id, maquinaId: d.maquinaId,
      observaciones: 'No hay supervisor eléctrico o mecánico con alcance sobre la máquina; el aviso queda en la lista de fallas recurrentes' });
  }
  return r.id;
}
