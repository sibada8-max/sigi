import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { exigirPermiso } from '../../core/acceso';
import { consultaMaquinas } from '../activos/consultas';

/**
 * OEE e indicadores de mantenimiento del sistema de gestión BEST / Plan K2 de CMPC (pedido de Luis, 2026-12-19).
 * Componentes por máquina e intervalo desde sigi_oee_componentes (migración 024); aquí se suman y se calculan las razones.
 * Las razones de un grupo (planta, nave, turno, día, mes) salen de la suma de sus componentes, nunca del promedio de porcentajes.
 */

/** Componentes que entrega sigi_oee_componentes (segundos y cantidades). */
export interface ComponentesOee {
  seg_calendario: number; seg_base: number; seg_planificadas: number; seg_no_planificadas: number; seg_tecnicas: number; fallas_tecnicas: number;
  seg_sin_registro: number; seg_marcha_gpm: number; seg_marcha_nominal: number; golpes: number; golpes_con_nominal: number; golpes_nominales: number;
  piezas: number; piezas_rechazadas: number;
}
const CLAVES: (keyof ComponentesOee)[] = ['seg_calendario', 'seg_base', 'seg_planificadas', 'seg_no_planificadas', 'seg_tecnicas', 'fallas_tecnicas',
  'seg_sin_registro', 'seg_marcha_gpm', 'seg_marcha_nominal', 'golpes', 'golpes_con_nominal', 'golpes_nominales', 'piezas', 'piezas_rechazadas'];
const cero = (): ComponentesOee => Object.fromEntries(CLAVES.map((k) => [k, 0])) as unknown as ComponentesOee;

/** Fila de componentes con la marca de si la máquina tiene OEE completo (producción por GPM y velocidad nominal). */
type Fila = ComponentesOee & { aplica_oee: boolean };

export interface IndicadoresOee {
  /** Tiempo planificado = base − detenciones planificadas; tiempo operativo = planificado − detenciones no planificadas. */
  seg_planificado: number; seg_operativo: number; seg_planificadas: number; seg_no_planificadas: number; seg_tecnicas: number; seg_sin_registro: number;
  fallas_tecnicas: number; golpes: number; piezas: number; piezas_rechazadas: number;
  disponibilidad: number | null; rendimiento: number | null; calidad: number | null; oee: number | null;
  /** Disponibilidad de las máquinas con OEE completo (la que entra en el OEE del grupo). */
  disponibilidad_oee: number | null;
  mtbf_seg: number | null; mttr_seg: number | null;
}

const razon = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : null);

export function sumar(filas: Fila[], soloOee = false): ComponentesOee {
  const s = cero();
  for (const f of filas) if (!soloOee || f.aplica_oee) for (const k of CLAVES) s[k] += Number(f[k]);
  return s;
}

/** Indicadores de un grupo de filas (una máquina, un día, un turno o toda la planta). */
export function indicadores(filas: Fila[]): IndicadoresOee {
  const t = sumar(filas); const o = sumar(filas, true);
  const planificado = (c: ComponentesOee) => Math.max(c.seg_base - c.seg_planificadas, 0);
  const operativo = (c: ComponentesOee) => Math.max(planificado(c) - c.seg_no_planificadas, 0);
  const disponibilidad = razon(operativo(t), planificado(t));
  const disponibilidadOee = razon(operativo(o), planificado(o));
  const rendimiento = o.golpes_nominales > 0 ? razon(o.golpes_con_nominal, o.golpes_nominales) : null;
  const calidad = o.piezas > 0 ? razon(o.piezas - Math.min(o.piezas_rechazadas, o.piezas), o.piezas) : null;
  const hayOee = filas.some((f) => f.aplica_oee) && disponibilidadOee != null;
  // Sin producción (todo el tiempo detenido) el rendimiento no se puede medir, pero el OEE es 0.
  const oee = !hayOee ? null : disponibilidadOee === 0 ? 0
    : rendimiento == null ? null : Math.round(disponibilidadOee! * rendimiento * (calidad ?? 1) * 10000) / 10000;
  return {
    seg_planificado: Math.round(planificado(t)), seg_operativo: Math.round(operativo(t)), seg_planificadas: Math.round(t.seg_planificadas),
    seg_no_planificadas: Math.round(t.seg_no_planificadas), seg_tecnicas: Math.round(t.seg_tecnicas), seg_sin_registro: Math.round(t.seg_sin_registro),
    fallas_tecnicas: t.fallas_tecnicas, golpes: Math.round(t.golpes), piezas: Math.round(t.piezas), piezas_rechazadas: Math.round(t.piezas_rechazadas),
    disponibilidad, rendimiento, calidad, oee, disponibilidad_oee: disponibilidadOee,
    // MTBF: tiempo operativo entre fallas técnicas; MTTR: tiempo detenido por falla técnica (desde el aviso hasta la puesta en marcha).
    mtbf_seg: t.fallas_tecnicas ? Math.round(operativo(t) / t.fallas_tecnicas) : null,
    mttr_seg: t.fallas_tecnicas ? Math.round(t.seg_tecnicas / t.fallas_tecnicas) : null,
  };
}

const agrupar = <T,>(xs: T[], clave: (x: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of xs) { const k = clave(x); const l = m.get(k); if (l) l.push(x); else m.set(k, [x]); }
  return m;
};

export const rutasOee: FastifyPluginAsync = async (app) => {
  const db = app.db;

  /**
   * OEE del día seleccionado y del mes al que pertenece (hasta hoy si está en curso): planta, serie diaria,
   * por máquina y por turno (A, B, C, D según el calendario de la planta), con MTBF y MTTR.
   */
  app.get('/supervision/indicadores/oee', { preHandler: exigirPermiso('supervision.panel', 'indicadores.ver') }, async (req) => {
    const u = req.usuario!;
    const f = z.object({
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      nave_id: z.string().uuid().optional(), maquina_id: z.string().uuid().optional(),
    }).parse(req.query);
    const maquinas = await consultaMaquinas(db, u).clearSelect()
      .select(['m.id', 'm.nombre', 'm.codigo', 'm.produccion_por_gpm', 'm.gpm_nominal', 'm.unidad_velocidad', 'nv.id as nave_id', 'nv.nombre as nave', 'pl.id as planta_id', 'pl.oee_base'])
      .select(sql<boolean>`m.produccion_por_gpm AND (m.gpm_nominal IS NOT NULL OR EXISTS (SELECT 1 FROM formato_maquina fm JOIN formato_fabricacion ff ON ff.id = fm.formato_id
                             WHERE fm.maquina_id = m.id AND ff.activo AND ff.gpm_nominal IS NOT NULL))`.as('aplica_oee'))
      .$if(!!f.nave_id, (q) => q.where('nv.id', '=', f.nave_id!)).$if(!!f.maquina_id, (q) => q.where('m.id', '=', f.maquina_id!))
      .orderBy('nv.nombre').orderBy('m.nombre').execute();
    if (!maquinas.length) return { fecha: f.fecha ?? null, sin_maquinas: true };
    const ids = maquinas.map((m) => m.id);
    const zona = (await sql<{ z: string }>`SELECT sigi_zona_maquina(${ids[0]}::uuid) AS z`.execute(db)).rows[0]!.z;
    const hoy = (await sql<{ d: string }>`SELECT (now() AT TIME ZONE ${zona})::date::text AS d`.execute(db)).rows[0]!.d;
    const fecha = f.fecha && f.fecha <= hoy ? f.fecha : hoy;
    const mesIni = sql`date_trunc('month', ${fecha}::date)::date`;
    const mesFin = sql`least((date_trunc('month', ${fecha}::date) + interval '1 month - 1 day')::date, ${hoy}::date)`;

    // Componentes por máquina y día del mes.
    const porDia = (await sql<ComponentesOee & { maquina_id: string; fecha: string }>`
      WITH dias AS (SELECT g::date AS dia FROM generate_series(${mesIni}, ${mesFin}, interval '1 day') g)
      SELECT m AS maquina_id, d.dia::text AS fecha, c.*
        FROM unnest(${ids}::uuid[]) m CROSS JOIN dias d
        CROSS JOIN LATERAL sigi_oee_componentes(m, (d.dia::timestamp AT TIME ZONE ${zona}), ((d.dia + 1)::timestamp AT TIME ZONE ${zona})) c`.execute(db)).rows;
    // Componentes por máquina y franja de turno (calendario rotativo de la planta, con sus cambios puntuales).
    const porFranja = (await sql<ComponentesOee & { maquina_id: string; fecha: string; turno: string }>`
      SELECT m.id AS maquina_id, cal.fecha::text AS fecha, t.nombre AS turno, c.*
        FROM maquina m JOIN area a ON a.id = m.area_id JOIN nave n ON n.id = a.nave_id
        CROSS JOIN LATERAL sigi_calendario(n.planta_id, ${mesIni}, ${mesFin}) cal
        JOIN turno t ON t.id = cal.turno_id
        CROSS JOIN LATERAL sigi_oee_componentes(m.id, (cal.inicio AT TIME ZONE ${zona}), (cal.fin AT TIME ZONE ${zona})) c
       WHERE m.id = ANY(${ids}::uuid[]) AND (cal.inicio AT TIME ZONE ${zona}) < now()`.execute(db)).rows;

    const aplica = new Map(maquinas.map((m) => [m.id, !!m.aplica_oee]));
    const fila = <T extends ComponentesOee & { maquina_id: string }>(x: T) => ({ ...x, aplica_oee: aplica.get(x.maquina_id)! });
    const dias = porDia.map(fila); const franjas = porFranja.map(fila);
    const delDia = (x: { fecha: string }) => x.fecha === fecha;

    const serie = [...agrupar(dias, (x) => x.fecha)].map(([d, xs]) => ({ fecha: d, ...indicadores(xs) })).sort((a, b) => a.fecha.localeCompare(b.fecha));
    const porMaquinaDias = agrupar(dias, (x) => x.maquina_id);
    const porMaquina = maquinas.map((m) => {
      const xs = porMaquinaDias.get(m.id) ?? [];
      return { maquina_id: m.id, maquina: m.nombre, nave: m.nave, produccion_por_gpm: m.produccion_por_gpm, gpm_nominal: m.gpm_nominal == null ? null : Number(m.gpm_nominal), unidad_velocidad: m.unidad_velocidad,
        aplica_oee: !!m.aplica_oee, dia: indicadores(xs.filter(delDia)), mes: indicadores(xs) };
    });
    const porTurno = [...agrupar(franjas, (x) => x.turno)].map(([turno, xs]) => {
      const hoyXs = xs.filter(delDia);
      return { turno, dia: hoyXs.length ? indicadores(hoyXs) : null, mes: indicadores(xs) };
    }).sort((a, b) => a.turno.localeCompare(b.turno));

    return {
      fecha, hoy, mes_desde: serie[0]?.fecha ?? fecha, mes_hasta: serie.at(-1)?.fecha ?? fecha, mes_en_curso: fecha.slice(0, 7) === hoy.slice(0, 7),
      base: maquinas[0]!.oee_base,
      dia: indicadores(dias.filter(delDia)), mes: indicadores(dias), serie, por_maquina: porMaquina, por_turno: porTurno,
      sin_velocidad_nominal: maquinas.filter((m) => m.produccion_por_gpm && !m.aplica_oee).map((m) => m.nombre),
    };
  });
};
