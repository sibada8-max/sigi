import { useState } from 'react';
import { useSesion } from '../lib/sesion';

export interface Credencial { password?: string; pin?: string }

/**
 * Re-identificación con contraseña o PIN (6.4, 6.5, LOTO): se usa al registrar la llegada, al finalizar, al entregar
 * y al firmar un permiso LOTO, para que nadie registre acciones con una sesión ajena abierta.
 */
export function CampoCredencial({ valor, alCambiar, error }: { valor: Credencial; alCambiar: (c: Credencial) => void; error?: string }) {
  const { yo } = useSesion();
  const [modo, setModo] = useState<'pin' | 'password'>(yo?.tiene_pin ? 'pin' : 'password');
  return (
    <div className="campo">
      <label htmlFor="cred">Identifíquese con su {modo === 'pin' ? 'PIN' : 'contraseña'} *</label>
      <input id="cred" type="password" autoComplete={modo === 'pin' ? 'off' : 'current-password'} inputMode={modo === 'pin' ? 'numeric' : undefined}
        required value={(modo === 'pin' ? valor.pin : valor.password) ?? ''}
        onChange={(e) => alCambiar(modo === 'pin' ? { pin: e.target.value } : { password: e.target.value })} />
      {yo?.tiene_pin
        ? <button type="button" className="enlace" onClick={() => { setModo(modo === 'pin' ? 'password' : 'pin'); alCambiar({}); }}>
            Usar {modo === 'pin' ? 'contraseña' : 'PIN'}
          </button>
        : <small style={{ color: 'var(--gris-3)' }}>Puede definir un PIN en Mi cuenta para identificarse más rápido.</small>}
      {error && <span className="error">{error}</span>}
    </div>
  );
}
