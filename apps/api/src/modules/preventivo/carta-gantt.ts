import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
/**
 * Lectura de la carta Gantt (programa de mantención) desde un PDF con texto, como el que preparan los supervisores
 * eléctrico y mecánico de la planta. La lectura solo PROPONE: el supervisor revisa cada línea y confirma antes de
 * que se cree una orden. Un PDF escaneado (sin texto) no se puede leer y se informa como tal.
 *
 * Formato reconocido (ejemplo "DETENCION H2-H3"):
 *   - Título "PROGRAMA DE MANTENCION ..._dd-mm-aaaa" (la fecha se toma del título).
 *   - Encabezado de columnas: IT · Nº OS · DESCRIPCIÓN · SECCION · Espec (ejecutores) · ejec · hrs · HH · franja horaria 7..20.
 *   - Filas solo con descripción: nombre del equipo (agrupa las tareas siguientes).
 *   - Filas con sección o ejecutor: tareas. "BLOQUEO ..." son los bloqueos del eléctrico de turno.
 *   - "SOLICITAR A PRODUCCION": las filas siguientes son requisitos para producción.
 *   - Marcas "X" en la franja horaria: hora de inicio y término de la tarea.
 */

export interface TextoPdf { x: number; y: number; texto: string; pagina: number }

export interface LineaGantt {
  equipo: string | null;
  descripcion: string;
  seccion: string | null;
  ejecutores: string | null;
  n_ejecutores: number | null;
  horas: number | null;
  hora_inicio: string | null;
  hora_fin: string | null;
  es_bloqueo: boolean;
  orden_servicio: string | null;
}

export interface CartaGantt {
  titulo: string | null;
  fecha: string | null;
  encabezados: string[];
  lineas: LineaGantt[];
  requisitos_produccion: string[];
  advertencias: string[];
}

type Columna = 'it' | 'os' | 'descripcion' | 'seccion' | 'ejecutores' | 'ejec' | 'hrs' | 'hh';
const ETIQUETAS: [Columna, RegExp][] = [
  ['it', /^IT\.?$/i], ['os', /^N[º°o]?\s*O\.?S\.?$/i], ['descripcion', /^DESCRIPCI[OÓ]N/i], ['seccion', /^SECCI[OÓ]N$/i],
  ['ejecutores', /^(ESPEC|EJECUTOR(ES)?|RESPONSABLE)/i], ['ejec', /^EJEC\.?$/i], ['hrs', /^(HRS|HORAS)\.?$/i], ['hh', /^HH$/i],
];
const HORA = /^(\d{1,2})(?::(\d{2}))?$/;

const normal = (s: string) => s.replace(/\s+/g, ' ').trim();
const numero = (s: string | undefined) => {
  if (!s) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const hhmm = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

/** Agrupa los textos en filas por página y posición vertical (tolerancia de 3 puntos). */
function filas(textos: TextoPdf[]): TextoPdf[][] {
  const orden = [...textos].filter((t) => t.texto.trim()).sort((a, b) => a.pagina - b.pagina || b.y - a.y || a.x - b.x);
  const res: TextoPdf[][] = [];
  for (const t of orden) {
    const ult = res[res.length - 1];
    if (ult && ult[0]!.pagina === t.pagina && Math.abs(ult[0]!.y - t.y) <= 3) ult.push(t);
    else res.push([t]);
  }
  return res.map((f) => f.sort((a, b) => a.x - b.x));
}

export function interpretarCartaGantt(textos: TextoPdf[]): CartaGantt {
  const res: CartaGantt = { titulo: null, fecha: null, encabezados: [], lineas: [], requisitos_produccion: [], advertencias: [] };
  if (!textos.some((t) => t.texto.trim())) {
    res.advertencias.push('El PDF no tiene texto legible (puede ser una imagen escaneada). Cargue los trabajos a mano o pida el archivo original.');
    return res;
  }
  let limites: { col: Columna; desde: number }[] | null = null;
  let horas: { x: number; h: number; m: number }[] = [];
  let equipo: string | null = null;
  let produccion = false;

  for (const fila of filas(textos)) {
    const textoFila = normal(fila.map((t) => t.texto).join(' '));
    // Encabezado de columnas (puede repetirse en cada página).
    const cols = fila.map((t) => ({ t, col: ETIQUETAS.find(([, re]) => re.test(normal(t.texto)))?.[0] })).filter((c) => c.col);
    if (cols.some((c) => c.col === 'descripcion') && cols.length >= 3) {
      const pos = cols.map((c) => ({ col: c.col!, x: c.t.x }));
      limites = pos.map((p, i) => ({ col: p.col, desde: i === 0 ? -Infinity : (pos[i - 1]!.x + p.x) / 2 }));
      horas = fila.filter((t) => t.x > Math.max(...pos.map((p) => p.x)) && HORA.test(normal(t.texto)))
        .map((t) => { const m = HORA.exec(normal(t.texto))!; return { x: t.x, h: Number(m[1]), m: Number(m[2] ?? 0) }; });
      continue;
    }
    if (!limites) {
      // Antes del encabezado: título y fecha.
      if (/PROGRAMA|MANTENCI|DETENCI/i.test(textoFila) && !res.titulo) res.titulo = textoFila;
      else res.encabezados.push(textoFila);
      const f = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(textoFila);
      if (f && !res.fecha) res.fecha = `${f[3]}-${f[2]!.padStart(2, '0')}-${f[1]!.padStart(2, '0')}`;
      continue;
    }
    const inicioFranja = horas.length ? horas[0]!.x - 6 : Infinity;
    const celdas: Partial<Record<Columna, string>> = {};
    const marcas: number[] = [];
    for (const t of fila) {
      if (t.x >= inicioFranja) {
        if (/^x$/i.test(normal(t.texto)) || /^[■█▓▒]$/.test(normal(t.texto))) marcas.push(t.x);
        continue;
      }
      let col: Columna = limites[0]!.col;
      for (const l of limites) if (t.x >= l.desde && Number.isFinite(l.desde)) col = l.col;
      celdas[col] = normal(`${celdas[col] ?? ''} ${t.texto}`);
    }
    // El texto de una fila sin columna clara (por ejemplo, el nombre del equipo) se toma como descripción.
    const desc = normal([celdas.it && !/^\d+$/.test(celdas.it) ? celdas.it : '', celdas.os && !/^\d/.test(celdas.os) ? celdas.os : '', celdas.descripcion ?? ''].join(' '));
    if (!desc) continue;
    if (/^SOLICITAR\s+A\s+PRODUCCI/i.test(desc)) { produccion = true; continue; }
    if (produccion) { res.requisitos_produccion.push(desc); continue; }
    const esTarea = !!(celdas.seccion || celdas.ejecutores || celdas.ejec || celdas.hrs);
    if (!esTarea) {
      if (marcas.length) continue; // fila de jornada general ("MANT VARIAS" con la franja marcada)
      equipo = desc;
      continue;
    }
    let horaInicio: string | null = null; let horaFin: string | null = null;
    if (marcas.length && horas.length) {
      const cercana = (x: number) => horas.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
      const ini = cercana(Math.min(...marcas)); const fin = cercana(Math.max(...marcas));
      const sig = horas[horas.indexOf(fin) + 1];
      horaInicio = hhmm(ini.h, ini.m);
      horaFin = sig ? hhmm(sig.h, sig.m) : hhmm(Math.min(fin.h + 1, 23), fin.m);
    }
    res.lineas.push({
      equipo, descripcion: desc, seccion: celdas.seccion ?? null, ejecutores: celdas.ejecutores ?? null,
      n_ejecutores: numero(celdas.ejec), horas: numero(celdas.hrs), hora_inicio: horaInicio, hora_fin: horaFin,
      es_bloqueo: /^BLOQUEO?\b/i.test(desc), orden_servicio: celdas.os && /^\d/.test(celdas.os) ? celdas.os : null,
    });
  }
  if (!limites) res.advertencias.push('No se encontró el encabezado de columnas (DESCRIPCIÓN, SECCIÓN, ejecutores). Revise que el PDF sea una carta Gantt de mantención.');
  else if (!res.lineas.length) res.advertencias.push('No se encontraron tareas en el PDF.');
  if (!res.fecha) res.advertencias.push('No se encontró la fecha en el título; indíquela antes de confirmar.');
  return res;
}

/** Extrae los textos con su posición de un PDF (pdf.js, JavaScript puro: funciona igual en Windows y Linux). */
export async function textosPdf(datos: Uint8Array): Promise<TextoPdf[]> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const fuentes = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts') + sep;
  const tarea = getDocument({ data: datos, useSystemFonts: false, disableFontFace: true, standardFontDataUrl: fuentes, verbosity: 0 });
  const doc = await tarea.promise;
  const res: TextoPdf[] = [];
  try {
    for (let p = 1; p <= Math.min(doc.numPages, 20); p++) {
      const pagina = await doc.getPage(p);
      const c = await pagina.getTextContent();
      for (const it of c.items) {
        if (!('str' in it) || !it.str.trim()) continue;
        res.push({ x: it.transform[4] as number, y: it.transform[5] as number, texto: it.str, pagina: p });
      }
    }
  } finally {
    await tarea.destroy();
  }
  return res;
}

/** Iniciales + número de una máquina ("Hartmann 2" → "H2", "TPM 1" → "TPM1" y "T1"). */
export function siglasMaquina(nombre: string, codigo: string): string[] {
  const s = new Set<string>([codigo.toUpperCase().replace(/[^A-Z0-9]/g, '')]);
  const partes = nombre.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/\s+/).filter(Boolean);
  const num = partes.filter((p) => /^\d+$/.test(p)).join('');
  const pal = partes.filter((p) => !/^\d+$/.test(p));
  if (num && pal.length) {
    s.add(pal.map((p) => p[0]).join('') + num);
    if (pal.length === 1) s.add(pal[0] + num);
  }
  return [...s].filter((x) => x.length >= 2);
}

/** Separa "E.FUENTES+L.BOSCAN" o "J.PAIS/S. SALINAS" en inicial y apellido. */
export function personasEjecutores(texto: string | null): { inicial: string | null; apellido: string }[] {
  if (!texto || /TURNO/i.test(texto)) return [];
  return texto.split(/[+/,;&]|\s+Y\s+/i).map((p) => normal(p)).filter(Boolean).map((p) => {
    const m = /^([A-ZÁÉÍÓÚÑ])\.\s*(.+)$/i.exec(p);
    return m ? { inicial: m[1]!.toUpperCase(), apellido: m[2]! } : { inicial: null, apellido: p };
  });
}

export const sinTildes = (s: string) => s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z ]/g, '').trim();
