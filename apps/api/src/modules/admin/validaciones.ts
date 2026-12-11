import type { Trx } from '../../core/db';
import { ErrorSigi } from '../../core/errores';

const invalido = (m: string) => new ErrorSigi(400, 'VALIDACION', m);

/** Verifica que planta → nave → área → máquina formen una cadena coherente. */
export async function validarJerarquia(trx: Trx, d: { planta_id?: unknown; nave_id?: unknown; area_id?: unknown; maquina_id?: unknown; turno_id?: unknown }) {
  const planta = d.planta_id as string | undefined;
  const nave = (d.nave_id as string | null | undefined) ?? null;
  const area = (d.area_id as string | null | undefined) ?? null;
  const maquina = (d.maquina_id as string | null | undefined) ?? null;
  const turno = (d.turno_id as string | null | undefined) ?? null;

  if (area && !nave) throw invalido('Para indicar un área debe indicar también la nave');
  if (maquina && !area) throw invalido('Para indicar una máquina debe indicar también el área');
  if (nave && planta) {
    const ok = await trx.selectFrom('nave').select('id').where('id', '=', nave).where('planta_id', '=', planta).executeTakeFirst();
    if (!ok) throw invalido('La nave no pertenece a la planta indicada');
  }
  if (area && nave) {
    const ok = await trx.selectFrom('area').select('id').where('id', '=', area).where('nave_id', '=', nave).executeTakeFirst();
    if (!ok) throw invalido('El área no pertenece a la nave indicada');
  }
  if (maquina && area) {
    const ok = await trx.selectFrom('maquina').select('id').where('id', '=', maquina).where('area_id', '=', area).executeTakeFirst();
    if (!ok) throw invalido('La máquina no pertenece al área indicada');
  }
  if (turno && planta) {
    const ok = await trx.selectFrom('turno').select('id').where('id', '=', turno).where('planta_id', '=', planta).executeTakeFirst();
    if (!ok) throw invalido('El turno no pertenece a la planta indicada');
  }
}

/** Un registro hijo no puede crearse bajo un padre desactivado. */
export async function exigirActivo(trx: Trx, tabla: 'planta' | 'nave' | 'area' | 'departamento' | 'usuario', id: unknown, nombre: string) {
  if (typeof id !== 'string') return;
  const f = await trx.selectFrom(tabla).select('activo').where('id', '=', id).executeTakeFirst();
  if (!f) throw invalido(`${nombre} no existe`);
  if (!f.activo) throw invalido(`${nombre} está desactivado(a)`);
}
