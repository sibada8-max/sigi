/**
 * Asociación de palabras para reconocer la MISMA falla escrita de distintas formas (v0.14.0, pedido de Luis).
 * "Falla de calefactor", "calefactor dañado", "calefactores malos" y "resistencia quemada" → Calefactor.
 *
 * 1. Se normaliza el texto: minúsculas, sin tildes, sin signos; las palabras se llevan a singular.
 * 2. Se descartan las palabras que no identifican la pieza: "falla", "dañado", "no funciona", "revisar"...
 *    (lista fija más las que agregue el supervisor) y las palabras del nombre de la máquina.
 * 3. Los grupos de palabras asociadas (editables) convierten sinónimos en un mismo término.
 * 4. Las palabras que no están en un grupo valen por sí mismas, y se consideran iguales si son la misma raíz
 *    ("calefactor" / "calefaccion") o tienen un error de tipeo ("calefator").
 */

/** Palabras que describen el estado o el reporte, no la pieza que falla. */
export const PALABRAS_GENERICAS = new Set([
  // artículos, preposiciones, conectores
  'el', 'la', 'lo', 'los', 'las', 'un', 'una', 'uno', 'unos', 'unas', 'de', 'del', 'al', 'a', 'en', 'con', 'sin', 'por', 'para', 'que', 'y', 'o', 'e', 'u',
  'se', 'su', 'sus', 'mi', 'le', 'les', 'me', 'te', 'es', 'son', 'fue', 'era', 'esta', 'estan', 'este', 'esto', 'eso', 'ese', 'esa', 'hay', 'ha', 'han',
  'muy', 'mas', 'menos', 'otra', 'otro', 'otras', 'otros', 'vez', 'veces', 'ya', 'aun', 'tambien', 'solo', 'pero', 'como', 'cuando', 'donde', 'hasta', 'desde',
  'sobre', 'entre', 'tras', 'segun', 'cada', 'todo', 'toda', 'todos', 'todas', 'nada', 'algo', 'mismo', 'misma', 'porque', 'pues', 'asi', 'bien',
  // estado o síntoma genérico
  'falla', 'fallo', 'fallando', 'falló', 'fallado', 'falta', 'problema', 'problemas', 'error', 'alarma', 'avería', 'averia', 'averiado', 'averiada',
  'danado', 'danada', 'dano', 'malo', 'mala', 'mal', 'roto', 'rota', 'rompio', 'quebrado', 'quebrada', 'quemado', 'quemada', 'quemo', 'malogrado', 'malograda',
  'no', 'si', 'funciona', 'funcionan', 'funcionando', 'funcionamiento', 'anda', 'opera', 'operando', 'responde', 'parte', 'parado', 'parada', 'para',
  'detenido', 'detenida', 'detencion', 'detuvo', 'detiene', 'detenerse', 'paro', 'paralizada', 'paralizado', 'cortado', 'cortada', 'corto',
  'suelto', 'suelta', 'trabado', 'trabada', 'pegado', 'pegada', 'desconectado', 'desconectada', 'malas', 'malos', 'defectuoso', 'defectuosa',
  'revisar', 'revision', 'reparar', 'reparacion', 'cambiar', 'cambio', 'cambiado', 'arreglar', 'ajustar', 'ajuste', 'verificar', 'urgente', 'favor', 'ayuda',
  'nuevo', 'nueva', 'nuevamente', 'otravez', 'sigue', 'continua', 'persiste', 'repite', 'vuelve', 'volvio', 'intermitente',
  // lugar, máquina y personas (no identifican la pieza)
  'maquina', 'equipo', 'linea', 'zona', 'sector', 'lado', 'izquierdo', 'izquierda', 'derecho', 'derecha', 'superior', 'inferior', 'arriba', 'abajo',
  'delantero', 'delantera', 'trasero', 'trasera', 'frontal', 'posterior', 'centro', 'central', 'numero', 'nro', 'n', 'turno', 'operador', 'operadora',
  'tecnico', 'supervisor', 'produccion', 'mantencion', 'mantenimiento', 'planta', 'nave', 'hoy', 'ayer', 'ahora', 'manana', 'noche', 'tarde',
  // especialidad (ya se agrupa por especialidad)
  'electrico', 'electrica', 'mecanico', 'mecanica', 'electricidad', 'instrumentacion',
]);

/** Se saltan al buscar frases: "sensor de temperatura" = "sensor temperatura". */
const CONECTORES = new Set(['de', 'del', 'el', 'la', 'los', 'las', 'en', 'con', 'a', 'al', 'y', 'e', 'un', 'una']);

/** Minúsculas, sin tildes ni signos. */
export const normalizar = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ñ/g, 'n').replace(/[^a-z0-9]+/g, ' ').trim();

/** Singular aproximado del español: calefactores → calefactor, bombas → bomba, sensores → sensor. */
export function singular(p: string): string {
  if (p.length > 4 && /[aeiou][rlndzj]es$/.test(p)) return p.slice(0, -2);
  if (p.length > 3 && p.endsWith('s') && !p.endsWith('ss')) return p.slice(0, -1);
  return p;
}

/** Distancia de edición (Levenshtein). */
export function distancia(a: string, b: string): number {
  if (a === b) return 0;
  const f = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = f[0]!; f[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = f[j]!;
      f[j] = Math.min(f[j]! + 1, f[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return f[b.length]!;
}

/**
 * ¿Son la misma palabra? Igual; misma raíz (comparten al menos 7 letras iniciales y el 70 % de la más corta:
 * calefactor/calefaccion); o error de tipeo con la misma primera letra (1 letra en palabras de 6 o más, 2 en las de 9 o más).
 */
export function parecidas(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a || !b || a[0] !== b[0]) return false;
  const corta = Math.min(a.length, b.length);
  let comun = 0;
  while (comun < corta && a[comun] === b[comun]) comun++;
  if (comun >= 7 && comun >= 0.7 * corta) return true;
  if (corta < 6) return false;
  return distancia(a, b) <= (corta >= 9 ? 2 : 1);
}

export interface GrupoPalabras { id: string; nombre: string; palabras: string[] }

/** Término que identifica la falla: un grupo de palabras asociadas o una palabra suelta. */
export interface Termino { clave: string; nombre: string; palabras: string[] }

/** Palabras significativas del texto (normalizadas, en singular, sin genéricas ni las del nombre de la máquina). */
export function palabrasSignificativas(texto: string, ignorar: Iterable<string> = []): string[] {
  const extra = new Set([...ignorar].map((x) => singular(normalizar(x))).filter(Boolean));
  const fuera = (p: string) => PALABRAS_GENERICAS.has(p) || extra.has(p);
  const salida: string[] = [];
  for (const crudo of normalizar(texto).split(' ')) {
    if (!crudo || fuera(crudo)) continue;
    const p = singular(crudo);
    if (p.length < 3 || /^\d+$/.test(p) || fuera(p)) continue;
    if (!salida.includes(p)) salida.push(p);
  }
  return salida;
}

/** Prepara los grupos: palabras normalizadas y en singular; las de dos o más palabras se buscan como frase. */
export function prepararGrupos(grupos: GrupoPalabras[]) {
  return grupos.map((g) => ({
    ...g,
    frases: g.palabras.map((p) => normalizar(p).split(' ').filter(Boolean).map(singular)).filter((x) => x.length > 0),
  }));
}
export type GruposPreparados = ReturnType<typeof prepararGrupos>;

/**
 * Términos de un reporte de falla. Primero los grupos de palabras asociadas; las palabras que no caen en
 * ningún grupo quedan como términos sueltos.
 */
export function terminosDeTexto(texto: string, grupos: GruposPreparados, ignorar: Iterable<string> = []): Termino[] {
  const ignorarArr = [...ignorar];
  // Todas las palabras (en singular) para buscar frases, y las significativas para el resto.
  const todas = normalizar(texto).split(' ').filter((w) => w && !CONECTORES.has(w)).map(singular);
  const significativas = palabrasSignificativas(texto, ignorarArr);
  const usadas = new Set<string>();
  const salida: Termino[] = [];
  for (const g of grupos) {
    const halladas: string[] = [];
    for (const frase of g.frases) {
      if (frase.length === 1) {
        for (const p of significativas) if (parecidas(p, frase[0]!)) { halladas.push(p); usadas.add(p); }
      } else {
        for (let i = 0; i + frase.length <= todas.length; i++) {
          if (frase.every((w, k) => parecidas(todas[i + k]!, w))) {
            halladas.push(frase.join(' '));
            for (const w of todas.slice(i, i + frase.length)) usadas.add(w);
          }
        }
      }
    }
    if (halladas.length) salida.push({ clave: `g:${g.id}`, nombre: g.nombre, palabras: [...new Set(halladas)] });
  }
  for (const p of significativas) if (!usadas.has(p)) salida.push({ clave: p, nombre: p, palabras: [p] });
  return salida;
}

/** ¿Dos términos son el mismo? Los grupos por su identificador; las palabras sueltas por raíz o tipeo. */
export function mismoTermino(a: string, b: string): boolean {
  if (a.startsWith('g:') || b.startsWith('g:')) return a === b;
  return parecidas(a, b);
}
