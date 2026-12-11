import { useState, type FormEvent } from 'react';
import { LogoEmpresa } from '../components/Marca';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { MensajeError } from '../components/ui';

export function Login() {
  const { yo, recargar } = useSesion();
  const navegar = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => api.post<{ debe_cambiar_password: boolean }>('/auth/login', { username, password }),
    onSuccess: async () => { await recargar(); navegar('/app'); },
  });
  if (yo) return <Navigate to="/app" replace />;
  const enviar = (e: FormEvent) => { e.preventDefault(); login.mutate(); };
  return (
    <div className="portal">
      <LogoEmpresa />
      <h1>SIGI</h1>
      <div className="sub">Personal de planta</div>
      <form className="tarjeta login" onSubmit={enviar}>
        <MensajeError error={login.error} />
        <div className="campo"><label htmlFor="l-user">Usuario</label>
          <input id="l-user" autoComplete="username" autoCapitalize="none" value={username} required onChange={(e) => setUsername(e.target.value)} /></div>
        <div className="campo"><label htmlFor="l-pass">Contraseña</label>
          <input id="l-pass" type="password" autoComplete="current-password" value={password} required onChange={(e) => setPassword(e.target.value)} /></div>
        <button className="btn bloque" type="submit" disabled={login.isPending}>{login.isPending ? 'Ingresando…' : 'Ingresar'}</button>
        <p style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>¿Olvidó su contraseña? Solicite al administrador que la restablezca.</p>
        <Link to="/">Volver</Link>
      </form>
    </div>
  );
}
