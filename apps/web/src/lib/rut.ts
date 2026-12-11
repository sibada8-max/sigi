/** 76086428-5 → 76.086.428-5 (solo para mostrar; SIGI guarda el RUT sin puntos). */
export const rutConPuntos = (r: string) => r.replace(/^(\d+)-/, (_, c: string) => `${c.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-`);
