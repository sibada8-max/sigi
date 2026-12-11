import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';

interface Evento { id: string; ocurrido_en: string; tipo: string; entidad: string; entidad_id: string | null; observaciones: string | null; username: string | null; maquina: string | null; ip: string | null; estado_anterior: string | null; estado_nuevo: string | null }
interface Cambio { id: string; ocurrido_en: string; tabla: string; registro_id: string; operacion: string; cambios: string[] | null; antes: Record<string, unknown> | null; despues: Record<string, unknown> | null; username: string | null }

/** Bitácora de eventos y auditoría de cambios. Solo lectura: los registros son inmutables. */
export function Auditoria() {
  const [vista, setVista] = useState<'eventos' | 'cambios'>('eventos');
  const [tipo, setTipo] = useState('');
  const [tabla, setTabla] = useState('');
  const [abierto, setAbierto] = useState<string | null>(null);
  const eventos = useQuery({ queryKey: ['eventos', tipo], queryFn: () => api.get<Evento[]>(`/eventos?limite=200${tipo ? `&tipo=${encodeURIComponent(tipo)}` : ''}`), enabled: vista === 'eventos' });
  const cambios = useQuery({ queryKey: ['auditoria', tabla], queryFn: () => api.get<Cambio[]>(`/auditoria?limite=200${tabla ? `&tabla=${tabla}` : ''}`), enabled: vista === 'cambios' });

  return (
    <div>
      <h1>Auditoría</h1>
      <div className="pestanas">
        <button className={vista === 'eventos' ? 'activa' : ''} onClick={() => setVista('eventos')}>Bitácora de eventos</button>
        <button className={vista === 'cambios' ? 'activa' : ''} onClick={() => setVista('cambios')}>Cambios en datos</button>
      </div>
      <div className="alerta info">Las horas son del servidor. Estos registros no pueden modificarse ni eliminarse.</div>
      {vista === 'eventos' ? (
        <>
          <div className="barra-filtros"><div className="campo"><label htmlFor="f-tipo">Tipo de evento</label>
            <input id="f-tipo" placeholder="Ej.: LOGIN_FALLIDO" value={tipo} onChange={(e) => setTipo(e.target.value.toUpperCase())} /></div></div>
          <MensajeError error={eventos.error} />
          {eventos.isLoading ? <Cargando /> : (
            <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
              <thead><tr><th>Fecha y hora</th><th>Evento</th><th>Usuario</th><th>Entidad</th><th>Máquina</th><th>Observaciones</th><th>IP</th></tr></thead>
              <tbody>{eventos.data!.map((e) => (
                <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td><td>{e.username ?? 'sistema'}</td>
                  <td>{e.entidad}</td><td>{e.maquina ?? '—'}</td><td>{e.observaciones ?? '—'}</td><td className="mono">{e.ip ?? '—'}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </>
      ) : (
        <>
          <div className="barra-filtros"><div className="campo"><label htmlFor="f-tabla">Tabla</label>
            <select id="f-tabla" value={tabla} onChange={(e) => setTabla(e.target.value)}>
              <option value="">Todas</option>
              {['usuario', 'usuario_rol', 'usuario_permiso', 'usuario_alcance', 'rol', 'rol_permiso', 'planta', 'nave', 'area', 'departamento', 'puesto_trabajo', 'especialidad', 'turno', 'maquina', 'responsabilidad']
                .map((t) => <option key={t} value={t}>{t}</option>)}
            </select></div></div>
          <MensajeError error={cambios.error} />
          {cambios.isLoading ? <Cargando /> : (
            <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
              <thead><tr><th>Fecha y hora</th><th>Operación</th><th>Tabla</th><th>Campos</th><th>Usuario</th><th></th></tr></thead>
              <tbody>{cambios.data!.map((c) => (
                <Fragment key={c.id}>
                  <tr><td>{fechaHora(c.ocurrido_en)}</td><td>{c.operacion}</td><td className="mono">{c.tabla}</td>
                    <td>{c.cambios?.join(', ') ?? '—'}</td><td>{c.username ?? 'sistema'}</td>
                    <td><button className="btn secundario chico" onClick={() => setAbierto(abierto === c.id ? null : c.id)}>{abierto === c.id ? 'Ocultar' : 'Detalle'}</button></td></tr>
                  {abierto === c.id && (
                    <tr><td colSpan={6}>
                      <div className="rejilla">
                        <div><b>Antes</b><pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{c.antes ? JSON.stringify(c.antes, null, 2) : '—'}</pre></div>
                        <div><b>Después</b><pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{c.despues ? JSON.stringify(c.despues, null, 2) : '—'}</pre></div>
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              ))}</tbody>
            </table></div>
          )}
        </>
      )}
    </div>
  );
}
