import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NOMBRES_ENERGIA } from '@sigi/shared';
import { api } from '../lib/api';

/** Tarea tipo que prevención dejó cargada (procedimiento vigente con energías, puntos a bloquear y permisos requeridos). */
export interface TareaTipo {
  id: string; familia_id: string; codigo: string; version: number; nombre_actividad: string; descripcion: string | null; equipos: string | null; epp: string | null;
  matriz_familia_id: string | null; matriz_nombre: string | null; archivo_id: string | null; exige_loto: boolean; energias: string[];
  tipos_permiso: { id: string; codigo: string; nombre: string; exige_loto: boolean }[];
  puntos: { id: string; codigo: string; tipo_energia: string; descripcion: string; ubicacion: string; dispositivo: string }[];
}

const energia = (e: string) => NOMBRES_ENERGIA[e as keyof typeof NOMBRES_ENERGIA] ?? e;

/**
 * Campo "Trabajo a realizar" (v0.9.0): mientras el supervisor escribe, SIGI sugiere las tareas que prevención cargó para la
 * máquina; al elegir una, se cargan solos el procedimiento, la matriz, los bloqueos y los permisos que exige.
 */
export function CampoTareaTipo({ id, maquinaId, titulo, tarea, alCambiarTitulo, alElegir, error }: {
  id: string; maquinaId: string; titulo: string; tarea: TareaTipo | null; error?: string;
  alCambiarTitulo: (t: string) => void; alElegir: (t: TareaTipo | null) => void;
}) {
  const [q, setQ] = useState(titulo);
  const [abierto, setAbierto] = useState(false);
  useEffect(() => { const r = window.setTimeout(() => setQ(titulo), 250); return () => window.clearTimeout(r); }, [titulo]);
  const sug = useQuery({ queryKey: ['tareas-tipo', maquinaId, q], enabled: !!maquinaId,
    queryFn: () => api.get<TareaTipo[]>(`/procedimientos/sugerencias?maquina_id=${maquinaId}&q=${encodeURIComponent(q)}`) });
  const lista = (sug.data ?? []).filter((s) => s.id !== tarea?.id);
  return (
    <div className="campo" style={{ position: 'relative' }}>
      <label htmlFor={id}>Trabajo a realizar *</label>
      <input id={id} required minLength={3} autoComplete="off" value={titulo} placeholder={maquinaId ? 'Escriba el trabajo, por ejemplo: limpieza pulper' : 'Primero elija la máquina'}
        onFocus={() => setAbierto(true)} onBlur={() => window.setTimeout(() => setAbierto(false), 200)}
        onChange={(x) => { alCambiarTitulo(x.target.value); setAbierto(true); if (tarea && x.target.value !== tarea.nombre_actividad) alElegir(null); }} />
      {error && <span className="error">{error}</span>}
      {abierto && maquinaId && lista.length > 0 && (
        <ul className="lista-limpia tarjeta" role="listbox" style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, margin: '2px 0 0', padding: 4, maxHeight: 260, overflowY: 'auto' }}>
          {lista.map((s) => (
            <li key={s.id}>
              <button type="button" className="enlace" style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px' }}
                onMouseDown={(x) => x.preventDefault()} onClick={() => { alCambiarTitulo(s.nombre_actividad); alElegir(s); setAbierto(false); }}>
                <b>{s.nombre_actividad}</b> <span className="mono" style={{ color: 'var(--gris-3)' }}>{s.codigo}</span>
                <div style={{ fontSize: '0.85rem', color: 'var(--gris-3)' }}>
                  {s.tipos_permiso.length ? s.tipos_permiso.map((t) => t.nombre).join(' + ') : 'Sin permisos especiales'}{s.exige_loto ? ' · bloqueo LOTO' : ''}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
      {maquinaId && titulo.length >= 3 && !tarea && sug.isSuccess && lista.length === 0 && (
        <div style={{ fontSize: '0.85rem', color: 'var(--gris-3)', marginTop: 4 }}>Prevención aún no carga esta tarea para la máquina: elija usted los permisos. Si después la cargan, SIGI la reconocerá por el nombre.</div>
      )}
    </div>
  );
}

/** Resumen de lo que trae la tarea tipo: procedimiento, matriz, equipos, energías y puntos a bloquear y permisos requeridos. */
export function ResumenTareaTipo({ t }: { t: TareaTipo }) {
  return (
    <div className="alerta" style={{ marginBottom: 12 }}>
      <div><b>Cargado por prevención:</b> procedimiento <span className="mono">{t.codigo} v{t.version}</span> · {t.nombre_actividad}</div>
      {t.matriz_nombre && <div><b>Matriz de riesgo:</b> {t.matriz_nombre}</div>}
      {t.equipos && <div><b>Equipos:</b> {t.equipos}</div>}
      <div><b>Permisos requeridos:</b> {t.tipos_permiso.length ? t.tipos_permiso.map((x) => x.nombre).join(', ') : 'ninguno además del procedimiento'}</div>
      {(t.energias.length > 0 || t.puntos.length > 0) && <div><b>Bloquear (LOTO):</b> {t.energias.map(energia).join(', ') || 'según puntos'}</div>}
      {t.puntos.length > 0 && (
        <ul style={{ margin: '4px 0 0' }}>
          {t.puntos.map((p) => <li key={p.id}><span className="mono">{p.codigo}</span> · {energia(p.tipo_energia)} · {p.descripcion} ({p.ubicacion})</li>)}
        </ul>
      )}
    </div>
  );
}
