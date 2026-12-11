import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { useSesion } from '../lib/sesion';
import type { Catalogo } from '../lib/tipos';
import { Cargando, MensajeError, Modal, erroresDeCampo } from '../components/ui';

interface Calendario {
  planta: { id: string; nombre: string };
  horarios: { id: string; codigo: string; nombre: string; inicio_min: number; fin_min: number; orden: number }[];
  turnos: { id: string; codigo: string; nombre: string; rotativo: boolean }[];
  celdas: { fecha: string; horario_id: string; turno_id: string | null; cambio: boolean }[];
  tecnicos: { id: string; tipo: string; turno_id: string; turno: string; usuario_id: string; nombres: string; apellidos: string; telefono: string | null }[];
  rotacion: { nombre: string; fecha_ancla: string; largo_dias: number } | null;
  actual: { turno_id: string; horario_id: string | null; fecha: string } | null;
}
interface Cambio { id: string; fecha: string; motivo: string; creado_en: string; horario: string; turno: string | null; creado_por: string }

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['do', 'lu', 'ma', 'mi', 'ju', 'vi', 'sá'];
const TIPOS: Record<string, string> = { TECNICO_ELECTRICO: 'Eléctrico', TECNICO_MECANICO: 'Mecánico', SUPERVISOR_TURNO: 'Supervisor' };
const iso = (a: number, m: number, d: number) => `${a}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** Calendario de turnos rotativos (A, B, C, D) generado automáticamente, con técnicos de cada turno y cambios puntuales. */
export function CalendarioTurnos() {
  const { puede } = useSesion();
  const admin = puede('admin.turnos.gestionar');
  const hoy = new Date();
  const [mes, setMes] = useState({ a: hoy.getFullYear(), m: hoy.getMonth() });
  const [planta, setPlanta] = useState('');
  const [editar, setEditar] = useState<{ fecha: string; horario_id: string; turno_id: string | null } | null>(null);
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const dias = new Date(mes.a, mes.m + 1, 0).getDate();
  const desde = iso(mes.a, mes.m, 1); const hasta = iso(mes.a, mes.m, dias);
  const q = useQuery({
    queryKey: ['calendario', planta, desde],
    queryFn: () => api.get<Calendario>(`/turnos/calendario?desde=${desde}&hasta=${hasta}${planta ? `&planta_id=${planta}` : ''}`),
  });
  const cambios = useQuery({ queryKey: ['calendario-cambios'], queryFn: () => api.get<Cambio[]>('/admin/calendario/cambios'), enabled: admin });
  const mover = (n: number) => setMes(({ a, m }) => { const d = new Date(a, m + n, 1); return { a: d.getFullYear(), m: d.getMonth() }; });
  const c = q.data;
  const turno = (id: string | null) => c?.turnos.find((t) => t.id === id)?.codigo ?? '—';
  const celda = (fecha: string, h: string) => c?.celdas.find((x) => x.fecha === fecha && x.horario_id === h);
  const hoyIso = iso(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  // Solo se muestran los horarios que se usan en el mes (por ejemplo, "Tarde 15:00 a 24:00" aparece en algunos días).
  const horarios = c?.horarios.filter((h) => c.celdas.some((x) => x.horario_id === h.id)) ?? [];

  return (
    <div>
      <h1>Calendario de turnos</h1>
      <div className="acciones" style={{ marginBottom: 12 }}>
        {(cat.data?.plantas.length ?? 0) > 1 && (
          <select aria-label="Planta" value={planta} onChange={(e) => setPlanta(e.target.value)} style={{ width: 'auto' }}>
            <option value="">{cat.data?.plantas[0]?.nombre}</option>
            {cat.data?.plantas.slice(1).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
          </select>
        )}
        <button className="btn secundario chico" onClick={() => mover(-1)}>◀</button>
        <b style={{ minWidth: 140, textAlign: 'center' }}>{MESES[mes.m]} {mes.a}</b>
        <button className="btn secundario chico" onClick={() => mover(1)}>▶</button>
        <button className="btn secundario chico" onClick={() => setMes({ a: hoy.getFullYear(), m: hoy.getMonth() })}>Hoy</button>
      </div>
      <MensajeError error={q.error} />
      {q.isLoading || !c ? <Cargando /> : (
        <>
          {c.actual && <div className="alerta info">Turno vigente ahora: <b>Turno {turno(c.actual.turno_id)}</b>{c.actual.horario_id ? ` · ${c.horarios.find((h) => h.id === c.actual!.horario_id)?.nombre}` : ''}</div>}
          {!c.rotacion && <div className="alerta error">Esta planta no tiene una rotación configurada.</div>}
          <div className="tarjeta tabla-caja">
            <table className="calendario">
              <thead>
                <tr><th style={{ textAlign: 'left' }}>Horario</th>{Array.from({ length: dias }, (_v, i) => {
                  const f = iso(mes.a, mes.m, i + 1);
                  return <th key={f} className={f === hoyIso ? 'hoy' : ''}>{DIAS[new Date(mes.a, mes.m, i + 1).getDay()]}<br />{i + 1}</th>;
                })}</tr>
              </thead>
              <tbody>
                {horarios.map((h) => (
                  <tr key={h.id}>
                    <th style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>{h.nombre}</th>
                    {Array.from({ length: dias }, (_v, i) => {
                      const f = iso(mes.a, mes.m, i + 1); const x = celda(f, h.id); const cod = x?.turno_id ? turno(x.turno_id) : x ? '—' : '';
                      return (
                        <td key={f} className={`${x?.turno_id ? `turno-${cod}` : ''} ${x?.cambio ? 'cambio' : ''} ${f === hoyIso ? 'hoy' : ''}`}
                          title={x?.cambio ? (x.turno_id ? 'Cambio puntual sobre la rotación' : 'Cambio puntual: nadie trabaja este horario') : undefined}
                          style={admin ? { cursor: 'pointer' } : undefined}
                          onClick={admin ? () => setEditar({ fecha: f, horario_id: h.id, turno_id: x?.turno_id ?? null }) : undefined}>
                          {x ? cod : ''}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                <tr>
                  <th style={{ textAlign: 'left' }}>Libre</th>
                  {Array.from({ length: dias }, (_v, i) => {
                    const f = iso(mes.a, mes.m, i + 1);
                    const trabajan = new Set(c.celdas.filter((x) => x.fecha === f && x.turno_id).map((x) => x.turno_id));
                    return <td key={f}>{c.turnos.filter((t) => t.rotativo && !trabajan.has(t.id)).map((t) => t.codigo).join(' ')}</td>;
                  })}
                </tr>
              </tbody>
            </table>
            <p style={{ fontSize: '0.8rem', color: 'var(--gris-3)' }}>
              {c.rotacion ? `Rotación automática de ${c.rotacion.largo_dias} días desde ${c.rotacion.fecha_ancla}. ` : ''}
              El turno de noche de 23:00 a 07:00 se anota en el día en que termina, como en el calendario de planta.
              {admin && ' Haga clic en un día para registrar un cambio puntual (feriado o cambio acordado).'}
            </p>
          </div>

          <h2>Técnicos de turno</h2>
          <div className="rejilla">
            {c.turnos.filter((t) => t.rotativo).map((t) => (
              <div key={t.id} className={`tarjeta turno-${t.codigo}`}>
                <h3 style={{ marginTop: 0 }}>{t.nombre}</h3>
                {c.tecnicos.filter((x) => x.turno_id === t.id).map((x) => (
                  <div key={x.id}>{TIPOS[x.tipo] ?? x.tipo}: <b>{x.nombres} {x.apellidos}</b>{x.telefono ? ` · ${x.telefono}` : ''}</div>
                ))}
                {!c.tecnicos.some((x) => x.turno_id === t.id) && <p className="vacio">Sin técnicos asignados</p>}
              </div>
            ))}
          </div>
          {puede('admin.usuarios.gestionar', 'admin.responsabilidades.gestionar') && (
            <p style={{ fontSize: '0.85rem' }}>
              Para cambiar el nombre de un técnico edítelo en <Link to="/app/admin/usuarios">Usuarios</Link>; para cambiar quién cubre cada turno, en{' '}
              <Link to="/app/admin/responsabilidades">Responsabilidades</Link> (tipo técnico eléctrico o mecánico, con el turno).
            </p>
          )}

          {admin && (
            <>
              <h2>Cambios puntuales</h2>
              <MensajeError error={cambios.error} />
              {cambios.data?.length ? <CambiosTabla cambios={cambios.data} /> : <p className="vacio">Sin cambios: rige la rotación.</p>}
            </>
          )}
        </>
      )}
      {editar && c && <DialogoCambio c={c} valor={editar} alCerrar={() => setEditar(null)} />}
    </div>
  );
}

function CambiosTabla({ cambios }: { cambios: Cambio[] }) {
  const qc = useQueryClient();
  const quitar = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/calendario/cambios/${id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['calendario'] }); void qc.invalidateQueries({ queryKey: ['calendario-cambios'] }); },
  });
  return (
    <div className="tarjeta tabla-caja" style={{ padding: 0 }}>
      <MensajeError error={quitar.error} />
      <table><thead><tr><th>Fecha</th><th>Horario</th><th>Turno</th><th>Motivo</th><th>Registró</th><th></th></tr></thead>
        <tbody>{cambios.map((x) => (
          <tr key={x.id}><td>{String(x.fecha).slice(0, 10)}</td><td>{x.horario}</td><td>{x.turno ?? 'Nadie'}</td><td>{x.motivo}</td>
            <td>{x.creado_por} · {fechaHora(x.creado_en)}</td>
            <td><button className="btn secundario chico" disabled={quitar.isPending} onClick={() => quitar.mutate(x.id)}>Volver a la rotación</button></td></tr>
        ))}</tbody></table>
    </div>
  );
}

function DialogoCambio({ c, valor, alCerrar }: { c: Calendario; valor: { fecha: string; horario_id: string; turno_id: string | null }; alCerrar: () => void }) {
  const qc = useQueryClient();
  const [turnoId, setTurnoId] = useState(valor.turno_id ?? '');
  const [motivo, setMotivo] = useState('');
  const m = useMutation({
    mutationFn: () => api.put('/admin/calendario/cambios', { fecha: valor.fecha, horario_id: valor.horario_id, turno_id: turnoId || null, motivo }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['calendario'] }); void qc.invalidateQueries({ queryKey: ['calendario-cambios'] }); alCerrar(); },
  });
  const e = erroresDeCampo(m.error);
  const h = c.horarios.find((x) => x.id === valor.horario_id);
  return (
    <Modal titulo={`Cambio puntual · ${valor.fecha}`} alCerrar={alCerrar}>
      <form onSubmit={(ev) => { ev.preventDefault(); m.mutate(); }}>
        <p>{h?.nombre}. El cambio reemplaza lo que indica la rotación solo para este día y horario, y queda registrado.</p>
        {m.error && !e.motivo ? <MensajeError error={m.error} /> : null}
        <div className="campo"><label htmlFor="ct">Turno que trabaja</label>
          <select id="ct" value={turnoId} onChange={(x) => setTurnoId(x.target.value)}>
            <option value="">Nadie (por ejemplo, feriado)</option>
            {c.turnos.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
          </select></div>
        <div className="campo"><label htmlFor="cm">Motivo *</label>
          <input id="cm" required minLength={3} value={motivo} onChange={(x) => setMotivo(x.target.value)} />
          {e.motivo && <span className="error">{e.motivo}</span>}</div>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar cambio</button>
      </form>
    </Modal>
  );
}
