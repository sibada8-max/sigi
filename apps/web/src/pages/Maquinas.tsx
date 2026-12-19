import { SeguridadMaquina } from '../components/SeguridadMaquina';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_RESPONSABILIDAD } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import type { Maquina } from '../lib/tipos';
import { Cargando, Estado, MensajeError } from '../components/ui';
import { duracion } from './Produccion';

export function TarjetasMaquinas({ maquinas }: { maquinas: Maquina[] }) {
  if (!maquinas.length) return <div className="vacio">No tiene máquinas asignadas. Solicite al administrador que configure su alcance.</div>;
  return (
    <div className="tarjetas-maquina">
      {maquinas.map((m) => {
        const detenida = !!m.detencion_categoria;
        const conFalla = (m.solicitudes_abiertas ?? 0) > 0;
        const clase = detenida ? 'con-detencion' : conFalla || m.restringida ? 'con-falla' : '';
        return (
          <Link key={m.id} to={`/app/maquinas/${m.id}`} className={`maquina ${clase}`}>
            <h3>{m.nombre}</h3>
            <div className="mono">{m.codigo}</div>
            <div className="ubic">{m.planta} · {m.nave} · {m.area}</div>
            {detenida && <div className="estado rojo" style={{ marginTop: 6 }}>Detenida{m.detencion_categoria === 'TECNICA' ? ' por falla' : ' (operacional)'} desde {fechaHora(m.detenida_desde)}</div>}
            {!detenida && m.restringida && <div className="estado amarillo" style={{ marginTop: 6 }}>Operando con restricción</div>}
            {conFalla && <div style={{ fontSize: '0.85rem', marginTop: 4 }}>{m.solicitudes_abiertas} solicitud(es) abierta(s) · {m.solicitud_estado}</div>}
            {!detenida && !conFalla && !m.restringida && m.detencion_categoria !== undefined && <div className="estado verde" style={{ marginTop: 6 }}>Sin fallas abiertas</div>}
          </Link>
        );
      })}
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
  fallas: { id: string; codigo: string; reportado_en: string; categoria: string; prioridad: string; estado_maquina: string; descripcion: string; tipo: string;
    nombres: string; apellidos: string; solicitud_codigo: string | null; solicitud_estado: string | null }[];
  detenciones: { id: string; codigo: string; categoria: string; inicio: string; fin: string | null; segundos: number }[];
  registros: { id: string; fecha_turno: string; hora_inicio: string; hora_fin: string | null; volumen_producido: string | null; unidad: string; nombres: string; apellidos: string }[];
  resumen: { detenido_24h: number; detenido_7d: number; detenido_30d: number; fallas_30d: number };
}

/** Ficha digital de la máquina (sección 12). Las secciones de fallas, intervenciones, LOTO y documentos se agregan en sus etapas. */
export function FichaMaquina() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['maquina', id], queryFn: () => api.get<Ficha>(`/maquinas/${id}`) });
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const { maquina: m, responsables, eventos, cambios, fallas, detenciones, registros, resumen } = q.data!;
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
      <SeguridadMaquina maquinaId={m.id} maquina={m.nombre} />
      <h2>Tiempo detenido (sin doble conteo)</h2>
      <div className="resumen">
        <div className="tarjeta"><div className="valor mono">{duracion(resumen.detenido_24h)}</div>últimas 24 h</div>
        <div className="tarjeta"><div className="valor mono">{duracion(resumen.detenido_7d)}</div>últimos 7 días</div>
        <div className="tarjeta"><div className="valor mono">{duracion(resumen.detenido_30d)}</div>últimos 30 días</div>
        <div className="tarjeta"><div className="valor">{resumen.fallas_30d}</div>fallas técnicas en 30 días</div>
      </div>
      <div className="tarjeta">
        <h2>Historial de fallas</h2>
        {fallas.length === 0 ? <div className="vacio">Sin fallas registradas</div> : (
          <div className="tabla-caja"><table>
            <thead><tr><th>Falla</th><th>Fecha y hora</th><th>Tipo</th><th>Prioridad</th><th>Descripción</th><th>Reportó</th><th>Solicitud</th></tr></thead>
            <tbody>{fallas.map((f) => (
              <tr key={f.id}><td className="mono">{f.codigo}</td><td>{fechaHora(f.reportado_en)}</td><td>{f.tipo}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{f.categoria === 'TECNICA' ? 'Técnica' : 'Operacional'}</div></td>
                <td>{f.prioridad}</td><td>{f.descripcion}</td><td>{f.nombres} {f.apellidos}</td><td>{f.solicitud_codigo ? <>{f.solicitud_codigo}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{f.solicitud_estado}</div></> : '—'}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <div className="rejilla">
        <div className="tarjeta">
          <h2>Detenciones</h2>
          {detenciones.length === 0 ? <div className="vacio">Sin detenciones</div> : (
            <div className="tabla-caja"><table>
              <thead><tr><th>Código</th><th>Inicio</th><th>Fin</th><th>Duración</th></tr></thead>
              <tbody>{detenciones.map((d) => <tr key={d.id}><td className="mono">{d.codigo}<div style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>{d.categoria === 'TECNICA' ? 'Técnica' : 'Operacional'}</div></td><td>{fechaHora(d.inicio)}</td><td>{d.fin ? fechaHora(d.fin) : <b>en curso</b>}</td><td className="mono">{duracion(d.segundos)}</td></tr>)}</tbody>
            </table></div>
          )}
        </div>
        <div className="tarjeta">
          <h2>Registros de producción</h2>
          {registros.length === 0 ? <div className="vacio">Sin registros</div> : (
            <div className="tabla-caja"><table>
              <thead><tr><th>Fecha turno</th><th>Inicio</th><th>Fin</th><th>Volumen</th><th>Operador</th></tr></thead>
              <tbody>{registros.map((r) => <tr key={r.id}><td>{r.fecha_turno}</td><td>{fechaHora(r.hora_inicio)}</td><td>{r.hora_fin ? fechaHora(r.hora_fin) : <b>abierto</b>}</td><td>{r.volumen_producido !== null ? `${Number(r.volumen_producido).toLocaleString('es-CL')} ${r.unidad}` : '—'}</td><td>{r.nombres} {r.apellidos}</td></tr>)}</tbody>
            </table></div>
          )}
        </div>
      </div>
      <div className="alerta aviso">
        El historial de intervenciones técnicas y repuestos por máquina se incorporará a esta ficha más adelante.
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
