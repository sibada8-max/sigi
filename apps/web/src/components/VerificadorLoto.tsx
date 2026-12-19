import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_ENERGIA, PREGUNTAS_CIERRE_LOTO, PREGUNTAS_METODOLOGIA_LOTO } from '@sigi/shared';
import { api, fechaHora } from '../lib/api';
import { CampoCredencial, type Credencial } from './Credencial';
import { Cargando, MensajeError, Modal, erroresDeCampo } from './ui';

type Respuesta = 'SI' | 'NO' | 'NA';
export interface RespuestaMetodologia { n: number; respuesta: Respuesta | null; observacion: string }
export const metodologiaVacia = (): RespuestaMetodologia[] => PREGUNTAS_METODOLOGIA_LOTO.map((_p, i) => ({ n: i + 1, respuesta: null, observacion: '' }));
/** Cuerpo para la API: las 6 respuestas con su observación (vacía = sin observación). */
export const metodologiaCuerpo = (m: RespuestaMetodologia[]) => m.map((x) => ({ n: x.n, respuesta: x.respuesta, observacion: x.observacion.trim() || null }));
const TEXTO: Record<Respuesta, string> = { SI: 'Sí', NO: 'No', NA: 'N/A' };

/**
 * III. Metodología de bloqueo y etiquetado (verificador LOTO de prevención) y encabezado: área solicitante y empresa.
 * Se responde al declarar los bloqueos terminados. Ninguna en NO; la 4 y la 6 deben ser Sí; un N/A se explica.
 */
export function CamposVerificador({ metodologia, alCambiar, area, alCambiarArea, empresa, alCambiarEmpresa, error }: {
  metodologia: RespuestaMetodologia[]; alCambiar: (m: RespuestaMetodologia[]) => void; area: string; alCambiarArea: (v: string) => void;
  empresa: string; alCambiarEmpresa: (v: string) => void; error?: string;
}) {
  const poner = (n: number, cambio: Partial<RespuestaMetodologia>) => alCambiar(metodologia.map((x) => (x.n === n ? { ...x, ...cambio } : x)));
  return (
    <fieldset className="campo">
      <legend>Verificador LOTO · metodología de bloqueo y etiquetado</legend>
      <div className="rejilla-2">
        <div className="campo"><label htmlFor="vl-area">Área solicitante</label><input id="vl-area" value={area} onChange={(x) => alCambiarArea(x.target.value)} placeholder="Automático: área y nave de la máquina" /></div>
        <div className="campo"><label htmlFor="vl-emp">Empresa</label>
          <select id="vl-emp" value={empresa} onChange={(x) => alCambiarEmpresa(x.target.value)}>
            <option value="">Automático (EE.CC. si es trabajo de contratista)</option><option value="PLANTA">Planta</option><option value="EECC">EE.CC. (contratista)</option>
          </select></div>
      </div>
      {error && <span className="error">{error}</span>}
      <div className="acciones" style={{ margin: '4px 0' }}>
        <button type="button" className="btn secundario chico" disabled={metodologia.every((x) => x.respuesta)}
          onClick={() => alCambiar(metodologia.map((x) => (x.respuesta ? x : { ...x, respuesta: 'SI' })))}>Confirmar todas SÍ</button>
        <small style={{ color: 'var(--gris-3)' }}>Marca Sí en las que falten. Hágalo solo después de revisar en terreno: su clave lo respalda.</small>
      </div>
      <ol className="metodologia">
        {PREGUNTAS_METODOLOGIA_LOTO.map((p, i) => {
          const r = metodologia[i]!;
          return (
            <li key={r.n}>
              <div>{p}</div>
              <div className="acciones" role="radiogroup" aria-label={`Respuesta pregunta ${r.n}`}>
                {(['SI', 'NO', 'NA'] as const).map((v) => (
                  <label key={v} className="casilla"><input type="radio" name={`met-${r.n}`} required checked={r.respuesta === v} onChange={() => poner(r.n, { respuesta: v })} /> {TEXTO[v]}</label>
                ))}
                <input aria-label={`Observación pregunta ${r.n}`} placeholder={r.respuesta === 'NA' ? 'Por qué no aplica *' : 'Observación'} value={r.observacion}
                  required={r.respuesta === 'NA'} onChange={(x) => poner(r.n, { observacion: x.target.value })} style={{ flex: 1, minWidth: 160 }} />
              </div>
              {r.respuesta === 'NO' && <span className="error">Con un NO no se declaran los bloqueos terminados: corrija la condición primero.</span>}
              {(r.n === 4 || r.n === 6) && r.respuesta === 'NA' && <span className="error">Esta pregunta debe ser Sí.</span>}
            </li>
          );
        })}
      </ol>
    </fieldset>
  );
}

interface Firma { rol: string; nombre: string; firmado_en: string; observaciones: string | null }
interface Verificador {
  id: string; codigo: string; version: string;
  encabezado: { equipo: string | null; fecha: string; area_solicitante: string | null; empresa: 'PLANTA' | 'EECC' | null; supervisor: string | null; trabajo: string | null; grupal: boolean };
  energias: { tipo: keyof typeof NOMBRES_ENERGIA; tags: string[] }[]; candados_declarados: string | null;
  ejecutantes: { nombre: string; cargo: string | null; candados: string[] }[];
  metodologia: { n: number; pregunta: string; respuesta: Respuesta | null; observacion: string | null }[];
  trabajadores: { nombre: string; empresa: string | null; candado: string; colocado_en: string; retirado_en: string | null; retiro_modo: string | null }[];
  autorizacion: {
    supervisor_trabajo: { firma: Firma | null; candado: { nombre: string; candado: string; colocado_en: string } | null };
    solicitante_servicio: { firma: Firma | null; solicitante: string | null };
    prevencion: { nombre: string | null; firmado_en: string; modo: string; observaciones: string | null; revisado_por: string | null; revision_resultado: string | null } | null;
    bloqueos_por: string | null;
  };
  cierre: { preguntas: { n: number; pregunta: string; respuesta: Respuesta | null; informacion: string | null }[]; responsable: string | null; cerrado_en: string | null;
    observaciones: string | null; retiro_declarado_en: string | null };
  yo: { puede_editar_encabezado: boolean; firmas_posibles: ('SUPERVISOR_TRABAJO' | 'SOLICITANTE_SERVICIO')[]; puede_cerrar: boolean };
}
const ENERGIAS_PAPEL = ['ELECTRICA', 'HIDRAULICA', 'NEUMATICA', 'QUIMICA', 'GAS', 'VAPOR', 'ALMACENADA', 'OTRA'] as const;
const NOMBRE_COLUMNA: Record<string, string> = { ALMACENADA: 'Residual', OTRA: 'Otros' };
const marca = (r: Respuesta | null, v: Respuesta) => (r === v ? 'X' : '');

/** Verificador operacional LOTO (formato de prevención V 0.2) con sus acciones; se imprime igual al papel. */
export function VerificadorLotoPagina() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['verificador-loto', id], queryFn: () => api.get<Verificador>(`/loto/${id}/verificador`) });
  const [dialogo, setDialogo] = useState<'SUPERVISOR_TRABAJO' | 'SOLICITANTE_SERVICIO' | 'cierre' | 'encabezado' | null>(null);
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const v = q.data!;
  const listo = () => { setDialogo(null); void qc.invalidateQueries({ queryKey: ['verificador-loto', id] }); };
  const otros = v.energias.filter((e) => !ENERGIAS_PAPEL.includes(e.tipo as never));
  return (
    <div className="hoja-formato">
      <div className="acciones solo-pantalla" style={{ marginBottom: 12 }}>
        <Link className="btn secundario chico" to="/app/loto">Volver a LOTO</Link>
        <button className="btn chico" onClick={() => window.print()}>Imprimir verificador</button>
        {v.yo.puede_editar_encabezado && <button className="btn secundario chico" onClick={() => setDialogo('encabezado')}>Área y empresa</button>}
        {v.yo.firmas_posibles.includes('SUPERVISOR_TRABAJO') && <button className="btn chico" onClick={() => setDialogo('SUPERVISOR_TRABAJO')}>Firmar como supervisor de trabajo</button>}
        {v.yo.firmas_posibles.includes('SOLICITANTE_SERVICIO') && <button className="btn chico" onClick={() => setDialogo('SOLICITANTE_SERVICIO')}>Firmar como solicitante del servicio</button>}
        {v.yo.puede_cerrar && <button className="btn exito chico" onClick={() => setDialogo('cierre')}>Cerrar verificador</button>}
      </div>
      {v.cierre.retiro_declarado_en && !v.cierre.cerrado_en && <div className="alerta aviso solo-pantalla">El bloqueo ya se retiró: falta el cierre del verificador (sección VI).</div>}
      <table className="formato">
        <tbody>
          <tr><th colSpan={6} className="titulo-formato">VERIFICADOR OPERACIONAL · AISLAMIENTO, BLOQUEO Y ETIQUETADO DE ENERGÍAS PELIGROSAS (LOTO)</th>
            <th colSpan={2}>N° {v.codigo}<br />{v.version}</th></tr>
          <tr><td colSpan={8} className="nota-formato">NOTIFICAR INMEDIATAMENTE CUALQUIER INCIDENTE O ACCIDENTE OCURRIDO DURANTE LA INTERVENCIÓN</td></tr>
          <tr><th>Equipo a intervenir</th><td colSpan={4}>{v.encabezado.equipo}</td><th>Fecha</th><td colSpan={2}>{fechaHora(v.encabezado.fecha)}</td></tr>
          <tr><th>Área solicitante</th><td colSpan={4}>{v.encabezado.area_solicitante ?? ''}</td><th>Empresa</th>
            <td colSpan={2}>EE.CC. [{v.encabezado.empresa === 'EECC' ? 'X' : ' '}] · Planta [{v.encabezado.empresa === 'PLANTA' ? 'X' : ' '}]</td></tr>
          <tr><th>Supervisor</th><td colSpan={7}>{v.encabezado.supervisor ?? ''}</td></tr>
          <tr><th>Trabajo / faena</th><td colSpan={7}>{v.encabezado.trabajo}{v.encabezado.grupal ? ' (bloqueo grupal)' : ''}</td></tr>

          <tr><th colSpan={8} className="seccion">I. IDENTIFICACIÓN DE FUENTES DE ENERGÍA</th></tr>
          <tr>{ENERGIAS_PAPEL.map((t) => <th key={t}>{NOMBRE_COLUMNA[t] ?? NOMBRES_ENERGIA[t]}</th>)}</tr>
          <tr>{ENERGIAS_PAPEL.map((t) => {
            const tags = [...(v.energias.find((e) => e.tipo === t)?.tags ?? []), ...(t === 'OTRA' ? otros.flatMap((o) => o.tags.map((g) => `${g} (${NOMBRES_ENERGIA[o.tipo]})`)) : [])];
            return <td key={t} className="mono">{tags.join(', ')}</td>;
          })}</tr>
          {v.candados_declarados && <tr><th>Candados declarados</th><td colSpan={7}>{v.candados_declarados}</td></tr>}

          <tr><th colSpan={8} className="seccion">II. EJECUTANTES DE LOS BLOQUEOS DE ENERGÍAS</th></tr>
          <tr><th>N°</th><th colSpan={2}>Nombre</th><th>Cargo</th><th colSpan={3}>N° candados</th><th>Firma</th></tr>
          {(v.ejecutantes.length ? v.ejecutantes : [{ nombre: v.autorizacion.bloqueos_por ?? '', cargo: null, candados: v.candados_declarados ? [v.candados_declarados] : [] }]).map((e, i) => (
            <tr key={i}><td>{i + 1}</td><td colSpan={2}>{e.nombre}</td><td>{e.cargo ?? ''}</td><td colSpan={3} className="mono">{e.candados.join(', ')}</td><td>Registrado en SIGI</td></tr>
          ))}

          <tr><th colSpan={8} className="seccion">III. METODOLOGÍA DE BLOQUEO Y ETIQUETADO DE ENERGÍA</th></tr>
          <tr><th>N°</th><th colSpan={3}>Descripción</th><th>Sí</th><th>No</th><th>N/A</th><th>Observación</th></tr>
          {v.metodologia.map((m) => (
            <tr key={m.n}><td>{m.n}</td><td colSpan={3}>{m.pregunta}</td><td className="centro">{marca(m.respuesta, 'SI')}</td><td className="centro">{marca(m.respuesta, 'NO')}</td>
              <td className="centro">{marca(m.respuesta, 'NA')}</td><td>{m.observacion ?? ''}</td></tr>
          ))}

          <tr><th colSpan={8} className="seccion">IV. REGISTRO DE TRABAJADORES EJECUTANTES DE LA INTERVENCIÓN</th></tr>
          <tr><th>N°</th><th colSpan={2}>Nombre</th><th>N° candado</th><th>Hora inicio</th><th>Hora salida</th><th colSpan={2}>Retiro candado</th></tr>
          {v.trabajadores.length === 0 && <tr><td colSpan={8} className="vacio">Sin candados personales registrados.</td></tr>}
          {v.trabajadores.map((t, i) => (
            <tr key={i}><td>{i + 1}</td><td colSpan={2}>{t.nombre}{t.empresa ? ` (${t.empresa})` : ''}</td><td className="mono">{t.candado}</td><td>{fechaHora(t.colocado_en)}</td>
              <td>{t.retirado_en ? fechaHora(t.retirado_en) : ''}</td><td colSpan={2}>{t.retirado_en ? (t.retiro_modo === 'EXCEPCIONAL' ? 'Retiro excepcional' : 'Propio, con firma') : 'Puesto'}</td></tr>
          ))}

          <tr><th colSpan={8} className="seccion">V. AUTORIZACIÓN DEL TRABAJO</th></tr>
          <tr><th>Cargo</th><th colSpan={2}>Nombre</th><th>Fecha</th><th>N° candado</th><th colSpan={2}>Firma</th><th>Observación</th></tr>
          <tr><th>Supervisor de trabajo</th>
            <td colSpan={2}>{v.autorizacion.supervisor_trabajo.firma?.nombre ?? v.autorizacion.supervisor_trabajo.candado?.nombre ?? ''}</td>
            <td>{fechaHora(v.autorizacion.supervisor_trabajo.firma?.firmado_en ?? v.autorizacion.supervisor_trabajo.candado?.colocado_en ?? null)}</td>
            <td className="mono">{v.autorizacion.supervisor_trabajo.candado?.candado ?? ''}</td>
            <td colSpan={2}>{v.autorizacion.supervisor_trabajo.firma ? 'Firmado con clave en SIGI' : 'Pendiente'}</td><td>{v.autorizacion.supervisor_trabajo.firma?.observaciones ?? ''}</td></tr>
          <tr><th>Solicitante del servicio</th>
            <td colSpan={2}>{v.autorizacion.solicitante_servicio.firma?.nombre ?? v.autorizacion.solicitante_servicio.solicitante ?? ''}</td>
            <td>{fechaHora(v.autorizacion.solicitante_servicio.firma?.firmado_en ?? null)}</td><td />
            <td colSpan={2}>{v.autorizacion.solicitante_servicio.firma ? 'Firmado con clave en SIGI' : 'Pendiente'}</td><td>{v.autorizacion.solicitante_servicio.firma?.observaciones ?? ''}</td></tr>
          <tr><th>Supervisor SST (prevención)</th>
            <td colSpan={2}>{v.autorizacion.prevencion?.nombre ?? ''}{v.autorizacion.prevencion?.modo === 'AUTOVERIFICADO' ? ' (autoverificado sin prevención en planta)' : ''}</td>
            <td>{fechaHora(v.autorizacion.prevencion?.firmado_en ?? null)}</td><td />
            <td colSpan={2}>{v.autorizacion.prevencion ? 'Firmado con clave en SIGI' : 'Pendiente'}</td>
            <td>{v.autorizacion.prevencion?.observaciones ?? ''}{v.autorizacion.prevencion?.revisado_por ? ` Revisado por ${v.autorizacion.prevencion.revisado_por}: ${v.autorizacion.prevencion.revision_resultado}` : ''}</td></tr>

          <tr><th colSpan={8} className="seccion">VI. CIERRE DEL VERIFICADOR DE AISLAMIENTO, BLOQUEO Y ETIQUETADO DE ENERGÍA</th></tr>
          <tr><th>N°</th><th colSpan={3}>Cierre</th><th>Sí</th><th>No</th><th>N/A</th><th>Información</th></tr>
          {v.cierre.preguntas.map((c) => (
            <tr key={c.n}><td>{c.n}</td><td colSpan={3}>{c.pregunta}</td><td className="centro">{marca(c.respuesta, 'SI')}</td><td className="centro">{marca(c.respuesta, 'NO')}</td>
              <td className="centro">{marca(c.respuesta, 'NA')}</td><td>{c.informacion ?? ''}</td></tr>
          ))}
          <tr><th>Responsable del cierre</th><td colSpan={3}>{v.cierre.responsable ?? ''}</td><th>Fecha y hora</th><td>{fechaHora(v.cierre.cerrado_en)}</td><th>Firma</th><td>{v.cierre.cerrado_en ? 'Firmado con clave en SIGI' : ''}</td></tr>
          {v.cierre.observaciones && <tr><th>Observación</th><td colSpan={7}>{v.cierre.observaciones}</td></tr>}
        </tbody>
      </table>

      {(dialogo === 'SUPERVISOR_TRABAJO' || dialogo === 'SOLICITANTE_SERVICIO') && <DialogoFirmaVerificador id={v.id} rol={dialogo} alListo={listo} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'cierre' && <DialogoCierreVerificador id={v.id} alListo={listo} alCerrar={() => setDialogo(null)} />}
      {dialogo === 'encabezado' && <DialogoEncabezado v={v} alListo={listo} alCerrar={() => setDialogo(null)} />}
    </div>
  );
}

function DialogoFirmaVerificador({ id, rol, alListo, alCerrar }: { id: string; rol: 'SUPERVISOR_TRABAJO' | 'SOLICITANTE_SERVICIO'; alListo: () => void; alCerrar: () => void }) {
  const [cred, setCred] = useState<Credencial>({}); const [obs, setObs] = useState('');
  const m = useMutation({ mutationFn: () => api.post(`/loto/${id}/firmas`, { rol, credencial: cred, observaciones: obs || null }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo={rol === 'SUPERVISOR_TRABAJO' ? 'Firmar como supervisor de trabajo' : 'Firmar como solicitante del servicio'} alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="fv-obs">Observación</label><textarea id="fv-obs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>Firmar</button>
      </form>
    </Modal>
  );
}

function DialogoCierreVerificador({ id, alListo, alCerrar }: { id: string; alListo: () => void; alCerrar: () => void }) {
  const [r, setR] = useState<Record<number, { respuesta: Respuesta | null; informacion: string }>>({ 2: { respuesta: null, informacion: '' }, 3: { respuesta: null, informacion: '' } });
  const [obs, setObs] = useState(''); const [cred, setCred] = useState<Credencial>({});
  const m = useMutation({ mutationFn: () => api.post(`/loto/${id}/cierre`, { credencial: cred, observaciones: obs || null,
    respuestas: [2, 3].map((n) => ({ n, respuesta: r[n]!.respuesta, informacion: r[n]!.informacion.trim() || null })) }), onSuccess: alListo });
  const e = erroresDeCampo(m.error);
  return (
    <Modal titulo="Cerrar verificador LOTO" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <p>1. {PREGUNTAS_CIERRE_LOTO[0]} <b>Sí</b> (SIGI lo verificó: todos los candados están retirados).</p>
        {[2, 3].map((n) => (
          <div key={n} className="campo">
            <div>{n}. {PREGUNTAS_CIERRE_LOTO[n - 1]}</div>
            <div className="acciones">
              {(['SI', 'NO', 'NA'] as const).map((v) => (
                <label key={v} className="casilla"><input type="radio" name={`cierre-${n}`} required checked={r[n]!.respuesta === v} onChange={() => setR({ ...r, [n]: { ...r[n]!, respuesta: v } })} /> {TEXTO[v]}</label>
              ))}
              <input aria-label={`Información pregunta ${n}`} placeholder={r[n]!.respuesta && r[n]!.respuesta !== 'SI' ? 'Información *' : 'Información'} value={r[n]!.informacion}
                required={!!r[n]!.respuesta && r[n]!.respuesta !== 'SI'} onChange={(x) => setR({ ...r, [n]: { ...r[n]!, informacion: x.target.value } })} style={{ flex: 1 }} />
            </div>
          </div>
        ))}
        {e.respuestas && <span className="error">{e.respuestas}</span>}
        <div className="campo"><label htmlFor="cv-obs">Observación</label><textarea id="cv-obs" value={obs} onChange={(x) => setObs(x.target.value)} /></div>
        <CampoCredencial valor={cred} alCambiar={setCred} error={e.credencial} />
        <button className="btn exito" type="submit" disabled={m.isPending}>Cerrar verificador</button>
      </form>
    </Modal>
  );
}

function DialogoEncabezado({ v, alListo, alCerrar }: { v: Verificador; alListo: () => void; alCerrar: () => void }) {
  const [area, setArea] = useState(v.encabezado.area_solicitante ?? ''); const [empresa, setEmpresa] = useState(v.encabezado.empresa ?? '');
  const m = useMutation({ mutationFn: () => api.put(`/loto/${v.id}/encabezado`, { area_solicitante: area || null, empresa: empresa || null }), onSuccess: alListo });
  return (
    <Modal titulo="Área solicitante y empresa" alCerrar={alCerrar}>
      <form onSubmit={(x) => { x.preventDefault(); m.mutate(); }}>
        <MensajeError error={m.error} />
        <div className="campo"><label htmlFor="ve-area">Área solicitante</label><input id="ve-area" value={area} onChange={(x) => setArea(x.target.value)} /></div>
        <div className="campo"><label htmlFor="ve-emp">Empresa</label>
          <select id="ve-emp" value={empresa} onChange={(x) => setEmpresa(x.target.value)}>
            <option value="">Automático (EE.CC. si es trabajo de contratista)</option><option value="PLANTA">Planta</option><option value="EECC">EE.CC. (contratista)</option>
          </select></div>
        <button className="btn" type="submit" disabled={m.isPending}>Guardar</button>
      </form>
    </Modal>
  );
}

/** Verificadores con el bloqueo retirado y el cierre pendiente (para la bandeja LOTO). */
export function VerificadoresPorCerrar() {
  const q = useQuery({ queryKey: ['verificadores-por-cerrar'], queryFn: () => api.get<{ id: string; codigo: string; maquina: string; retiro_declarado_en: string }[]>('/loto/verificadores/por-cerrar'),
    refetchInterval: 60_000 });
  if (!q.data?.length) return null;
  return (
    <div className="tarjeta">
      <h2>Verificadores LOTO por cerrar</h2>
      <p style={{ fontSize: '0.9rem', color: 'var(--gris-3)' }}>El bloqueo ya se retiró. Falta registrar el cierre (sección VI): personal informado y máquina energizada sin fallas.</p>
      <ul className="lista-limpia">{q.data.map((p) => (
        <li key={p.id}><Link className="mono" to={`/app/loto/${p.id}/verificador`}>{p.codigo}</Link> · {p.maquina} · retirado {fechaHora(p.retiro_declarado_en)}</li>
      ))}</ul>
    </div>
  );
}
