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
  const maquinas = useQuery({ queryKey: ['maquinas', ''], queryFn: () => api.get<Maquina[]>('/maquinas'), enabled: verMaquinas });
  if (!yo) return null;
  return (
    <div>
      <h1>Hola, {yo.nombres}</h1>
      <div className="tarjeta">
        <b>Turno vigente:</b>{' '}
        {yo.turnos_actuales.length
          ? yo.turnos_actuales.map((t) => `${t.planta}: ${t.turno} (${t.hora_inicio} a ${t.hora_fin})`).join(' · ')
          : 'no hay turnos configurados para la hora actual'}
      </div>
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
