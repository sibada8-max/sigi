import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { Catalogo } from '../lib/tipos';
import { useSesion } from '../lib/sesion';
import { Cargando, MensajeError } from '../components/ui';

interface Columna { clave: string; titulo: string; numero?: boolean }
interface HojaVista { clave: string; nombre: string; descripcion: string; total: number; columnas: Columna[]; filas: Record<string, string | number | null>[] }
interface Vista { hojas: HojaVista[]; faltantes: { dato: string; filas: number }[] }

const hoyLocal = () => new Date().toLocaleDateString('sv-SE');
const primeroDelMes = () => `${hoyLocal().slice(0, 8)}01`;

/**
 * Exportación a SAP PM (v0.10.0): avisos, órdenes, horas por persona, repuestos y detenciones del periodo,
 * en Excel (todas las hojas) o CSV (una hoja), con los códigos SAP guardados en SIGI.
 */
export function ExportarSap() {
  const { puede } = useSesion();
  const [desde, setDesde] = useState(primeroDelMes);
  const [hasta, setHasta] = useState(hoyLocal);
  const [alcance, setAlcance] = useState<'terminados' | 'todos'>('terminados');
  const [plantaId, setPlantaId] = useState('');
  const [hojaVista, setHojaVista] = useState('avisos');
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const plantas = cat.data?.plantas ?? [];
  const params = new URLSearchParams({ desde, hasta, alcance, ...(plantaId ? { planta_id: plantaId } : {}) }).toString();
  const vista = useQuery({ queryKey: ['sap', params], queryFn: () => api.get<Vista>(`/sap/exportacion?${params}`), enabled: !!desde && !!hasta });
  const hoja = vista.data?.hojas.find((h) => h.clave === hojaVista);

  return (
    <div>
      <h1>Exportar a SAP</h1>
      <div className="alerta info">
        SIGI genera los archivos para cargar en SAP PM: avisos de avería, órdenes, horas por técnico, repuestos consumidos y detenciones.
        SIGI no se conecta a SAP; el archivo se revisa y se carga en SAP según el procedimiento de la planta. Cada descarga queda en la auditoría.
      </div>

      <div className="tarjeta">
        <div className="barra-filtros">
          <div className="campo"><label htmlFor="sap-desde">Desde</label>
            <input id="sap-desde" type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></div>
          <div className="campo"><label htmlFor="sap-hasta">Hasta</label>
            <input id="sap-hasta" type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></div>
          {plantas.length > 1 && (
            <div className="campo"><label htmlFor="sap-planta">Planta</label>
              <select id="sap-planta" value={plantaId} onChange={(e) => setPlantaId(e.target.value)}>
                <option value="">Todas</option>{plantas.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
              </select></div>
          )}
          <div className="campo"><label htmlFor="sap-alcance">Incluir</label>
            <select id="sap-alcance" value={alcance} onChange={(e) => setAlcance(e.target.value as typeof alcance)}>
              <option value="terminados">Solo trabajos terminados</option>
              <option value="todos">Todo el periodo (también lo abierto)</option>
            </select></div>
        </div>
        <small style={{ color: 'var(--gris-3)' }}>
          Avisos y correctivas por fecha de la falla; órdenes por fecha de ejecución (o programada); detenciones por fecha de inicio. Horas y repuestos van con su aviso u orden.
        </small>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
          <a className="btn" href={`/api/sap/exportacion.xlsx?${params}`} download>Descargar Excel (todas las hojas)</a>
          {vista.data?.hojas.map((h) => (
            <a key={h.clave} className="btn secundario" href={`/api/sap/exportacion.csv?hoja=${h.clave}&${params}`} download>CSV {h.nombre.toLowerCase()} ({h.total})</a>
          ))}
        </div>
      </div>

      <MensajeError error={vista.error} />
      {vista.isLoading ? <Cargando /> : vista.data && (
        <>
          {vista.data.faltantes.length > 0 && (
            <div className="alerta aviso">
              <strong>Faltan códigos SAP en SIGI.</strong> El archivo se puede descargar igual, pero SAP rechazará esas filas hasta completarlos:
              <ul style={{ margin: '0.4rem 0 0' }}>
                {vista.data.faltantes.slice(0, 12).map((f) => <li key={f.dato}>{f.dato} ({f.filas} fila{f.filas === 1 ? '' : 's'})</li>)}
                {vista.data.faltantes.length > 12 && <li>… y {vista.data.faltantes.length - 12} más (ver columna “Falta para cargar en SAP”).</li>}
              </ul>
              <div style={{ marginTop: '0.4rem' }}>
                Se completan en {puede('admin.maquinas.gestionar') ? <Link to="/app/admin/maquinas">Máquinas (ficha)</Link> : 'Máquinas (ficha)'},{' '}
                {puede('admin.estructura.gestionar') ? <Link to="/app/admin/estructura">Plantas</Link> : 'Plantas'} y{' '}
                {puede('admin.estructura.gestionar') ? <Link to="/app/admin/organizacion">Especialidades</Link> : 'Especialidades'},{' '}
                {puede('admin.usuarios.gestionar') ? <Link to="/app/admin/usuarios">Usuarios</Link> : 'Usuarios'} y{' '}
                {puede('repuestos.gestionar') ? <Link to="/app/admin/repuestos">Repuestos</Link> : 'Repuestos'}.
              </div>
            </div>
          )}

          <div className="pestanas" role="tablist">
            {vista.data.hojas.map((h) => (
              <button key={h.clave} role="tab" aria-selected={hojaVista === h.clave} className={hojaVista === h.clave ? 'activa' : ''}
                onClick={() => setHojaVista(h.clave)}>{h.nombre} ({h.total})</button>
            ))}
          </div>
          {hoja && (
            <>
              <p style={{ color: 'var(--gris-3)' }}>{hoja.descripcion}{hoja.total > hoja.filas.length && ` Vista previa: primeras ${hoja.filas.length} de ${hoja.total} filas.`}</p>
              {hoja.total === 0 ? <div className="alerta info">Sin registros en el periodo.</div> : (
                <div className="tarjeta tabla-caja" style={{ padding: 0 }}><table>
                  <thead><tr>{hoja.columnas.filter((c) => c.clave !== 'texto_largo').map((c) => <th key={c.clave}>{c.titulo}</th>)}</tr></thead>
                  <tbody>{hoja.filas.map((f, i) => (
                    <tr key={i}>{hoja.columnas.filter((c) => c.clave !== 'texto_largo').map((c) => (
                      <td key={c.clave} style={{ whiteSpace: c.clave === 'falta' ? 'normal' : 'nowrap', ...(c.numero ? { textAlign: 'right' as const } : {}), ...(c.clave === 'falta' && f.falta ? { color: 'var(--amarillo-texto)', minWidth: '16rem' } : {}) }}>
                        {f[c.clave] === null || f[c.clave] === '' ? '—' : c.numero ? Number(f[c.clave]).toLocaleString('es-CL') : String(f[c.clave])}
                      </td>
                    ))}</tr>
                  ))}</tbody>
                </table></div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
