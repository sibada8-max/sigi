import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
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
 *   - Fila de jornada general ("MANT VARIAS") con la franja marcada: horario de la detención; las tareas sin marcas propias
 *     toman ese horario (v0.8.0).
 *   - "MAQUINA H2/H3": sección que dice a qué máquinas pertenecen los equipos siguientes (v0.8.0).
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
  /** Sección "MAQUINA ..." bajo la que está el equipo (null si la carta no la tiene). */
  grupo: string | null;
  /** true si el horario viene de la jornada general de la carta y no de marcas propias de la tarea. */
  horario_jornada: boolean;
}

export interface CartaGantt {
  titulo: string | null;
  fecha: string | null;
  encabezados: string[];
  lineas: LineaGantt[];
  requisitos_produccion: string[];
  advertencias: string[];
  /** Horario general de la detención (fila "MANT VARIAS" con la franja marcada). */
  jornada: { inicio: string; fin: string } | null;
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
const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
/** Fecha en el texto del título: "11-12-2026", "11/12/2026" o "17 NOVIEMBRE 2026" / "17 de noviembre de 2026" (v0.16.2). */
export function fechaEnTexto(texto: string): string | null {
  const iso = (d: number, m: number, a: number) => {
    const f = new Date(Date.UTC(a, m - 1, d));
    return f.getUTCDate() === d && f.getUTCMonth() === m - 1 ? `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
  };
  const n = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(texto);
  if (n) return iso(Number(n[1]), Number(n[2]), Number(n[3]));
  const plano = texto.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace('SETIEMBRE', 'SEPTIEMBRE');
  const t = /(\d{1,2})(?:\s+DE)?\s+([A-Z]+)(?:\s+DEL?)?\s+(\d{4})/.exec(plano);
  if (t) {
    const mes = MESES.findIndex((m) => m === t[2] || (t[2]!.length >= 3 && m.startsWith(t[2]!)));
    if (mes >= 0) return iso(Number(t[1]), mes + 1, Number(t[3]));
  }
  return null;
}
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
  const res: CartaGantt = { titulo: null, fecha: null, encabezados: [], lineas: [], requisitos_produccion: [], advertencias: [], jornada: null };
  if (!textos.some((t) => t.texto.trim())) {
    res.advertencias.push('El PDF no tiene texto legible (puede ser una imagen escaneada). Cargue los trabajos a mano o pida el archivo original.');
    return res;
  }
  let limites: { col: Columna; desde: number }[] | null = null;
  let horas: { x: number; h: number; m: number }[] = [];
  let equipo: string | null = null;
  let grupo: string | null = null;
  let produccion = false;
  const franja = (marcas: number[]) => {
    if (!marcas.length || !horas.length) return null;
    const cercana = (x: number) => horas.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
    const ini = cercana(Math.min(...marcas)); const fin = cercana(Math.max(...marcas));
    const sig = horas[horas.indexOf(fin) + 1];
    return { inicio: hhmm(ini.h, ini.m), fin: sig ? hhmm(sig.h, sig.m) : hhmm(Math.min(fin.h + 1, 23), fin.m) };
  };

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
      if (!res.fecha) res.fecha = fechaEnTexto(textoFila);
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
    if (/^SOLICIT(AR|UD)\s+(A\s+)?PRODUCCI/i.test(desc)) { produccion = true; continue; }
    if (produccion) { res.requisitos_produccion.push(desc); continue; }
    const esTarea = !!(celdas.seccion || celdas.ejecutores || celdas.ejec || celdas.hrs);
    if (!esTarea) {
      if (marcas.length) { // fila de jornada general ("MANT VARIAS" con la franja marcada)
        if (!res.jornada) res.jornada = franja(marcas);
        continue;
      }
      if (/^M[AÁ]QUINAS?\b/i.test(desc)) { grupo = desc; equipo = null; continue; }
      equipo = desc;
      continue;
    }
    const propia = franja(marcas);
    res.lineas.push({
      equipo, descripcion: desc, seccion: celdas.seccion ?? null, ejecutores: celdas.ejecutores ?? null,
      n_ejecutores: numero(celdas.ejec), horas: numero(celdas.hrs), hora_inicio: propia?.inicio ?? null, hora_fin: propia?.fin ?? null,
      es_bloqueo: /^BLOQUEO?\b/i.test(desc), orden_servicio: celdas.os && /^\d/.test(celdas.os) ? celdas.os : null,
      grupo, horario_jornada: false,
    });
  }
  // Las tareas sin marcas propias se hacen dentro de la jornada general de la detención.
  if (res.jornada) {
    for (const l of res.lineas) {
      if (!l.hora_inicio) Object.assign(l, { hora_inicio: res.jornada.inicio, hora_fin: res.jornada.fin, horario_jornada: true });
    }
  }
  if (!limites) res.advertencias.push('No se encontró el encabezado de columnas (DESCRIPCIÓN, SECCIÓN, ejecutores). Revise que el PDF sea una carta Gantt de mantención.');
  else if (!res.lineas.length) res.advertencias.push('No se encontraron tareas en el PDF.');
  if (!res.fecha) res.advertencias.push('No se encontró la fecha en el título; indíquela antes de confirmar.');
  return res;
}

/** Extrae los textos con su posición de un PDF (pdf.js, JavaScript puro: funciona igual en Windows y Linux). */
export async function textosPdf(datos: Uint8Array): Promise<TextoPdf[]> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // pdf.js exige que la ruta termine en "/" (con "\\" de Windows rechazaba todo PDF: "No se pudo leer el PDF", v0.16.2).
  // fs.readFile acepta "/" también en Windows.
  const fuentes = `${join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts').replace(/\\/g, '/')}/`;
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

/** Texto en mayúsculas, sin tildes ni signos, con espacios simples (para comparar y para las claves de lo aprendido). */
export const claveTexto = (s: string | null | undefined) =>
  (s ?? '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9Ñ]+/g, ' ').trim();

/**
 * Siglas de máquina presentes en un texto: "H2/H3" → H2 y H3; "H2/3" → H2 y H3; "HARTMANN 2" → HARTMANN2;
 * "PROGRAMA ... H2_11-12-2026" → H2.
 */
export function tokensMaquina(texto: string | null): Set<string> {
  let plano = (texto ?? '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  plano = plano.replace(/(?<![A-Z0-9])([A-Z]+)(\d+)((?:\s*[/,Y-]\s*\d+(?![\d-]))+)/g, (_m, l: string, n: string, resto: string) =>
    [l + n, ...(resto.match(/\d+/g) ?? []).map((d) => l + d)].join(' '));
  const res = new Set(plano.match(/(?<![A-Z0-9])[A-Z]+\d+(?![0-9])/g) ?? []);
  for (const m of plano.matchAll(/(?<![A-Z0-9])([A-Z]{3,})[\s-]+(\d{1,2})(?![0-9])/g)) res.add(m[1]! + m[2]!);
  return res;
}

/**
 * Numeración de equipos de Hartmann 2 y Hartmann 3 (Luis, plano eléctrico H2&H3): un motor, bomba o válvula de 4 cifras que
 * empieza en 1 es de Hartmann 2 y en 2 es de Hartmann 3 ("motor 1204" → H2, "bomba 2204" → H3). Devuelve las siglas H2/H3.
 */
export function siglasPorCodigoEquipo(texto: string | null): string[] {
  const res = new Set<string>();
  const re = /(?:^| )(?:MOTOR(?:ES)?|BOMBAS?|AGITADOR(?:ES)?|VENTILADOR(?:ES)?|VALVULAS?|M|P|B|Q|EV)\s?((?:[12]\d{3}(?: (?:Y )?)?)+)(?= |$)/g;
  for (const m of ` ${claveTexto(texto)} `.matchAll(re)) {
    for (const c of m[1]!.match(/[12]\d{3}/g) ?? []) res.add(c[0] === '1' ? 'H2' : 'H3');
  }
  return [...res].sort();
}

export interface MaquinaRef { id: string; nombre: string; codigo: string }
export interface TecnicoRef { id: string; nombres: string; apellidos: string; especialidad_id: string | null }
/** Lo que SIGI aprendió de cartas anteriores (confirmadas por un supervisor). */
export interface Conocimiento { tipo: 'TAREA' | 'EQUIPO' | 'PERSONA'; contexto: string; clave: string; maquina_id: string | null; usuario_id: string | null }

export type OrigenMaquina = 'LINEA' | 'EQUIPO' | 'CODIGO' | 'SECCION' | 'TITULO' | 'APRENDIDO_TAREA' | 'APRENDIDO_EQUIPO' | null;

/** Distancia de edición (para apellidos escritos con una letra de más o de menos, como COLLIO / COLIO). */
function distancia(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length]![b.length]!;
}

const MECANICO = /RODAMIENT|LUBRIC|CADENA|EMPAQUET|ACEITE|SOLDA|PALETA|RODILLO|VALVULA|CEPILLO|PANO|REAPRIET|GUIA|MESA MOVIL|PRENSA ESTOPA|BOTADOR|CORREA|ENGRAN|REDUCTOR|ACOPLAMIENTO|LEVA|PLACAS/;
const ELECTRICO = /ELECTRIC|MOTOR|TABLERO|SENSOR|VARIADOR|CABLE|ILUMINACI|CONTACTOR|PLC|INSTRUMENT|TERMOGRAF|AISLACION|BORNE/;
/** Especialidad que sugiere el texto de la tarea; null si no es claro (o sugiere las dos). */
export function especialidadPorTexto(texto: string): 'ELEC' | 'MEC' | null {
  const t = claveTexto(texto);
  const e = ELECTRICO.test(t); const m = MECANICO.test(t);
  return e && !m ? 'ELEC' : m && !e ? 'MEC' : null;
}

export interface PersonaResuelta {
  texto: string; clave: string; usuario: TecnicoRef | null;
  origen: 'NOMBRE' | 'APRENDIDO' | 'PARECIDO' | null;
}

export interface LineaResuelta extends LineaGantt {
  /** Número de la fila en la carta (una fila para dos máquinas se divide en dos trabajos con el mismo número). */
  fila: number;
  division: { parte: number; de: number } | null;
  maquina_id: string | null;
  origen_maquina: OrigenMaquina;
  personas: PersonaResuelta[];
  especialidad: 'ELEC' | 'MEC' | null;
  especialidad_supuesta: boolean;
  /** Motivos por los que el supervisor debe mirar la fila antes de confirmar (vacío = la carta lo dice todo). */
  revisar: string[];
}

/**
 * Decide la máquina, las personas y la especialidad de cada fila de la carta, con lo que dice la propia carta y lo que
 * SIGI aprendió de cartas anteriores. Cuando la carta no alcanza para decidir, la fila queda marcada para revisión en vez de
 * inventar una máquina. Orden de prioridad para la máquina:
 *   1. siglas en la descripción de la tarea ("... H2") — si nombra dos máquinas ("H2/H3") se divide en un trabajo por máquina;
 *   2. siglas en el nombre del equipo ("STACKER H3");
 *   2b. número del motor o bomba en Hartmann 2/3 ("motor 1204" → H2, "2204" → H3), si esa máquina está en la sección o el título;
 *   3. la misma tarea, bajo el mismo equipo, en una carta anterior de las mismas máquinas (aprendido);
 *   4. la sección "MAQUINA H2" si nombra una sola máquina;
 *   5. el mismo equipo en una carta anterior de las mismas máquinas (aprendido; se marca para revisión);
 *   6. el título o encabezado de la carta si nombra una sola máquina.
 */
export function resolverCarta(carta: CartaGantt, maquinas: MaquinaRef[], tecnicos: TecnicoRef[], conocimiento: Conocimiento[]) {
  const siglas = maquinas.map((m) => ({ id: m.id, siglas: siglasMaquina(m.nombre, m.codigo) }));
  // Máquinas sin número en el nombre ("Etiquetadora", "Preparación pasta"): se reconocen por el nombre completo.
  const porNombre = maquinas.filter((m) => !/\d/.test(m.nombre) && claveTexto(m.nombre).length >= 4).map((m) => ({ id: m.id, clave: claveTexto(m.nombre) }));
  const maquinasEn = (texto: string | null) => {
    const tokens = tokensMaquina(texto);
    const ids = siglas.filter((m) => m.siglas.some((x) => tokens.has(x))).map((m) => m.id);
    if (ids.length) return ids;
    const t = ` ${claveTexto(texto)} `;
    return porNombre.filter((m) => t.includes(` ${m.clave} `)).map((m) => m.id);
  };
  const contextoIds = [...new Set([...maquinasEn(carta.titulo), ...carta.encabezados.flatMap((e) => maquinasEn(e))])].sort();
  const contexto = contextoIds.join(',');
  const aprendido = (tipo: Conocimiento['tipo'], clave: string) =>
    conocimiento.find((c) => c.tipo === tipo && c.contexto === contexto && c.clave === clave && (!c.maquina_id || maquinas.some((m) => m.id === c.maquina_id)));
  const nombreMaq = (ids: string[]) => ids.map((id) => maquinas.find((m) => m.id === id)?.nombre ?? '?').join(' / ');

  const persona = (p: PersonaCarta): PersonaResuelta => {
    const texto = p.nombre ? `${p.nombre} ${p.apellido}${p.apellido.length === 1 ? '.' : ''}` : `${p.inicial ? `${p.inicial}. ` : ''}${p.apellido}`;
    const clave = claveTexto(texto);
    const ap = sinTildes(p.apellido).split(' ')[0]!;
    const primero = (s: string) => sinTildes(s).split(' ')[0]!;
    const inicial = (t: TecnicoRef) => !p.inicial || sinTildes(t.nombres).startsWith(p.inicial);
    const apellidoOk = (t: TecnicoRef) => (ap.length === 1 ? primero(t.apellidos).startsWith(ap) : primero(t.apellidos) === ap);
    let exactos: TecnicoRef[];
    if (p.nombre) {
      // Nombre y apellido (o inicial del apellido): el nombre puede venir con una letra distinta (BERNARDO / BERNANDO).
      const nom = primero(p.nombre);
      const conApellido = tecnicos.filter(apellidoOk);
      exactos = conApellido.filter((t) => primero(t.nombres) === nom);
      if (!exactos.length && ap.length > 1) exactos = conApellido.filter((t) => distancia(primero(t.nombres), nom) <= 1);
    } else exactos = tecnicos.filter((t) => primero(t.apellidos) === ap && inicial(t));
    if (exactos.length === 1) return { texto, clave, usuario: exactos[0]!, origen: 'NOMBRE' };
    const ap2 = conocimiento.find((c) => c.tipo === 'PERSONA' && c.clave === clave && tecnicos.some((t) => t.id === c.usuario_id));
    if (ap2) return { texto, clave, usuario: tecnicos.find((t) => t.id === ap2.usuario_id)!, origen: 'APRENDIDO' };
    if (!exactos.length && ap.length >= 4) {
      const parecidos = tecnicos.filter((t) => distancia(primero(t.apellidos), ap) === 1 && inicial(t) && (!p.nombre || primero(t.nombres) === primero(p.nombre)));
      if (parecidos.length === 1) return { texto, clave, usuario: parecidos[0]!, origen: 'PARECIDO' };
    }
    return { texto, clave, usuario: null, origen: null };
  };

  const lineas: LineaResuelta[] = [];
  carta.lineas.forEach((l, i) => {
    const revisar: string[] = [];
    let ids: string[] = []; let origen: OrigenMaquina = null;
    const enLinea = maquinasEn(l.descripcion); const enEquipo = maquinasEn(l.equipo); const enGrupo = maquinasEn(l.grupo);
    const tarea = aprendido('TAREA', `${claveTexto(l.equipo)}|${claveTexto(l.descripcion)}`);
    const equipo = l.equipo ? aprendido('EQUIPO', claveTexto(l.equipo)) : undefined;
    const posiblesCodigo = enGrupo.length ? enGrupo : contextoIds;
    const porCodigo = siglasPorCodigoEquipo(`${l.equipo ?? ''} ${l.descripcion}`)
      .map((x) => siglas.find((m) => m.siglas.includes(x))?.id).filter((id): id is string => !!id && posiblesCodigo.includes(id));
    if (enLinea.length) { ids = enLinea; origen = 'LINEA'; }
    else if (enEquipo.length) { ids = enEquipo; origen = 'EQUIPO'; }
    else if (porCodigo.length) { ids = porCodigo; origen = 'CODIGO'; }
    else if (tarea?.maquina_id) { ids = [tarea.maquina_id]; origen = 'APRENDIDO_TAREA'; }
    else if (enGrupo.length === 1) { ids = enGrupo; origen = 'SECCION'; }
    else if (equipo?.maquina_id) {
      ids = [equipo.maquina_id]; origen = 'APRENDIDO_EQUIPO';
      revisar.push(`Máquina sugerida por cartas anteriores para "${l.equipo}"; la carta no la indica en esta tarea.`);
    } else if (contextoIds.length === 1) { ids = contextoIds; origen = 'TITULO'; }
    else {
      const posibles = enGrupo.length ? enGrupo : contextoIds;
      revisar.push(posibles.length
        ? `La carta no indica si es ${nombreMaq(posibles)}: elija la máquina.`
        : 'La carta no indica la máquina de esta tarea: elija la máquina.');
    }
    const personas = personasEjecutores(l.ejecutores).map(persona);
    for (const p of personas) {
      if (p.origen === 'PARECIDO') revisar.push(`"${p.texto}" no coincide exacto con nadie en SIGI; se sugiere ${p.usuario!.nombres} ${p.usuario!.apellidos} por nombre parecido.`);
    }
    let especialidad: 'ELEC' | 'MEC' | null = null; let supuesta = false;
    if (/ELECTRIC/i.test(l.ejecutores ?? '')) especialidad = 'ELEC';
    else if (/MECANIC/i.test(l.ejecutores ?? '')) especialidad = 'MEC';
    if (!especialidad) { especialidad = especialidadPorTexto(l.descripcion); supuesta = !!especialidad; }
    const partes = ids.length ? ids : [null];
    partes.forEach((maquina_id, k) => lineas.push({
      ...l, fila: i + 1, division: partes.length > 1 ? { parte: k + 1, de: partes.length } : null, maquina_id, origen_maquina: maquina_id ? origen : null,
      personas, especialidad, especialidad_supuesta: supuesta, revisar,
    }));
  });
  return { contexto: contextoIds, lineas };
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

export interface PersonaCarta { inicial: string | null; apellido: string; nombre?: string }

/**
 * Separa los ejecutores de la carta: "E.FUENTES+L.BOSCAN", "J.PAIS/S. SALINAS", nombre y apellido ("BERNARDO RIQUELME"),
 * nombre e inicial del apellido ("LUIS R. - ABEL V. FREDDY Q"). "ELECTRICO TURNO" no es una persona: se omite (v0.16.2).
 */
export function personasEjecutores(texto: string | null): PersonaCarta[] {
  if (!texto) return [];
  const res: PersonaCarta[] = [];
  for (const parte of texto.split(/[+/,;&]|\s+Y\s+|\s*-\s+|\s+-\s*/i).map((p) => normal(p)).filter(Boolean)) {
    if (/TURNO/i.test(parte)) continue;
    const ini = /^([A-ZÁÉÍÓÚÑ])\.\s*(.+)$/i.exec(parte);
    if (ini) { res.push({ inicial: ini[1]!.toUpperCase(), apellido: ini[2]! }); continue; }
    // "ABEL V. FREDDY Q": uno o más nombres seguidos de la inicial del apellido.
    const conInicial = [...parte.matchAll(/([A-ZÁÉÍÓÚÑ]{2,})\s+([A-ZÑ])\.?(?=\s|$)/gi)];
    if (conInicial.length && conInicial.map((m) => m[0]).join(' ').replace(/\s+/g, ' ') === parte.replace(/\s+/g, ' ')) {
      for (const m of conInicial) res.push({ inicial: null, nombre: m[1]!, apellido: m[2]!.toUpperCase() });
      continue;
    }
    const palabras = parte.split(' ');
    if (palabras.length === 2 && !parte.includes('.')) { res.push({ inicial: null, nombre: palabras[0]!, apellido: palabras[1]! }); continue; }
    res.push({ inicial: null, apellido: parte });
  }
  return res;
}

export const sinTildes = (s: string) => s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z ]/g, '').trim();
