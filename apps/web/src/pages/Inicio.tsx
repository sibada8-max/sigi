import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import type { Maquina } from '../lib/tipos';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError } from '../components/ui';
import { TarjetasMaquinas } from './Maquinas';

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
      {puede('solicitud.atender') && <Link to="/app/mantenimiento" className="btn" style={{ display: 'inline-block', marginBottom: 12 }}>Ir a mi panel de mantenimiento</Link>}
      {puede('loto.autorizar') && <Link to="/app/loto" className="btn" style={{ display: 'inline-block', margin: '0 0 12px 8px' }}>Permisos LOTO</Link>}
      {puede('orden.ejecutar') && !puede('solicitud.atender') && (
        <div className="acciones" style={{ marginBottom: 12 }}>
          <Link to="/app/preventivo" className="btn">Mis órdenes de trabajo</Link>
          <Link to="/app/solicitudes" className="btn secundario">Llamados activos</Link>
          {puede('loto.ver') && <Link to="/app/loto" className="btn secundario">Bloqueos activos</Link>}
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
