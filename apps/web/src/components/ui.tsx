import type { ReactNode } from 'react';
import { ErrorApi } from '../lib/api';

export function MensajeError({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : 'Error inesperado';
  return <div className="alerta error" role="alert">{msg}</div>;
}

export function erroresDeCampo(error: unknown): Record<string, string> {
  return error instanceof ErrorApi && error.campos ? error.campos : {};
}

export function Modal({ titulo, children, alCerrar }: { titulo: string; children: ReactNode; alCerrar: () => void }) {
  return (
    <div className="modal-fondo" onMouseDown={(e) => { if (e.target === e.currentTarget) alCerrar(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={titulo}>
        <div className="cabecera" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>{titulo}</h2>
          <button className="btn secundario chico" onClick={alCerrar} type="button">Cerrar</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Estado({ activo }: { activo: boolean }) {
  return <span className={`estado ${activo ? 'verde' : 'gris'}`}>{activo ? 'Activo' : 'Inactivo'}</span>;
}

export function Cargando() {
  return <div className="vacio">Cargando…</div>;
}
