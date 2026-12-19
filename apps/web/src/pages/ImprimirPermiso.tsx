import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, fechaHora } from '../lib/api';
import { Cargando, MensajeError } from '../components/ui';
import type { DetallePermiso } from './PermisosTrabajo';

const sn = (v: string | null | undefined, x: string) => (v === x ? 'X' : '');

/** Permiso de trabajo con el mismo orden del formato en papel de prevención, listo para imprimir o guardar en PDF. */
export function ImprimirPermisoTrabajo() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['permiso-trabajo', id], queryFn: () => api.get<DetallePermiso>(`/permisos-trabajo/${id}`) });
  if (q.isLoading) return <Cargando />;
  if (q.error) return <MensajeError error={q.error} />;
  const p = q.data!;
  const firma = (rol: string) => p.firmas.find((f) => f.rol === rol);
  return (
    <div className="hoja-formato">
      <div className="acciones solo-pantalla" style={{ marginBottom: 12 }}>
        <Link className="btn secundario chico" to={`/app/permisos-trabajo/${p.id}`}>Volver al permiso</Link>
        <button className="btn chico" onClick={() => window.print()}>Imprimir</button>
      </div>
      <table className="formato">
        <tbody>
          <tr><th colSpan={4} className="titulo-formato">{(p.formato ?? `Permiso de trabajo · ${p.tipo}`).toUpperCase()}</th><th>N° {p.codigo}</th></tr>
          <tr><th>Fecha</th><td>{fechaHora(p.solicitado_en)}</td><th>Personal</th>
            <td colSpan={2}>Propio [{p.personal === 'PROPIO' ? 'X' : ' '}] · Contratista [{p.personal === 'CONTRATISTA' ? 'X' : ' '}] {p.empresa_contratista ?? ''}</td></tr>
          <tr><th>Hora inicio faena</th><td>{fechaHora(p.autorizado_en ?? p.inicio_previsto)}</td><th>Hora término faena</th><td colSpan={2}>{fechaHora(p.termino_faena ?? p.cerrado_en)}</td></tr>
          <tr><th>N° APTS / ATS</th><td>{p.n_apts ?? ''}</td><th>Departamento solicitante</th><td colSpan={2}>{p.departamento_solicitante ?? ''}</td></tr>
          {p.vigilancia_minutos && <tr><th>Inicio vigilancia</th><td>{fechaHora(p.vigilancia_inicio)}</td><th>Término vigilancia</th><td colSpan={2}>{fechaHora(p.vigilancia_termino)}</td></tr>}
          {p.nota && <tr><td colSpan={5} className="nota-formato">{p.nota}</td></tr>}

          <tr><th colSpan={5} className="seccion">DATOS FAENA ESPECÍFICOS</th></tr>
          <tr><th>Lugar / área</th><td colSpan={4}>{p.ubicacion ?? ''}</td></tr>
          <tr><th>Máquina / equipo</th><td colSpan={4}>{p.maquina ?? ''}</td></tr>
          <tr><th>Faena</th><td colSpan={4}>{p.descripcion}{p.orden_codigo ? ` · orden ${p.orden_codigo}` : ''}{p.solicitud_codigo ? ` · falla ${p.solicitud_codigo}` : ''}</td></tr>
          <tr><th>Supervisor a cargo / solicitante</th><td colSpan={4}>{p.solicitante}</td></tr>
          <tr><th colSpan={2}>Personas que realizarán el trabajo</th><th>Cargo</th><th>{p.examen_trabajador ?? 'Examen'}</th><th>Firma</th></tr>
          {p.trabajadores.length === 0 && <tr><td colSpan={5} className="vacio">Sin trabajadores internos registrados.</td></tr>}
          {p.trabajadores.map((t) => (
            <tr key={t.id}><td colSpan={2}>{t.nombre}</td><td>{t.cargo ?? ''}</td><td className="centro">{t.examen === null ? '' : t.examen ? 'Sí' : 'No'}</td>
              <td>{t.firmado_en ? `Firmado con clave en SIGI ${fechaHora(t.firmado_en)}` : ''}</td></tr>
          ))}
          {p.declaracion_trabajador && <tr><td colSpan={5} className="nota-formato">"{p.declaracion_trabajador}"</td></tr>}

          <tr><th colSpan={3} className="seccion">MEDIDAS DE CONTROL</th><th className="seccion">SÍ</th><th className="seccion">N/A</th></tr>
          {p.requisitos.map((r, i) => (
            <tr key={r.requisito}><td colSpan={3}>{i + 1}. {r.requisito}</td><td className="centro">{sn(r.cumple ? r.respuesta ?? 'SI' : null, 'SI')}</td><td className="centro">{sn(r.respuesta, 'NA')}</td></tr>
          ))}
          <tr><td colSpan={5}>Otra (especificar): {p.otra_medida ?? ''}</td></tr>

          {p.mediciones_atmosfera && <>
            <tr><th colSpan={5} className="seccion">MEDICIÓN DE ATMÓSFERA</th></tr>
            <tr><th>Hora</th><th>O2 (%)</th><th>%LIE</th><th>CO / H2S (ppm)</th><th>Otro · responsable</th></tr>
            {p.mediciones.map((m) => (
              <tr key={m.id}><td>{fechaHora(m.medido_en)}</td><td>{Number(m.o2)}</td><td>{Number(m.lie)}</td><td>{Number(m.co)} / {Number(m.h2s)}</td><td>{m.otro ? `${m.otro} · ` : ''}{m.registrado_por}{m.dentro_limites ? '' : ' (FUERA DE LÍMITES)'}</td></tr>
            ))}
            <tr><td colSpan={5} className="nota-formato">Límites: Oxígeno (O2) 18,5 a 23,5 %. Gases inflamables 0 % LIE. Monóxido de carbono (CO) 0 ppm. Sulfuro de hidrógeno (H2S) 0 ppm.</td></tr>
          </>}

          <tr><th colSpan={5} className="seccion">AUTORIZACIÓN INICIO FAENA</th></tr>
          {p.firmas_formato.map((f) => {
            const x = firma(f.rol);
            return <tr key={f.rol}><th colSpan={2}>{f.etiqueta}</th><td colSpan={2}>{x?.nombre ?? ''}</td><td>{x ? `Firmado con clave en SIGI ${fechaHora(x.firmado_en)}` : ''}</td></tr>;
          })}
          <tr><th colSpan={2}>Prevención de riesgos</th><td colSpan={2}>{p.autorizado_por_nombre ?? ''}</td><td>{p.autorizado_en ? `Firmado con clave en SIGI ${fechaHora(p.autorizado_en)} · vigente hasta ${fechaHora(p.autorizado_hasta)}` : ''}</td></tr>
          {p.observaciones_prevencion && <tr><td colSpan={5}>Observaciones de prevención: {p.observaciones_prevencion}</td></tr>}

          <tr><th colSpan={3} className="seccion">VERIFICACIÓN FINAL</th><th className="seccion">Respuesta</th><th className="seccion" /></tr>
          {p.cierre_preguntas.map((q) => {
            const r = p.cierre_respuestas.find((x) => x.pregunta === q)?.respuesta;
            return <tr key={q}><td colSpan={3}>{q}</td><td colSpan={2}>{r === 'SI' ? 'Sí' : r === 'NO' ? 'No' : r === 'NA' ? 'N/A' : ''}</td></tr>;
          })}
          <tr><td colSpan={5} className="nota-formato">(De haber ocurrido algún incidente se debe informar.)</td></tr>
          <tr><th colSpan={2}>Nombre y firma de quien cierra el permiso</th><td colSpan={2}>{p.estado === 'CERRADO' ? p.cerrado_por_nombre : ''}</td>
            <td>{p.estado === 'CERRADO' ? `Firmado con clave en SIGI ${fechaHora(p.cerrado_en)}` : ''}</td></tr>
          {p.observaciones_cierre && p.estado === 'CERRADO' && <tr><td colSpan={5}>Observaciones: {p.observaciones_cierre}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
