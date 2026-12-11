/** Cliente HTTP de SIGI. Envía la cookie de sesión y la cabecera anti-CSRF exigida por la API. */
export class ErrorApi extends Error {
  constructor(public status: number, public codigo: string, mensaje: string, public campos?: Record<string, string>) {
    super(mensaje);
  }
}

async function pedir<T>(metodo: string, url: string, cuerpo?: unknown): Promise<T> {
  const r = await fetch(`/api${url}`, {
    method: metodo,
    credentials: 'same-origin',
    headers: { 'X-SIGI': '1', ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await r.text();
  const datos = texto ? JSON.parse(texto) : null;
  if (!r.ok) {
    const e = datos?.error ?? {};
    throw new ErrorApi(r.status, e.codigo ?? 'ERROR', e.mensaje ?? `Error ${r.status}`, e.campos);
  }
  return datos as T;
}

export const api = {
  get: <T>(url: string) => pedir<T>('GET', url),
  post: <T>(url: string, cuerpo: unknown = {}) => pedir<T>('POST', url, cuerpo),
  put: <T>(url: string, cuerpo: unknown) => pedir<T>('PUT', url, cuerpo),
  patch: <T>(url: string, cuerpo: unknown) => pedir<T>('PATCH', url, cuerpo),
  delete: <T>(url: string) => pedir<T>('DELETE', url),
};

export const fechaHora = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'medium' }) : '—';
