import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import { suscripcionActual } from '../lib/push';
import { alCambiarSonido, habilitarSonido, mostrarAvisoSistema, prepararSonido, sonar, sonidoHabilitado } from '../lib/sonido';

export { habilitarSonido, sonidoHabilitado };

export interface Notificacion {
  id: string; tipo: string; titulo: string; cuerpo: string; prioridad: string; solicitud_id: string | null; orden_id?: string | null; permiso_trabajo_id?: string | null; maquina_id: string | null;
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

  // El audio se desbloquea con el primer toque en cualquier parte y se reactiva al volver a SIGI.
  useEffect(() => { prepararSonido(); const fuera = alCambiarSonido(() => setSonido(sonidoHabilitado())); setSonido(sonidoHabilitado()); return fuera; }, []);

  // Alarma que se repite mientras la alerta siga sin reconocer.
  useEffect(() => {
    if (!actual) return;
    const tipo = actual.prioridad === 'CRITICA' ? 'critica' : 'alerta';
    const cada = (actual.repetir_seg ?? 60) * 1000;
    if (ultimo.current?.id !== actual.id) { ultimo.current = { id: actual.id, t: Date.now() }; sonar(tipo); }
    const reloj = window.setInterval(() => sonar(tipo), cada);
    return () => window.clearInterval(reloj);
  }, [actual?.id, actual?.prioridad, actual?.repetir_seg]);

  // Toda notificación nueva suena (no solo las alertas que exigen reconocimiento) y, si SIGI está en segundo plano
  // en un equipo con conexión segura, aparece también el aviso del sistema.
  const todas = useQuery({ queryKey: ['notificaciones', 'todas'], queryFn: () => api.get<ListaNotificaciones>('/notificaciones'), refetchInterval: 60_000 });
  const conocidas = useRef<Set<string> | null>(null);
  const tienePush = useRef<boolean | null>(null);
  useEffect(() => {
    const lista = todas.data?.notificaciones;
    if (!lista) return;
    if (!conocidas.current) { conocidas.current = new Set(lista.map((n) => n.id)); return; } // primera carga: lo anterior no suena
    const nuevas = lista.filter((n) => !conocidas.current!.has(n.id));
    for (const n of lista) conocidas.current.add(n.id);
    const sinVer = nuevas.filter((n) => !n.vista_en && !n.reconocida_en);
    if (!sinVer.length) return;
    // Las alertas vigentes ya hacen sonar la alarma; las demás, el aviso corto.
    if (sinVer.some((n) => !n.alerta_activa)) sonar('aviso');
    if (document.hidden) {
      void (async () => {
        tienePush.current ??= !!(await suscripcionActual().catch(() => null));
        if (tienePush.current) return; // el push del servidor ya muestra el aviso en este equipo
        for (const n of sinVer.slice(0, 3)) {
          const url = n.solicitud_id ? `/app/solicitudes/${n.solicitud_id}` : n.orden_id ? `/app/ordenes/${n.orden_id}` : '/app/notificaciones';
          await mostrarAvisoSistema({ id: n.id, titulo: n.titulo, cuerpo: n.cuerpo, critica: n.prioridad === 'CRITICA', url });
        }
      })();
    }
  }, [todas.data]);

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
        <button className={`btn secundario chico sin-sonido ${actual ? 'urgente' : ''}`} title="El navegador no deja sonar SIGI hasta que se toca la pantalla. Toque aquí o en cualquier parte." onClick={() => void habilitarSonido()}>
          🔇 <span className="solo-escritorio">Toque para activar el sonido</span><span className="solo-movil">Activar sonido</span>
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
