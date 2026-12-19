import { sql } from 'kysely';
import type { Db, Trx } from '../../core/db';
import { crearNotificacion, prevencionistasDestino, type MotivoDestino } from '../notificaciones/servicio';
import { tecnicosTurnoBloqueo } from './candados';

/**
 * Bloqueo pedido al técnico de turno (v0.16.0, pedido de Luis Sibada, 2026-12-19).
 * Cuando la contratista (o un ejecutor de día) pide el bloqueo, el técnico eléctrico o mecánico de turno que solo bloquea
 * recibe quién lo pide, para qué trabajo y qué equipos debe bloquear; él registra solo los números de candado.
 */

export type Especialidad = 'ELEC' | 'MEC';
export const NOMBRE_ESPECIALIDAD: Record<Especialidad, string> = { ELEC: 'eléctrico', MEC: 'mecánico' };

export interface PuntoABloquear {
  id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string;
  especialidad: Especialidad; obligatorio: boolean; candado: string | null; registrado_por: string | null;
  /** Parte de la máquina del punto (v0.17.0) y si es la parte que interviene este trabajo. */
  parte: string | null; de_la_parte: boolean;
}

/** Texto sin tildes ni mayúsculas, para comparar "Stacker H2" con la parte "stacker". */
const normal = (t: string | null | undefined) => (t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Partes de la máquina que interviene la orden (v0.17.0, Luis Sibada 2026-12-19: "si voy a trabajar en el stacker no es
 * necesario bloquear la moldeadora"). Se reconoce la parte por el equipo de la carta Gantt o, si no, por el título.
 */
/**
 * Otras formas de nombrar cada parte en la carta Gantt y en el plano eléctrico de Hartmann 2/3 (secciones =STOCK, =VACWT,
 * =MM, =DRYING y =AT del plano): "P.Pasta", "moldeador", "secado", "apilador"...
 */
const ALIAS_PARTE: Record<string, string[]> = {
  moldeadora: ['moldeador', 'moldeo', 'formacion', 'moulding machine'], secador: ['secado', 'pre secado', 'dryer', 'drying'],
  stacker: ['apilador', 'stacker line', 'comprimator', 'separador de bandejas'], // Flow-sheet de la Nave 1 (CH-002-PRO-001, líneas Keyes y Hartmann): pulper, pera de vaciado, cajas de nivel y de mezcla,
  // turbo refinador; agua blanca, agua clarificada, clarificador y separador de agua de la bomba de vacío.
  'preparacion de pasta': ['p pasta', 'pasta', 'pulper', 'stock', 'pera de vaciado', 'caja de nivel', 'caja de mezcla', 'turbo refiner', 'turbo refinador', 'refinador', 'turbo separador', 'belcor', 'zaranda', 'despastillador', 'hdc', 'cuba', 'agitador', 'fibersorter', 'fiber sorter', 'clasificador de fibra', 'junk trap', 'trampa de basura'],
  // Presentación de preparación de pasta (Keyes I, Hartmann, Keyes II): disgregación y depuración son áreas aparte,
  // cada equipo con su motor.
  disgregacion: ['pulper', 'pera de vaciado', 'pera', 'p 01', 'b 01'],
  depuracion: ['hdc', 'high density cleaner', 'belcor', 'zaranda', 'harnero', 'despastillador', 'turbo separador', 'clasificador horizontal', 'ch3', 'diabolo', 'diabolo finer', 'cuba', 'agitador', 'fibersorter', 'fiber sorter', 'clasificador de fibra', 'junk trap', 'trampa de basura'],
  'vacio y agua': ['vacio', 'bomba de vacio', 'separador de agua', 'agua blanca', 'agua clarificada', 'clarificador', 'white water'], 'calentador de aire': ['air heater', 'quemador'],
  // TPM (termoformadora de 3 estaciones, plano CMPC-TM1500C-01): formación U1/D1, pre-secado U2/D2, secado U3/D3.
  formacion: ['estacion de formacion', 'formado', 'forming', 'u1', 'd1'], 'pre secado': ['presecado', 'u2', 'd2'], secado: ['u3', 'd3'],
  regadera: ['regaderas', 'rociado', 'spray', 'aspersion'], hidraulica: ['hidraulico', 'hydraulic', 'bomba hidraulica', 'central hidraulica'],
  'pasta y circulacion': ['p pasta', 'pasta', 'circulacion', 'bomba de circulacion', 'slurry'],
};

export function partesDelTrabajo(o: { equipo: string | null; titulo: string }, partes: (string | null)[]): string[] {
  const enEquipo = ` ${normal(o.equipo)} `; const enTitulo = ` ${normal(o.titulo)} `;
  const unicas = [...new Set(partes.filter((x): x is string => !!x && normal(x).length > 1))];
  const nombres = (x: string) => [normal(x), ...(ALIAS_PARTE[normal(x)] ?? [])];
  // Se buscan primero los nombres más largos y se tachan del texto, para que "pre secado" no cuente también como "secado".
  const en = (texto: string) => {
    const hallados = new Set<string>(); let t = texto;
    const pares = unicas.flatMap((x) => nombres(x).map((n) => ({ x, n }))).sort((a, b) => b.n.length - a.n.length);
    for (const { x, n } of pares) if (t.includes(` ${n} `)) { hallados.add(x); t = t.split(` ${n} `).join('  '); }
    return unicas.filter((x) => hallados.has(x));
  };
  const porEquipo = en(enEquipo);
  return porEquipo.length ? porEquipo : en(enTitulo);
}

/**
 * Equipos (bombas, válvulas, interruptores: puntos de aislamiento) que hay que bloquear para la orden, un candado por cada
 * uno. Luis Sibada, 2026-12-19: la cantidad de candados la define el procedimiento del prevencionista; si aún no hay
 * procedimiento con equipos, el técnico de turno indica qué bloquea y prevención lo revisa al autorizar. En ese caso se
 * ofrecen como sugerencia los puntos de la ficha de la máquina (no obligatorios) y el técnico puede agregar otros.
 */
export async function puntosABloquear(db: Db | Trx, ordenId: string, permisoId?: string | null): Promise<{ origen: 'PROCEDIMIENTO' | 'TECNICO'; puntos: PuntoABloquear[]; partes: string[] }> {
  const registro = permisoId
    ? sql<string | null>`(SELECT b.candado FROM loto_punto_bloqueo b WHERE b.permiso_loto_id = ${permisoId}::uuid AND b.punto_id = pa.id)`
    : sql<string | null>`NULL::text`;
  const quien = permisoId
    ? sql<string | null>`(SELECT u.nombres || ' ' || u.apellidos FROM loto_punto_bloqueo b JOIN usuario u ON u.id = b.registrado_por WHERE b.permiso_loto_id = ${permisoId}::uuid AND b.punto_id = pa.id)`
    : sql<string | null>`NULL::text`;
  const delProcedimiento = await db.selectFrom('orden_trabajo as o')
    .innerJoin('procedimiento_trabajo as pr', (j) => j.onRef('pr.familia_id', '=', 'o.procedimiento_familia_id').on('pr.estado', '=', 'VIGENTE'))
    .innerJoin('procedimiento_punto as pp', 'pp.procedimiento_id', 'pr.id')
    .innerJoin('punto_aislamiento as pa', (j) => j.onRef('pa.id', '=', 'pp.punto_id').onRef('pa.maquina_id', '=', 'o.maquina_id').on('pa.activo', '=', true))
    .select(['pa.id', 'pa.codigo', 'pa.tipo_energia', 'pa.descripcion', 'pa.ubicacion', 'pa.dispositivo', 'pa.parte',
      sql<Especialidad>`sigi_especialidad_energia(pa.tipo_energia)`.as('especialidad'), sql<boolean>`true`.as('obligatorio'), sql<boolean>`true`.as('de_la_parte'),
      registro.as('candado'), quien.as('registrado_por')])
    .where('o.id', '=', ordenId).orderBy('pa.orden').orderBy('pa.codigo').execute();
  if (delProcedimiento.length) return { origen: 'PROCEDIMIENTO', puntos: delProcedimiento, partes: [] };
  // Sin procedimiento con equipos: los puntos de la parte de la máquina que se interviene (obligatorios si prevención marcó
  // la ficha como obligatoria) y el técnico de turno decide qué más bloquear. Las demás partes no se bloquean.
  const o = await db.selectFrom('orden_trabajo as o').leftJoin('maquina_ficha_loto as f', 'f.maquina_id', 'o.maquina_id')
    .select(['o.equipo', 'o.titulo', 'f.obligatoria']).where('o.id', '=', ordenId).executeTakeFirstOrThrow();
  const ficha = await db.selectFrom('orden_trabajo as o').innerJoin('punto_aislamiento as pa', 'pa.maquina_id', 'o.maquina_id')
    .select(['pa.id', 'pa.codigo', 'pa.tipo_energia', 'pa.descripcion', 'pa.ubicacion', 'pa.dispositivo', 'pa.parte',
      sql<Especialidad>`sigi_especialidad_energia(pa.tipo_energia)`.as('especialidad'),
      registro.as('candado'), quien.as('registrado_por')])
    .where('o.id', '=', ordenId).where('pa.activo', '=', true).orderBy('pa.orden').orderBy('pa.codigo').execute();
  const partes = partesDelTrabajo(o, ficha.map((x) => x.parte));
  const esDeLaParte = (x: { parte: string | null }) => !!x.parte && partes.some((q) => normal(q) === normal(x.parte));
  const puntos = ficha.map((x) => ({ ...x, de_la_parte: esDeLaParte(x), obligatorio: !!o.obligatoria && esDeLaParte(x) }))
    // Primero la parte que se interviene.
    .sort((a, b) => Number(b.de_la_parte) - Number(a.de_la_parte));
  return { origen: 'TECNICO', puntos, partes };
}

/** Una línea por punto: "E-01 Interruptor principal · Tablero TG-1 (candado y tarjeta)". */
export const textoPunto = (p: Pick<PuntoABloquear, 'codigo' | 'descripcion' | 'ubicacion' | 'dispositivo'>) =>
  `${p.codigo} ${p.descripcion}${p.ubicacion ? ` · ${p.ubicacion}` : ''}${p.dispositivo ? ` (${p.dispositivo})` : ''}`;

/** Quién pide el bloqueo y para qué trabajo: la contratista (responsable y empresa) o quien lo pidió en la planta. */
export async function solicitanteBloqueo(db: Db | Trx, ordenId: string) {
  const o = await db.selectFrom('orden_trabajo as o').innerJoin('maquina as m', 'm.id', 'o.maquina_id')
    .select(['o.id', 'o.codigo', 'o.titulo', 'o.tipo', 'o.maquina_id', 'o.responsable_id', 'm.nombre as maquina', 'm.ubicacion'])
    .where('o.id', '=', ordenId).executeTakeFirstOrThrow();
  const ctr = o.tipo === 'CONTRATISTA'
    ? await db.selectFrom('trabajo_contratista as t').innerJoin('empresa_contratista as e', 'e.id', 't.empresa_id').innerJoin('trabajador_contratista as r', 'r.id', 't.responsable_id')
      .select(['t.codigo', 't.ubicacion', 't.bloqueo_solicitado_en', 'e.razon_social as empresa', 'r.rut', sql<string>`r.nombres || ' ' || r.apellidos`.as('responsable'),
        sql<number>`(SELECT count(*)::int FROM trabajo_contratista_trabajador x WHERE x.trabajo_id = t.id)`.as('personas')])
      .where('t.orden_id', '=', ordenId).executeTakeFirst()
    : undefined;
  if (ctr) {
    return { ...o, quien: `${ctr.responsable} (${ctr.empresa})`, empresa: ctr.empresa, contratista: ctr, pedido_en: ctr.bloqueo_solicitado_en,
      ubicacion_trabajo: ctr.ubicacion ?? o.ubicacion };
  }
  const p = await db.selectFrom('permiso_loto as p').innerJoin('usuario as u', 'u.id', 'p.iniciado_por')
    .select(['p.iniciado_en', sql<string>`u.nombres || ' ' || u.apellidos`.as('nombre')])
    .where((eb) => eb.or([eb('p.orden_id', '=', ordenId), eb('p.id', 'in', eb.selectFrom('permiso_loto_orden').select('permiso_loto_id').where('orden_id', '=', ordenId))]))
    .where('p.retiro_declarado_en', 'is', null).orderBy('p.iniciado_en', 'desc').executeTakeFirst();
  return { ...o, quien: p?.nombre ?? null, empresa: null, contratista: null, pedido_en: p?.iniciado_en ?? null, ubicacion_trabajo: o.ubicacion };
}

/**
 * Avisa a cada técnico de turno lo que le toca: quién pide, para qué trabajo y qué equipos de SU especialidad bloquear
 * (eléctrica → eléctrico de turno; neumática, hidráulica, mecánica y demás → mecánico de turno).
 */
export async function avisarBloqueoPedido(trx: Trx, ordenId: string, opciones: { quien: string; excluir?: string[]; trabajoContratistaId?: string; extra?: { usuarioId: string; motivo: MotivoDestino }[] }) {
  const s = await solicitanteBloqueo(trx, ordenId);
  const { puntos, origen, partes } = await puntosABloquear(trx, ordenId);
  const turno = (await tecnicosTurnoBloqueo(trx, s.maquina_id)).filter((x) => !opciones.excluir?.includes(x));
  const esp = turno.length
    ? await trx.selectFrom('usuario as u').innerJoin('especialidad as e', 'e.id', 'u.especialidad_id').select(['u.id', 'e.codigo']).where('u.id', 'in', turno).execute()
    : [];
  const avisados: string[] = [];
  if (origen === 'TECNICO') {
    // Sin procedimiento con equipos: el técnico de turno indica qué bloquea y prevención lo revisa al autorizar.
    const prev = await prevencionistasDestino(trx, s.maquina_id);
    await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'MEDIA',
      titulo: `Bloqueo sin procedimiento con equipos · ${s.maquina} · ${s.codigo}`,
      cuerpo: `${opciones.quien} pidió el bloqueo para "${s.titulo}". No hay procedimiento con los equipos a bloquear: el técnico de turno indicará qué bloquea (un candado por equipo) y usted lo revisa en terreno al autorizar. Para los próximos trabajos, cargue los equipos en el procedimiento (tarea tipo).`,
      destinatarios: prev.map((x) => ({ usuarioId: x, motivo: 'PREVENCION' as const })) });
    for (const codigo of ['ELEC', 'MEC'] as const) {
      const ids = esp.filter((x) => x.codigo === codigo).map((x) => x.id);
      if (!ids.length) continue;
      const sugeridos = puntos.filter((p) => p.especialidad === codigo && (!partes.length || p.de_la_parte));
      await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'ALTA', requiereReconocimiento: true,
        titulo: `Bloqueo pedido por ${opciones.quien} · ${s.maquina} · ${s.codigo}`,
        cuerpo: `Solicita: ${opciones.quien}. Trabajo: "${s.titulo}" (${s.codigo}${s.contratista ? ` · ${s.contratista.codigo}` : ''})${s.ubicacion_trabajo ? ` en ${s.ubicacion_trabajo}` : ''}. No hay procedimiento con los equipos a bloquear: usted indica en SIGI qué equipos bloquea, con un candado por cada uno.${partes.length ? ` Se interviene solo ${partes.join(' y ')}: bloquee esa parte, no la máquina entera.` : ''}${sugeridos.length ? ` ${partes.length ? `Puntos de ${partes.join(' y ')}` : 'Ficha de la máquina'}${sugeridos.some((p) => p.obligatorio) ? ' (obligatorios)' : ''}: ${sugeridos.map(textoPunto).join('; ')}.` : ''}`,
        destinatarios: ids.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })) });
      avisados.push(...ids);
    }
  }
  for (const codigo of ['ELEC', 'MEC'] as const) {
    if (origen !== 'PROCEDIMIENTO') break;
    const ids = esp.filter((x) => x.codigo === codigo).map((x) => x.id);
    const mios = puntos.filter((p) => p.especialidad === codigo);
    // Solo se avisa a la especialidad que tiene equipos que bloquear.
    if (!ids.length || !mios.length) continue;
    const equipos = `Bloquee (un candado por equipo): ${mios.map(textoPunto).join('; ')}.`;
    await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'ALTA', requiereReconocimiento: true,
      titulo: `Bloqueo pedido por ${opciones.quien} · ${s.maquina} · ${s.codigo}`,
      cuerpo: `Solicita: ${opciones.quien}. Trabajo: "${s.titulo}" (${s.codigo}${s.contratista ? ` · ${s.contratista.codigo}` : ''})${s.ubicacion_trabajo ? ` en ${s.ubicacion_trabajo}` : ''}. ${equipos} Usted solo registra el número de candado de cada uno en SIGI.`,
      destinatarios: ids.map((x) => ({ usuarioId: x, motivo: 'RESPONSABLE' as const })) });
    avisados.push(...ids);
  }
  if (opciones.extra?.length) {
    await crearNotificacion(trx, { tipo: 'SOLICITUD_BLOQUEO', ordenId, trabajoContratistaId: opciones.trabajoContratistaId, maquinaId: s.maquina_id, prioridad: 'ALTA',
      titulo: `Bloqueo pedido por ${opciones.quien} · ${s.maquina} · ${s.codigo}`,
      cuerpo: `${opciones.quien} pidió el bloqueo para "${s.titulo}". Se avisó a ${avisados.length} técnico(s) de turno con los equipos a bloquear.`,
      destinatarios: opciones.extra.filter((x) => !avisados.includes(x.usuarioId)) });
  }
  return avisados;
}
