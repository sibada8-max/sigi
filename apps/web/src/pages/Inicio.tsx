import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import type { Maquina } from '../lib/tipos';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError } from '../components/ui';
import { TarjetasMaquinas } from './Maquinas';
import { DialogoPuesta } from './Atencion';
import { duracion, useRelojServidor } from './Produccion';

export function Inicio() {
  const { yo, puede } = useSesion();
  const verMaquinas = puede('maquinas.ver', 'maquinas.ver_todas');
  const maquinas = useQuery({ queryKey: ['maquinas', ''], queryFn: () => api.get<Maquina[]>('/maquinas'), enabled: verMaquinas, refetchInterval: 15_000 });
  if (!yo) return null;
  return (
    <div>
      <h1>Hola, {yo.nombres}</h1>
      <div className="tarjeta">
        <b>Turno vigente:</b>{' '}
        {yo.turnos_actuales.length
          ? yo.turnos_actuales.map((t) => `${t.planta}: ${t.turno} (${t.hora_inicio} a ${t.hora_fin})`).join(' · ')
          : 'no hay turnos configurados para la hora actual'}{' '}
        <Link to="/app/turnos">Ver calendario</Link>
      </div>
      {puede('puesta_marcha.confirmar') && puede('produccion.registrar', 'falla.registrar', 'produccion.ver') && <PuestasPendientes />}
      {puede('solicitud.atender') && <Link to="/app/mantenimiento" className="btn" style={{ display: 'inline-block', marginBottom: 12 }}>Ir a mi panel de mantenimiento</Link>}
      {puede('loto.autorizar') && <Link to="/app/loto" className="btn" style={{ display: 'inline-block', margin: '0 0 12px 8px' }}>Permisos LOTO</Link>}
      {!puede('loto.autorizar') && puede('solicitud.atender') && puede('loto.ver') && <Link to="/app/loto" className="btn secundario" style={{ display: 'inline-block', margin: '0 0 12px 8px' }}>Equipos bloqueados</Link>}
      {puede('orden.ejecutar') && !puede('solicitud.atender') && (
        <div className="acciones" style={{ marginBottom: 12 }}>
          <Link to="/app/preventivo" className="btn">Mis órdenes de trabajo</Link>
          <Link to="/app/solicitudes" className="btn secundario">Llamados activos</Link>
          {puede('loto.ver') && <Link to="/app/loto" className="btn secundario">Equipos bloqueados</Link>}
        </div>
      )}
      {verMaquinas && (
        <>
          <h2>{puede('maquinas.ver_todas') ? 'Máquinas de la planta' : 'Mis máquinas'}</h2>
          <MensajeError error={maquinas.error} />
          {maquinas.isLoading ? <Cargando /> : <TarjetasMaquinas maquinas={maquinas.data ?? []} />}
        </>
      )}
      {puede('falla.registrar') && (
        <Link to="/app/produccion" className="btn peligro btn-falla" style={{ display: 'inline-block', margin: '8px 0 16px' }}>⚠ NOTIFICAR FALLA</Link>
      )}
    </div>
  );
}

interface SolicitudPanel { id: string; codigo: string; estado: string }
interface MaquinaPanel { id: string; nombre: string; codigo: string; area: string; detencion_abierta: { codigo: string; inicio: string } | null; solicitudes_abiertas: SolicitudPanel[] }

/** Máquinas que mantenimiento ya entregó: producción confirma aquí la puesta en marcha sin entrar al panel. */
function PuestasPendientes() {
  const qc = useQueryClient();
  const panel = useQuery({ queryKey: ['panel'], queryFn: () => api.get<{ hora_servidor: string; maquinas: MaquinaPanel[] }>('/produccion/panel'), refetchInterval: 15_000 });
  const transcurrido = useRelojServidor(panel.data?.hora_servidor);
  const [puestaEn, setPuestaEn] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const entregas = (panel.data?.maquinas ?? []).flatMap((m) =>
    m.solicitudes_abiertas.filter((s) => s.estado === 'PENDIENTE_PUESTA_EN_MARCHA').map((s) => ({ m, s })));
  if (!aviso && entregas.length === 0) return <MensajeError error={panel.error} />;
  return (
    <div className="tarjeta" style={{ borderLeft: '4px solid var(--verde)' }}>
      <h2 style={{ marginTop: 0 }}>Máquinas entregadas por mantenimiento ({entregas.length})</h2>
      {aviso && <div className="alerta ok">{aviso} <button className="btn secundario chico" onClick={() => setAviso(null)}>Cerrar</button></div>}
      {entregas.map(({ m, s }) => (
        <div key={s.id} className="alerta ok" style={{ marginTop: 6 }}>
          <b><Link to={`/app/maquinas/${m.id}`}>{m.nombre}</Link></b> · {m.codigo} · {m.area}
          <div>Mantenimiento entregó la máquina (solicitud <Link to={`/app/solicitudes/${s.id}`}>{s.codigo}</Link>).
            {m.detencion_abierta && <> Detenida hace <span className="mono">{duracion(transcurrido(m.detencion_abierta.inicio))}</span> · {m.detencion_abierta.codigo}.</>}</div>
          <button className="btn exito chico" style={{ marginTop: 6 }} onClick={() => setPuestaEn(s.id)}>Confirmar puesta en marcha</button>
        </div>
      ))}
      {puestaEn && <DialogoPuesta id={puestaEn} alCerrar={() => setPuestaEn(null)}
        alListo={(det) => { setPuestaEn(null); setAviso(`Puesta en marcha confirmada. Solicitud cerrada.${det ? ` Detención ${det} terminada: la máquina vuelve a producción.` : ''}`);
          void qc.invalidateQueries({ queryKey: ['panel'] }); void qc.invalidateQueries({ queryKey: ['maquinas'] }); }} />}
    </div>
  );
}
