import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';

export interface Notificacion {
  id: string; tipo: string; titulo: string; cuerpo: string; prioridad: string; solicitud_id: string | null; orden_id?: string | null; permiso_trabajo_id?: string | null; falla_recurrente_id?: string | null; maquina_id: string | null;
  creada_en: string; requiere_reconocimiento: boolean; motivo: string; vista_en: string | null; reconocida_en: string | null;
  repeticiones: number; push_enviado_en: string | null; repetir_seg: number | null; alerta_activa: boolean;
}
export interface ListaNotificaciones { hora_servidor: string; no_vistas: number; notificaciones: Notificacion[] }

/**
 * Conexión en tiempo real (WebSocket). El servidor avisa cuando hay notificaciones nuevas o cambia una solicitud
 * y la pantalla vuelve a consultar los datos; se reconecta sola si se corta.
 */
export function useTiempoReal() {
  const qc = useQueryClient();
  const [conectado, setConectado] = useState(false);
  useEffect(() => {
    let ws: WebSocket | null = null;
    let espera = 1000;
    let cerrado = false;
    let reloj: number | undefined;
    const conectar = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
      ws.onopen = () => { setConectado(true); espera = 1000; void qc.invalidateQueries({ queryKey: ['notificaciones'] }); };
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as { t: string; id?: string };
        if (m.t === 'notificacion') void qc.invalidateQueries({ queryKey: ['notificaciones'] });
        if (m.t === 'notificacion' || m.t === 'falla_recurrente') {
          void qc.invalidateQueries({ queryKey: ['fallas-recurrentes'] });
          if (m.t === 'falla_recurrente' && m.id) void qc.invalidateQueries({ queryKey: ['falla-recurrente', m.id] });
        }
        if (m.t === 'solicitud' || m.t === 'notificacion' || m.t === 'orden') {
          for (const k of ['solicitudes', 'panel', 'panel-tecnico', 'panel-supervision', 'loto-pendientes', 'maquinas', 'ordenes']) void qc.invalidateQueries({ queryKey: [k] });
          if (m.t === 'orden' && m.id) void qc.invalidateQueries({ queryKey: ['orden', m.id] });
          if (m.id) void qc.invalidateQueries({ queryKey: ['solicitud', m.id] });
        }
      };
      ws.onclose = () => {
        setConectado(false);
        if (!cerrado) reloj = window.setTimeout(conectar, espera);
        espera = Math.min(espera * 2, 30_000);
      };
    };
    conectar();
    return () => { cerrado = true; window.clearTimeout(reloj); ws?.close(); };
  }, [qc]);
  return conectado;
}

// Sonido de alerta con Web Audio (no requiere archivos). Los navegadores exigen un toque del usuario para habilitarlo.
let ctx: AudioContext | null = null;
function audio() { ctx ??= new AudioContext(); return ctx; }
export function sonidoHabilitado() { return !!ctx && ctx.state === 'running'; }
export async function habilitarSonido() { await audio().resume(); localStorage.setItem('sigi-sonido', '1'); }
function sonar(critica: boolean) {
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime;
  const pulsos = critica ? 6 : 3;
  for (let i = 0; i < pulsos; i++) {
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'square'; o.frequency.value = i % 2 ? 660 : 880;
    g.gain.setValueAtTime(0.0001, t0 + i * 0.3); g.gain.exponentialRampToValueAtTime(0.25, t0 + i * 0.3 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.3 + 0.25);
    o.connect(g).connect(ctx.destination); o.start(t0 + i * 0.3); o.stop(t0 + i * 0.3 + 0.27);
  }
  navigator.vibrate?.(critica ? [400, 150, 400, 150, 400] : [300, 150, 300]);
}

/**
 * Alerta sonora y visual (6.2): se muestra sobre cualquier pantalla y se repite según la política de la prioridad
 * hasta que el usuario la reconoce. Incluye máquina, ubicación, tipo, prioridad, hora y descripción.
 */
export function CentroAlertas() {
  const { puede } = useSesion();
  const qc = useQueryClient();
  const conectado = useTiempoReal();
  const q = useQuery({ queryKey: ['notificaciones', 'pendientes'], queryFn: () => api.get<ListaNotificaciones>('/notificaciones?solo_pendientes=true'), refetchInterval: 30_000 });
  const activas = (q.data?.notificaciones ?? []).filter((n) => n.alerta_activa);
  const actual = activas[0];
  const [sonido, setSonido] = useState(sonidoHabilitado());
  const ultimo = useRef<{ id: string; t: number } | null>(null);

  useEffect(() => {
    if (localStorage.getItem('sigi-sonido') === '1') {
      const activar = () => { void habilitarSonido().then(() => setSonido(true)); window.removeEventListener('pointerdown', activar); };
      window.addEventListener('pointerdown', activar);
      return () => window.removeEventListener('pointerdown', activar);
    }
  }, []);

  useEffect(() => {
    if (!actual) return;
    const critica = actual.prioridad === 'CRITICA';
    const cada = (actual.repetir_seg ?? 60) * 1000;
    if (ultimo.current?.id !== actual.id) { ultimo.current = { id: actual.id, t: Date.now() }; sonar(critica); }
    const reloj = window.setInterval(() => sonar(critica), cada);
    return () => window.clearInterval(reloj);
  }, [actual?.id, actual?.prioridad, actual?.repetir_seg]);

  const reconocer = useMutation({
    mutationFn: (n: Notificacion) => {
      if (n.solicitud_id && ['NUEVA_FALLA', 'FALLA_CRITICA', 'SOLICITUD_DERIVADA'].includes(n.tipo) && puede('solicitud.atender')) return api.post(`/solicitudes/${n.solicitud_id}/reconocer`);
      if (n.solicitud_id && n.tipo === 'SOLICITUD_BLOQUEO' && puede('loto.autorizar')) return api.post(`/solicitudes/${n.solicitud_id}/loto/en-camino`);
      if (n.orden_id && n.tipo === 'SOLICITUD_BLOQUEO' && puede('loto.autorizar')) return api.post(`/ordenes/${n.orden_id}/loto/en-camino`);
      return api.post(`/notificaciones/${n.id}/reconocer`);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['notificaciones'] }),
  });

  return (
    <>
      {!sonido && (
        <button className="btn secundario chico" title="Los navegadores exigen un toque para permitir sonido" onClick={() => void habilitarSonido().then(() => setSonido(true))}>
          🔔 <span className="solo-escritorio">Activar sonido de alertas</span><span className="solo-movil">Sonido</span>
        </button>
      )}
      <span className={`punto-conexion ${conectado ? 'ok' : ''}`} title={conectado ? 'Conectado en tiempo real' : 'Sin conexión en tiempo real (se consulta cada 30 s)'} />
      {actual && (
        <div className={`alerta-flotante ${actual.prioridad === 'CRITICA' ? 'critica' : ''}`} role="alertdialog" aria-live="assertive">
          <div className="alerta-titulo">⚠ {actual.titulo}</div>
          <div>{actual.cuerpo}</div>
          <div className="alerta-meta">Prioridad {actual.prioridad.toLowerCase()} · {fechaHora(actual.creada_en)}{activas.length > 1 ? ` · ${activas.length - 1} alerta(s) más` : ''}</div>
          {reconocer.error && <div className="error">No se pudo registrar: {(reconocer.error as Error).message}</div>}
          <div className="acciones">
            <button className="btn" disabled={reconocer.isPending} onClick={() => reconocer.mutate(actual)}>
              {actual.tipo === 'SOLICITUD_BLOQUEO' && puede('loto.autorizar') ? 'Voy en camino' : 'Reconocer'}
            </button>
            {actual.solicitud_id && <Link className="btn secundario" to={`/app/solicitudes/${actual.solicitud_id}`}>Ver solicitud</Link>}
            {actual.orden_id && <Link className="btn secundario" to={`/app/ordenes/${actual.orden_id}`}>Ver orden</Link>}
          </div>
        </div>
      )}
    </>
  );
}

/** Campana con la cantidad de notificaciones no vistas. */
export function Campana() {
  const q = useQuery({ queryKey: ['notificaciones', 'todas'], queryFn: () => api.get<ListaNotificaciones>('/notificaciones'), refetchInterval: 60_000 });
  const n = q.data?.no_vistas ?? 0;
  return <Link to="/app/notificaciones" className="btn secundario chico campana" aria-label={`Notificaciones: ${n} sin ver`}>🔔{n > 0 && <span className="insignia">{n > 99 ? '99+' : n}</span>}</Link>;
}
