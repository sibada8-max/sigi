import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_RESPONSABILIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import type { Maquina } from '../lib/tipos';
import { Cargando, Estado, MensajeError } from '../components/ui';

export function TarjetasMaquinas({ maquinas }: { maquinas: Maquina[] }) {
  if (!maquinas.length) return <div className="vacio">No tiene máquinas asignadas. Solicite al administrador que configure su alcance.</div>;
  return (
    <div className="tarjetas-maquina">
      {maquinas.map((m) => (
        <Link key={m.id} to={`/app/maquinas/${m.id}`} className="maquina">
          <h3>{m.nombre}</h3>
          <div className="mono">{m.codigo}</div>
          <div className="ubic">{m.planta} · {m.nave} · {m.area}</div>
        </Link>
      ))}
    </div>
  );
}

export function Maquinas() {
  const [buscar, setBuscar] = useState('');
  const q = useQuery({ queryKey: ['maquinas', buscar], queryFn: () => api.get<Maquina[]>(`/maquinas${buscar ? `?buscar=${encodeURIComponent(buscar)}` : ''}`) });
  return (
    <div>
      <h1>Máquinas</h1>
      <div className="barra-filtros"><div className="campo"><label htmlFor="b-maq">Buscar</label>
        <input id="b-maq" placeholder="Nombre o código" value={buscar} onChange={(e) => setBuscar(e.target.value)} /></div></div>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : <TarjetasMaquinas maquinas={q.data!} />}
    </div>
  );
}

interface Ficha {
  maquina: Maquina;
  responsables: { id: string; tipo: keyof typeof NOMBRES_RESPONSABILIDAD; nombres: string; apellidos: string; turno: string | null; especialidad: string | null; maquina_id: string | null; area_id: string | null; nave_id: string | null }[];
  eventos: { id: string; ocurrido_en: string; tipo: string; observaciones: string | null; nombres: string | null; apellidos: string | null }[];
  cambios: { id: string; ocurrido_en: string; operacion: string; cambios: string[] | null; nombres: string | null; apellidos: string | null }[];
}

/** Ficha digital de la máquina (sección 12). Las secciones de fallas, intervenciones, LOTO y documentos se agregan en sus etapas. */
export function FichaMaquina() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['maquina', id], queryFn: () => api.get<Ficha>(`/maquinas/${id}`) });
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const { maquina: m, responsables, eventos, cambios } = q.data!;
  const quien = (x: { nombres: string | null; apellidos: string | null }) => (x.nombres ? `${x.nombres} ${x.apellidos}` : 'sistema');
  const fila = (k: string, v: string | null) => <tr><th style={{ width: 200, position: 'static' }}>{k}</th><td>{v || '—'}</td></tr>;
  return (
    <div>
      <div className="cabecera">
        <div><h1 style={{ marginBottom: 2 }}>{m.nombre}</h1><span className="mono">{m.codigo}</span></div>
        <Estado activo={m.activo} />
      </div>
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Identificación</h2>
          <table><tbody>
            {fila('Planta', m.planta)}{fila('Nave', m.nave)}{fila('Área', m.area)}{fila('Ubicación', m.ubicacion)}
            {fila('Fabricante', m.fabricante)}{fila('Modelo', m.modelo)}{fila('N.º de serie', m.numero_serie)}
            {fila('Fecha de instalación', m.fecha_instalacion)}{fila('Descripción', m.descripcion)}
          </tbody></table>
        </div>
        <div className="tarjeta">
          <h2>Responsables</h2>
          {responsables.length === 0 ? <div className="vacio">Sin responsables asignados</div> : (
            <table><tbody>{responsables.map((r) => (
              <tr key={r.id}><td>{NOMBRES_RESPONSABILIDAD[r.tipo] ?? r.tipo}</td><td>{r.nombres} {r.apellidos}</td>
                <td style={{ color: 'var(--gris-3)' }}>{[r.maquina_id ? 'esta máquina' : r.area_id ? 'área' : r.nave_id ? 'nave' : 'planta', r.turno, r.especialidad].filter(Boolean).join(' · ')}</td></tr>
            ))}</tbody></table>
          )}
        </div>
      </div>
      <div className="alerta aviso">
        Historial de fallas, intervenciones, tiempos de detención, puntos LOTO, matrices de riesgo, repuestos y documentos: se incorporan a esta ficha en las etapas 2 a 5.
      </div>
      <div className="tarjeta">
        <h2>Bitácora de la máquina</h2>
        {eventos.length === 0 ? <div className="vacio">Sin eventos</div> : (
          <div className="tabla-caja"><table>
            <thead><tr><th>Fecha y hora</th><th>Evento</th><th>Responsable</th><th>Observaciones</th></tr></thead>
            <tbody>{eventos.map((e) => <tr key={e.id}><td>{fechaHora(e.ocurrido_en)}</td><td className="mono">{e.tipo}</td><td>{quien(e)}</td><td>{e.observaciones ?? '—'}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
      <div className="tarjeta">
        <h2>Cambios en la ficha</h2>
        {cambios.length === 0 ? <div className="vacio">Sin cambios</div> : (
          <div className="tabla-caja"><table>
            <thead><tr><th>Fecha y hora</th><th>Operación</th><th>Campos</th><th>Responsable</th></tr></thead>
            <tbody>{cambios.map((c) => <tr key={c.id}><td>{fechaHora(c.ocurrido_en)}</td><td>{c.operacion}</td><td>{c.cambios?.join(', ') ?? '—'}</td><td>{quien(c)}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
