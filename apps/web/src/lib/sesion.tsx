import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ErrorApi } from './api';
import type { Yo } from './tipos';

interface Sesion {
  yo: Yo | null;
  cargando: boolean;
  puede: (...permisos: string[]) => boolean;
  /** Integración con SAP activa en esta instalación. */
  sap: boolean;
  recargar: () => Promise<void>;
  salir: () => Promise<void>;
}

const Ctx = createContext<Sesion | null>(null);

export function ProveedorSesion({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['yo'],
    queryFn: async () => {
      try {
        return await api.get<Yo>('/auth/me');
      } catch (e) {
        if (e instanceof ErrorApi && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
  const yo = q.data ?? null;
  const valor: Sesion = {
    yo,
    cargando: q.isLoading,
    puede: (...p) => !!yo && p.some((x) => yo.permisos.includes(x)),
    sap: !!yo?.sap,
    recargar: async () => { await qc.invalidateQueries({ queryKey: ['yo'] }); },
    salir: async () => {
      await api.post('/auth/logout').catch(() => {});
      qc.clear();
      window.location.href = '/';
    },
  };
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}

export function useSesion() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSesion fuera de ProveedorSesion');
  return s;
}
