import { sql } from 'kysely';
import type { UsuarioSesion } from '../../core/acceso';
import type { Db } from '../../core/db';
import { noEncontrado } from '../../core/errores';
import { consultaMaquinas } from '../activos/consultas';
import { tareaDeFamilia } from './tarea-tipo';

/** Hora de la orden (carta Gantt), columna time o null. */
const horaSql = (col: string) => sql.raw(col);

/**
 * Llenado automático del permiso de trabajo (v0.12.0, pedido de Luis: "que la mayor parte de la información se coloque en
 * automático"). Con lo que SIGI ya sabe de la falla u orden arma la propuesta: trabajo a realizar, lugar exacto, fechas,
 * departamento, personal propio o contratista, trabajadores, N° APTS de otro permiso del mismo trabajo y, para el tipo
 * elegido, las medidas que prevención dejó en N/A en la tarea tipo y el examen declarado por cada trabajador la última vez.
 * Nada se guarda: el solicitante revisa, corrige si hace falta y firma.
 */
export async function sugerenciaPermiso(db: Db, u: UsuarioSesion, f: { solicitud_id?: string; orden_id?: string; maquina_id?: string; tipo_id?: string }) {
  let maquinaId = f.maquina_id ?? null;
  let descripcion: string | null = null;
  let trabajadores: string[] = [];
  let inicio: Date | null = null; let fin: Date | null = null;
  let familia: string | null = null;
  let empresa: string | null = null;
  let tipoOrden: string | null = null;

  if (f.orden_id) {
    const o = await db.selectFrom('orden_trabajo as o')
      .innerJoin('maquina as m', 'm.id', 'o.maquina_id').innerJoin('area as ar', 'ar.id', 'm.area_id').innerJoin('nave as nv', 'nv.id', 'ar.nave_id').innerJoin('planta as pl', 'pl.id', 'nv.planta_id')
      .select(['o.maquina_id', 'o.titulo', 'o.descripcion', 'o.tipo', 'o.responsable_id', 'o.duracion_estimada_min', 'o.procedimiento_familia_id',
        sql<Date>`CASE WHEN o.fecha_programada > (clock_timestamp() AT TIME ZONE pl.zona_horaria)::date
                       THEN (o.fecha_programada + coalesce(${horaSql('o.hora_inicio')}, time '08:30')) AT TIME ZONE pl.zona_horaria
                       WHEN o.fecha_programada = (clock_timestamp() AT TIME ZONE pl.zona_horaria)::date AND ${horaSql('o.hora_inicio')} IS NOT NULL
                            AND (o.fecha_programada + ${horaSql('o.hora_inicio')}) AT TIME ZONE pl.zona_horaria > clock_timestamp()
                       THEN (o.fecha_programada + ${horaSql('o.hora_inicio')}) AT TIME ZONE pl.zona_horaria
                       ELSE date_trunc('minute', clock_timestamp()) END`.as('inicio'),
        sql<Date | null>`CASE WHEN ${horaSql('o.hora_fin')} IS NOT NULL THEN (o.fecha_programada + ${horaSql('o.hora_fin')}) AT TIME ZONE pl.zona_horaria END`.as('fin_hora'),
        sql<string | null>`(SELECT ec.razon_social FROM trabajo_contratista tc JOIN empresa_contratista ec ON ec.id = tc.empresa_id
                             WHERE tc.orden_id = o.id ORDER BY tc.creado_en DESC LIMIT 1)`.as('empresa')])
      .where('o.id', '=', f.orden_id).executeTakeFirst();
    if (!o) throw noEncontrado('Orden de trabajo');
    maquinaId = o.maquina_id; tipoOrden = o.tipo; empresa = o.empresa;
    descripcion = o.descripcion && o.descripcion.trim() !== o.titulo.trim() ? `${o.titulo}. ${o.descripcion}` : o.titulo;
    familia = o.procedimiento_familia_id;
    inicio = new Date(o.inicio);
    const dur = Math.max(60, o.duracion_estimada_min || 0);
    fin = o.fin_hora && new Date(o.fin_hora) > inicio ? new Date(o.fin_hora) : new Date(inicio.getTime() + dur * 60_000);
    const ej = await db.selectFrom('orden_ejecutor').select('usuario_id').where('orden_id', '=', f.orden_id).execute();
    trabajadores = [...new Set([...(o.responsable_id ? [o.responsable_id] : []), ...ej.map((x) => x.usuario_id)])];
  } else if (f.solicitud_id) {
    const s = await db.selectFrom('solicitud_mantenimiento as s').select(['s.maquina_id', 's.codigo', 's.descripcion']).where('s.id', '=', f.solicitud_id).executeTakeFirst();
    if (!s) throw noEncontrado('Falla');
    maquinaId = s.maquina_id;
    descripcion = `Reparación de la falla ${s.codigo}: ${s.descripcion}`;
    inicio = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    const it = await db.selectFrom('intervencion').select('tecnico_id').where('solicitud_id', '=', f.solicitud_id)
      .where('reemplazada_en', 'is', null).where('finalizada_en', 'is', null).orderBy('rol').execute();
    trabajadores = [...new Set(it.map((x) => x.tecnico_id))];
  }

  let ubicacion: string | null = null;
  if (maquinaId) {
    const m = await consultaMaquinas(db, u, true).where('m.id', '=', maquinaId).executeTakeFirst();
    if (!m) throw noEncontrado('Máquina');
    ubicacion = [m.nombre, m.ubicacion, `${m.nave} · ${m.area}`].filter(Boolean).join(', ');
  }

  // Departamento del solicitante (o su especialidad, que en mantención es lo mismo para el formato).
  const dep = await db.selectFrom('usuario as x').leftJoin('departamento as d', 'd.id', 'x.departamento_id').leftJoin('especialidad as e', 'e.id', 'x.especialidad_id')
    .select(['d.nombre as departamento', 'e.nombre as especialidad']).where('x.id', '=', u.id).executeTakeFirst();
  const departamento = dep?.departamento ?? (dep?.especialidad ? `Mantención ${dep.especialidad.toLowerCase()}` : null);

  // N° APTS: el mismo trabajo suele tener uno solo; se reutiliza el de otro permiso de la falla u orden.
  const apts = (f.orden_id || f.solicitud_id)
    ? await db.selectFrom('permiso_trabajo').select('n_apts').where('n_apts', 'is not', null).where('estado', '!=', 'ANULADO')
      .where(f.orden_id ? 'orden_id' : 'solicitud_id', '=', (f.orden_id ?? f.solicitud_id)!).orderBy('solicitado_en', 'desc').executeTakeFirst()
    : undefined;

  // Permisos que exige la tarea tipo de la orden y los que ya se pidieron (para proponer el siguiente que falta).
  const tarea = familia ? await tareaDeFamilia(db, familia, maquinaId ?? undefined) : null;
  const pedidos = f.orden_id
    ? (await db.selectFrom('permiso_trabajo').select('tipo_id').where('orden_id', '=', f.orden_id).where('estado', 'not in', ['ANULADO', 'RECHAZADO']).execute()).map((x) => x.tipo_id)
    : [];
  const tiposTarea = (tarea?.tipos_permiso ?? []).map((t) => ({ id: t.id, nombre: t.nombre, requisitos_na: t.requisitos_na, pedido: pedidos.includes(t.id) }));

  // Examen por trabajador para el tipo elegido: lo último que se declaró en un permiso de ese tipo.
  let examenes: Record<string, boolean> = {};
  if (f.tipo_id && trabajadores.length) {
    const ex = await db.selectFrom('permiso_trabajo_trabajador as w').innerJoin('permiso_trabajo as p', 'p.id', 'w.permiso_trabajo_id')
      .select(['w.usuario_id', 'w.examen']).distinctOn('w.usuario_id')
      .where('p.tipo_id', '=', f.tipo_id).where('w.examen', 'is not', null).where('w.usuario_id', 'in', trabajadores)
      .orderBy('w.usuario_id').orderBy('p.solicitado_en', 'desc').execute();
    examenes = Object.fromEntries(ex.map((x) => [x.usuario_id, !!x.examen]));
  }

  const contratista = tipoOrden === 'CONTRATISTA' || !!empresa;
  return {
    descripcion, ubicacion, inicio, fin, trabajadores_ids: trabajadores,
    departamento_solicitante: departamento, personal: contratista ? 'CONTRATISTA' as const : 'PROPIO' as const, empresa_contratista: contratista ? empresa : null,
    n_apts: apts?.n_apts ?? null,
    tarea: tarea ? { tipos_permiso: tiposTarea } : null,
    tipo_sugerido: tiposTarea.find((t) => !t.pedido)?.id ?? null,
    requisitos_na: f.tipo_id ? tiposTarea.find((t) => t.id === f.tipo_id)?.requisitos_na ?? [] : [],
    examenes,
  };
}
