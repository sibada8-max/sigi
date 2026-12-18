import ExcelJS from 'exceljs';

/**
 * Lectura de la exportación IH06 de SAP (lista de ubicaciones técnicas) y vínculo con las máquinas de SIGI.
 * Pedido de Luis Sibada (2026-12-18): la planta 2501 tiene su árbol en SAP (2501 → 2501-NV1 / 2501-NV2 / 2501-MCO →
 * máquina, p. ej. 2501-NV1-410 "HARTMAN 1"). SIGI propone qué ubicación corresponde a cada máquina; el administrador revisa y confirma.
 */
export interface UbicacionSap {
  codigo: string;
  denominacion: string;
  superior: string | null;
  centro: string | null;
  grupo_planificacion: string | null;
  centro_coste: string | null;
  perfil_catalogo: string | null;
  estado: string | null;
  nivel: number;
}

const COLUMNAS: Record<keyof Omit<UbicacionSap, 'nivel'>, RegExp> = {
  codigo: /^ubicaci[oó]n t[eé]cnica$/i,
  denominacion: /^denominaci[oó]n/i,
  superior: /^ubicaci[oó]n t[eé]cnica superior$/i,
  centro: /^centro (de )?planificaci[oó]n$/i,
  grupo_planificacion: /^grupo (de )?planificaci[oó]n$/i,
  centro_coste: /^centro (de )?cost[eo]$/i,
  perfil_catalogo: /^perfil (de )?cat[aá]logo$/i,
  estado: /^status del sistema$/i,
};

/** Lee la primera hoja de una exportación IH06 (Excel). Reconoce las columnas por su título, en cualquier orden. */
export async function leerIh06(datos: Buffer): Promise<UbicacionSap[]> {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(datos as never);
  const ws = libro.worksheets[0];
  if (!ws) throw new Error('El archivo no tiene hojas');
  const texto = (v: ExcelJS.CellValue) => (v === null || v === undefined ? '' : typeof v === 'object' && 'text' in v ? String(v.text) : String(v)).trim();
  const titulos = (ws.getRow(1).values as ExcelJS.CellValue[]).map((v) => texto(v ?? null));
  const indice = Object.fromEntries(Object.entries(COLUMNAS).map(([k, re]) => [k, titulos.findIndex((t) => re.test(t))])) as Record<keyof typeof COLUMNAS, number>;
  if (indice.codigo < 0 || indice.denominacion < 0) {
    throw new Error('No se encontraron las columnas "Ubicación técnica" y "Denominación de la ubicación técnica" (exportación IH06)');
  }
  const res: UbicacionSap[] = [];
  ws.eachRow((fila, n) => {
    if (n === 1) return;
    const val = (k: keyof typeof COLUMNAS) => (indice[k] >= 0 ? texto(fila.getCell(indice[k]).value) || null : null);
    const codigo = val('codigo');
    if (!codigo || !/^[A-Za-z0-9._/-]{1,40}$/.test(codigo)) return;
    res.push({ codigo, denominacion: val('denominacion') ?? '', superior: val('superior'), centro: val('centro'),
      grupo_planificacion: val('grupo_planificacion'), centro_coste: val('centro_coste'), perfil_catalogo: val('perfil_catalogo'),
      estado: val('estado'), nivel: codigo.split('-').length });
  });
  return res;
}

/** Ubicaciones que son máquinas: tercer nivel (planta-sector-máquina) con número, p. ej. 2501-NV1-410 o 2501-MCO-423. */
export function ubicacionesDeMaquina(lista: UbicacionSap[]): UbicacionSap[] {
  return lista.filter((u) => u.nivel === 3 && /-\d+$/.test(u.codigo) && !/NOAC|INAC/.test(u.estado ?? ''));
}

/** Nombre normalizado para comparar: sin tildes ni espacios, letras dobles simplificadas (HARTMANN = HARTMAN). */
function normalizar(t: string): { letras: string; numero: string } {
  const base = t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = base.match(/^([A-Z]+)(\d*)$/);
  if (!m) return { letras: base.replace(/\d/g, '').replace(/(.)\1+/g, '$1'), numero: (base.match(/\d+$/) ?? [''])[0] };
  return { letras: m[1]!.replace(/(.)\1+/g, '$1'), numero: m[2] ? String(Number(m[2])) : '' };
}

/** ¿El nombre de SIGI y la denominación SAP son la misma máquina? 2 = exacto, 1 = parecido (prefijo), 0 = no. */
function parecido(a: string, b: string): number {
  const x = normalizar(a); const y = normalizar(b);
  if (!x.letras || !y.letras) return 0;
  const numerosOk = x.numero === y.numero || (!x.numero && y.numero === '1') || (!y.numero && x.numero === '1');
  if (!numerosOk) return 0;
  if (x.letras === y.letras) return x.numero === y.numero ? 2 : 1.5;
  const [corto, largo] = x.letras.length <= y.letras.length ? [x.letras, y.letras] : [y.letras, x.letras];
  return corto.length >= 5 && largo.startsWith(corto) ? 1 : 0;
}

/** Sector SAP que corresponde a la nave de SIGI ("Nave 1" → NV1, "Módulo de conversión" → MCO), por la denominación del sector. */
function mismoSector(naveSigi: string, sectorSap: UbicacionSap | undefined): boolean {
  if (!sectorSap) return true;
  const n = normalizar(naveSigi); const s = normalizar(sectorSap.denominacion);
  return n.letras === s.letras && n.numero === s.numero;
}

export interface MaquinaParaVincular { id: string; codigo: string; nombre: string; nave: string; sap_ubicacion_tecnica: string | null }
export interface Propuesta {
  maquina_id: string; codigo: string; nombre: string; nave: string; actual: string | null;
  propuesta: string | null; denominacion: string | null; centro_coste: string | null; grupo_planificacion: string | null;
  confianza: 'exacta' | 'parecida' | 'actual' | 'ninguna';
}

/**
 * Propone una ubicación técnica para cada máquina: por nombre o código de SIGI contra la denominación SAP, dando preferencia
 * a la ubicación del mismo sector (nave). Una ubicación no se propone para dos máquinas; si hay empate, no se propone nada.
 */
export function proponerVinculos(maquinas: MaquinaParaVincular[], todas: UbicacionSap[]): Propuesta[] {
  const candidatas = ubicacionesDeMaquina(todas);
  const porCodigo = new Map(todas.map((u) => [u.codigo, u]));
  const usadas = new Set<string>();
  const salida: Propuesta[] = [];
  const puntajes = maquinas.map((m) => {
    const lista = candidatas.map((u) => {
      const p = Math.max(parecido(m.nombre, u.denominacion), parecido(m.codigo.replace(/-/g, ' '), u.denominacion));
      return { u, p: p > 0 && mismoSector(m.nave, porCodigo.get(u.superior ?? '')) ? p + 0.1 : p };
    }).filter((x) => x.p > 0).sort((a, b) => b.p - a.p);
    return { m, lista };
  });
  // Primero las coincidencias más seguras, para que no las tome una máquina con un nombre solo parecido.
  puntajes.sort((a, b) => (b.lista[0]?.p ?? 0) - (a.lista[0]?.p ?? 0));
  for (const { m, lista } of puntajes) {
    const libres = lista.filter((x) => !usadas.has(x.u.codigo));
    const mejor = libres[0];
    const empate = mejor && libres[1] && libres[1].p === mejor.p;
    const actual = m.sap_ubicacion_tecnica ? porCodigo.get(m.sap_ubicacion_tecnica) : undefined;
    const elegida = mejor && !empate ? mejor.u : actual ?? null;
    if (elegida) usadas.add(elegida.codigo);
    salida.push({ maquina_id: m.id, codigo: m.codigo, nombre: m.nombre, nave: m.nave, actual: m.sap_ubicacion_tecnica,
      propuesta: elegida?.codigo ?? null, denominacion: elegida?.denominacion ?? null,
      centro_coste: elegida?.centro_coste ?? null, grupo_planificacion: elegida?.grupo_planificacion ?? null,
      confianza: !elegida ? 'ninguna' : mejor && !empate && elegida === mejor.u ? (mejor.p >= 1.5 ? 'exacta' : 'parecida') : 'actual' });
  }
  const orden = new Map(maquinas.map((m, i) => [m.id, i]));
  return salida.sort((a, b) => orden.get(a.maquina_id)! - orden.get(b.maquina_id)!);
}
