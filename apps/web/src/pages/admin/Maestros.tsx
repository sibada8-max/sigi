import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOMBRES_RESPONSABILIDAD, TIPOS_RESPONSABILIDAD } from '@sigi/shared';
import { TablaMaestra, type CampoDef } from '../../components/TablaMaestra';
import { api } from '../../lib/api';
import type { Catalogo } from '../../lib/tipos';
import { useSesion } from '../../lib/sesion';
import { MensajeError, Modal } from '../../components/ui';

type ConNombre = { id: string; nombre: string };
const nombre = (lista: ConNombre[], id: unknown) => lista.find((x) => x.id === id)?.nombre ?? '—';
const opc = (lista: ConNombre[]) => lista.map((x) => ({ valor: x.id, texto: x.nombre }));
const t = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));

const campoPlanta: CampoDef = { nombre: 'planta_id', etiqueta: 'Planta', tipo: 'select', obligatorio: true, opciones: (c) => opc(c.plantas) };

function Pestanas({ items }: { items: { id: string; texto: string; contenido: JSX.Element }[] }) {
  const [activa, setActiva] = useState(items[0]!.id);
  return (
    <>
      <div className="pestanas" role="tablist">
        {items.map((i) => (
          <button key={i.id} role="tab" aria-selected={activa === i.id} className={activa === i.id ? 'activa' : ''} onClick={() => setActiva(i.id)}>{i.texto}</button>
        ))}
      </div>
      {items.find((i) => i.id === activa)!.contenido}
    </>
  );
}

export function Estructura() {
  const { puede } = useSesion();
  const edita = puede('admin.estructura.gestionar');
  return (
    <Pestanas items={[
      { id: 'plantas', texto: 'Plantas', contenido: (
        <TablaMaestra titulo="Plantas" singular="Planta" femenino endpoint="/admin/plantas" puedeEditar={edita}
          columnas={[{ titulo: 'Código', valor: (f) => t(f.codigo) }, { titulo: 'Nombre', valor: (f) => t(f.nombre) },
            { titulo: 'Zona horaria', valor: (f) => t(f.zona_horaria) }, { titulo: 'Dirección', valor: (f) => t(f.direccion) },
            { titulo: 'Centro SAP', valor: (f) => t(f.sap_centro) }]}
          campos={[{ nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true },
            { nombre: 'zona_horaria', etiqueta: 'Zona horaria', obligatorio: true, porDefecto: 'America/Santiago', ayuda: 'Ej.: America/Santiago. Define el turno vigente.' },
            { nombre: 'direccion', etiqueta: 'Dirección' },
            { nombre: 'sap_centro', etiqueta: 'Centro SAP', ayuda: 'Para exportar a SAP PM (ej.: CH01). Opcional.' },
            { nombre: 'sap_grupo_planificacion', etiqueta: 'Grupo de planificación SAP', ayuda: 'Hasta 3 caracteres. Opcional.' },
            { nombre: 'sap_clase_aviso_falla', etiqueta: 'Clase de aviso SAP para fallas', porDefecto: 'M1' },
            { nombre: 'sap_clase_orden_correctiva', etiqueta: 'Clase de orden SAP correctiva', porDefecto: 'PM01' },
            { nombre: 'sap_clase_orden_preventiva', etiqueta: 'Clase de orden SAP preventiva', porDefecto: 'PM02' },
            { nombre: 'sap_clase_orden_programada', etiqueta: 'Clase de orden SAP programada o de contratista', porDefecto: 'PM03' }]} />) },
      { id: 'naves', texto: 'Naves', contenido: (
        <TablaMaestra titulo="Naves" singular="Nave" femenino endpoint="/admin/naves" puedeEditar={edita}
          columnas={[{ titulo: 'Planta', valor: (f, c) => nombre(c.plantas, f.planta_id) }, { titulo: 'Código', valor: (f) => t(f.codigo) },
            { titulo: 'Nombre', valor: (f) => t(f.nombre) }]}
          campos={[campoPlanta, { nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true }]} />) },
      { id: 'areas', texto: 'Áreas', contenido: (
        <TablaMaestra titulo="Áreas" singular="Área" femenino endpoint="/admin/areas" puedeEditar={edita}
          columnas={[{ titulo: 'Nave', valor: (f, c) => nombre(c.naves, f.nave_id) }, { titulo: 'Código', valor: (f) => t(f.codigo) },
            { titulo: 'Nombre', valor: (f) => t(f.nombre) }]}
          campos={[{ nombre: 'nave_id', etiqueta: 'Nave', tipo: 'select', obligatorio: true,
            opciones: (c) => c.naves.map((n) => ({ valor: n.id, texto: `${nombre(c.plantas, n.planta_id)} · ${n.nombre}` })) },
          { nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true }]} />) },
    ]} />
  );
}

export function Organizacion() {
  const { puede } = useSesion();
  const edita = puede('admin.estructura.gestionar');
  return (
    <Pestanas items={[
      { id: 'dep', texto: 'Departamentos', contenido: (
        <TablaMaestra titulo="Departamentos" singular="Departamento" endpoint="/admin/departamentos" puedeEditar={edita}
          columnas={[{ titulo: 'Planta', valor: (f, c) => nombre(c.plantas, f.planta_id) }, { titulo: 'Nombre', valor: (f) => t(f.nombre) }]}
          campos={[campoPlanta, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true }]} />) },
      { id: 'puestos', texto: 'Puestos de trabajo', contenido: (
        <TablaMaestra titulo="Puestos de trabajo" singular="Puesto" endpoint="/admin/puestos" puedeEditar={edita}
          columnas={[{ titulo: 'Departamento', valor: (f, c) => nombre(c.departamentos, f.departamento_id) }, { titulo: 'Nombre', valor: (f) => t(f.nombre) },
            { titulo: 'Descripción', valor: (f) => t(f.descripcion) }]}
          campos={[{ nombre: 'departamento_id', etiqueta: 'Departamento', tipo: 'select', obligatorio: true, opciones: (c) => opc(c.departamentos) },
            { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true }, { nombre: 'descripcion', etiqueta: 'Descripción', tipo: 'textarea' }]} />) },
      { id: 'esp', texto: 'Especialidades', contenido: (
        <TablaMaestra titulo="Especialidades" singular="Especialidad" femenino endpoint="/admin/especialidades" puedeEditar={edita}
          columnas={[{ titulo: 'Código', valor: (f) => t(f.codigo) }, { titulo: 'Nombre', valor: (f) => t(f.nombre) },
            { titulo: 'Puesto de trabajo SAP', valor: (f) => t(f.sap_puesto_trabajo) }]}
          campos={[{ nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true },
            { nombre: 'sap_puesto_trabajo', etiqueta: 'Puesto de trabajo SAP', ayuda: 'Puesto de trabajo responsable en SAP PM (ej.: ELEC01). Opcional.' }]} />) },
    ]} />
  );
}

export function Turnos() {
  const { puede } = useSesion();
  return (
    <TablaMaestra titulo="Turnos" singular="Turno" endpoint="/admin/turnos" puedeEditar={puede('admin.turnos.gestionar')}
      descripcion={<>Los turnos rotativos (A, B, C y D) siguen el calendario de planta: su horario cambia según el día y se ve en <Link to="/app/turnos">Calendario de turnos</Link>. Un turno de horario fijo cuya hora de término es menor o igual a la de inicio cruza la medianoche.</>}
      columnas={[{ titulo: 'Planta', valor: (f, c) => nombre(c.plantas, f.planta_id) }, { titulo: 'Código', valor: (f) => t(f.codigo) },
        { titulo: 'Nombre', valor: (f) => t(f.nombre) },
        { titulo: 'Horario', valor: (f) => (f.rotativo ? 'Rotativo según calendario'
          : `${String(f.hora_inicio).slice(0, 5)} a ${String(f.hora_fin).slice(0, 5)}${f.cruza_medianoche ? ' (cruza medianoche)' : ''}`) }]}
      campos={[campoPlanta, { nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true },
        { nombre: 'rotativo', etiqueta: 'Tipo de turno', tipo: 'select', obligatorio: true, porDefecto: 'true',
          opciones: () => [{ valor: 'true', texto: 'Rotativo (según calendario de planta)' }, { valor: 'false', texto: 'Horario fijo' }] },
        { nombre: 'hora_inicio', etiqueta: 'Hora de inicio (solo horario fijo)', tipo: 'hora' }, { nombre: 'hora_fin', etiqueta: 'Hora de término (solo horario fijo)', tipo: 'hora' }]} />
  );
}

function rutaArea(c: Catalogo, areaId: unknown) {
  const a = c.areas.find((x) => x.id === areaId);
  if (!a) return '—';
  const n = c.naves.find((x) => x.id === a.nave_id);
  return `${n ? `${nombre(c.plantas, n.planta_id)} · ${n.nombre} · ` : ''}${a.nombre}`;
}

export function MaquinasAdmin() {
  const { puede } = useSesion();
  return (
    <>
    {puede('admin.maquinas.gestionar') && <MoverMaquinas />}
    <TablaMaestra titulo="Máquinas" singular="Máquina" femenino endpoint="/admin/maquinas" puedeEditar={puede('admin.maquinas.gestionar')}
      descripcion="El código identifica a la máquina de forma única dentro de la planta. Las máquinas no se eliminan: se desactivan y conservan su historial."
      columnas={[{ titulo: 'Código', valor: (f) => <span className="mono">{t(f.codigo)}</span> }, { titulo: 'Nombre', valor: (f) => t(f.nombre) },
        { titulo: 'Ubicación', valor: (f, c) => rutaArea(c, f.area_id) }, { titulo: 'Fabricante / modelo', valor: (f) => [f.fabricante, f.modelo].filter(Boolean).join(' · ') || '—' },
        { titulo: 'N.º serie', valor: (f) => t(f.numero_serie) },
        { titulo: 'SAP', valor: (f) => [f.sap_equipo, f.sap_ubicacion_tecnica].filter(Boolean).join(' · ') || '—' },
        { titulo: 'Producción', valor: (f) => (f.produccion_por_gpm ? `Golpes por minuto · ${Number(f.piezas_por_golpe)} moldes` : 'Volumen / contador') }]}
      campos={[
        { nombre: 'area_id', etiqueta: 'Área', tipo: 'select', obligatorio: true, opciones: (c) => c.areas.map((a) => ({ valor: a.id, texto: rutaArea(c, a.id) })) },
        { nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true },
        { nombre: 'ubicacion', etiqueta: 'Ubicación física' }, { nombre: 'fabricante', etiqueta: 'Fabricante' }, { nombre: 'modelo', etiqueta: 'Modelo' },
        { nombre: 'numero_serie', etiqueta: 'Número de serie' }, { nombre: 'fecha_instalacion', etiqueta: 'Fecha de instalación', tipo: 'fecha' },
        { nombre: 'produccion_por_gpm', etiqueta: 'Registro de producción', tipo: 'select', obligatorio: true, porDefecto: 'false',
          opciones: () => [{ valor: 'false', texto: 'Volumen o contador' }, { valor: 'true', texto: 'Golpes por minuto (producción bruta)' }],
          ayuda: 'Con golpes por minuto, el operador informa los GPM y sus cambios, y SIGI calcula golpes y bandejas.' },
        { nombre: 'piezas_por_golpe', etiqueta: 'Moldes (bandejas por golpe)', porDefecto: '1',
          ayuda: 'Rige cuando el formato asignado no define sus propias bandejas por golpe.' },
        { nombre: 'sap_equipo', etiqueta: 'Equipo SAP', ayuda: 'Número de equipo en SAP PM. Para exportar avisos y órdenes a SAP.' },
        { nombre: 'sap_ubicacion_tecnica', etiqueta: 'Ubicación técnica SAP', ayuda: 'Ej.: CH01-N1-HART1. Basta con el equipo o la ubicación técnica.' },
        { nombre: 'descripcion', etiqueta: 'Descripción', tipo: 'textarea' },
      ]} />
    </>
  );
}

interface MaquinaAdmin { id: string; codigo: string; nombre: string; area_id: string; activo: boolean }

/** Asignación por grupo: selecciona varias máquinas y las mueve a un área (y con ella a su nave) en una sola operación registrada. */
function MoverMaquinas() {
  const qc = useQueryClient();
  const [abierto, setAbierto] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [destino, setDestino] = useState('');
  const [aviso, setAviso] = useState<string | null>(null);
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const maq = useQuery({ queryKey: ['/admin/maquinas', 'mover'], queryFn: () => api.get<MaquinaAdmin[]>('/admin/maquinas'), enabled: abierto });
  const mover = useMutation({
    mutationFn: () => api.post<{ movidas: number; destino: string }>('/admin/maquinas/mover', { maquina_ids: sel, area_id: destino }),
    onSuccess: (r) => {
      setAviso(`${r.movidas} máquina(s) asignadas a ${r.destino}.`); setSel([]); setAbierto(false);
      void qc.invalidateQueries({ queryKey: ['/admin/maquinas'] }); void qc.invalidateQueries({ queryKey: ['maquinas'] });
    },
  });
  const c = cat.data;
  return (
    <div style={{ marginBottom: 12 }}>
      {aviso && <div className="alerta ok">{aviso}</div>}
      <button className="btn secundario" onClick={() => { setAviso(null); setAbierto(true); }}>Asignar máquinas a nave o área por grupo</button>
      {abierto && c && (
        <Modal titulo="Asignar máquinas por grupo" alCerrar={() => setAbierto(false)}>
          <form onSubmit={(e) => { e.preventDefault(); mover.mutate(); }}>
            <MensajeError error={mover.error} />
            <div className="campo"><label htmlFor="mv-dest">Destino (nave · área) *</label>
              <select id="mv-dest" required value={destino} onChange={(e) => setDestino(e.target.value)}>
                <option value="">Seleccione…</option>
                {c.areas.map((a) => <option key={a.id} value={a.id}>{rutaArea(c, a.id)}</option>)}
              </select></div>
            <div className="campo"><label>Máquinas ({sel.length} seleccionadas)</label>
              {c.naves.map((n) => {
                const deNave = (maq.data ?? []).filter((m) => c.areas.find((a) => a.id === m.area_id)?.nave_id === n.id);
                if (!deNave.length) return null;
                return (
                  <fieldset key={n.id} style={{ marginBottom: 8 }}><legend>{nombre(c.plantas, n.planta_id)} · {n.nombre}</legend>
                    {deNave.map((m) => (
                      <label key={m.id} className="casilla"><input type="checkbox" checked={sel.includes(m.id)}
                        onChange={(e) => setSel(e.target.checked ? [...sel, m.id] : sel.filter((x) => x !== m.id))} />
                        {m.nombre} <span className="mono" style={{ color: 'var(--gris-3)' }}>{m.codigo}</span>{!m.activo && ' (inactiva)'}</label>
                    ))}
                  </fieldset>
                );
              })}
            </div>
            <button className="btn" type="submit" disabled={mover.isPending || !sel.length || !destino}>Asignar {sel.length} máquina(s)</button>
          </form>
        </Modal>
      )}
    </div>
  );
}

interface UsuarioLista { id: string; nombres: string; apellidos: string; username: string }
interface MaquinaLista { id: string; nombre: string; area_id: string }

export function Responsabilidades() {
  const { puede } = useSesion();
  const usuarios = useQuery({ queryKey: ['/admin/usuarios', false], queryFn: () => api.get<UsuarioLista[]>('/admin/usuarios') });
  const maquinas = useQuery({ queryKey: ['/admin/maquinas', false], queryFn: () => api.get<MaquinaLista[]>('/admin/maquinas') });
  const u = usuarios.data ?? [];
  const m = maquinas.data ?? [];
  const nomUsuario = (id: unknown) => { const x = u.find((y) => y.id === id); return x ? `${x.nombres} ${x.apellidos}` : '—'; };
  return (
    <TablaMaestra titulo="Responsabilidades" singular="Responsabilidad" femenino endpoint="/admin/responsabilidades" puedeEditar={puede('admin.responsabilidades.gestionar')}
      descripcion="Define quién supervisa o atiende cada planta, nave, área o máquina. Desde la etapa 3 estas asignaciones dirigirán las notificaciones de fallas."
      columnas={[
        { titulo: 'Persona', valor: (f) => nomUsuario(f.usuario_id) },
        { titulo: 'Responsabilidad', valor: (f) => NOMBRES_RESPONSABILIDAD[f.tipo as keyof typeof NOMBRES_RESPONSABILIDAD] ?? t(f.tipo) },
        { titulo: 'Ámbito', valor: (f, c) => [nombre(c.plantas, f.planta_id), f.nave_id && nombre(c.naves, f.nave_id), f.area_id && nombre(c.areas, f.area_id),
          f.maquina_id && (m.find((x) => x.id === f.maquina_id)?.nombre ?? '')].filter(Boolean).join(' · ') },
        { titulo: 'Turno', valor: (f, c) => (f.turno_id ? nombre(c.turnos, f.turno_id) : 'Todos') },
        { titulo: 'Especialidad', valor: (f, c) => (f.especialidad_id ? nombre(c.especialidades, f.especialidad_id) : '—') },
      ]}
      campos={[
        { nombre: 'usuario_id', etiqueta: 'Persona', tipo: 'select', obligatorio: true, opciones: () => u.map((x) => ({ valor: x.id, texto: `${x.apellidos}, ${x.nombres} (${x.username})` })) },
        { nombre: 'tipo', etiqueta: 'Responsabilidad', tipo: 'select', obligatorio: true, opciones: () => TIPOS_RESPONSABILIDAD.map((x) => ({ valor: x, texto: NOMBRES_RESPONSABILIDAD[x] })) },
        { ...campoPlanta, limpia: ['nave_id', 'area_id', 'maquina_id', 'turno_id'] },
        { nombre: 'nave_id', etiqueta: 'Nave', tipo: 'select', limpia: ['area_id', 'maquina_id'], opciones: (c, v) => opc(c.naves.filter((n) => n.planta_id === v.planta_id)) },
        { nombre: 'area_id', etiqueta: 'Área', tipo: 'select', limpia: ['maquina_id'], opciones: (c, v) => opc(c.areas.filter((a) => a.nave_id === v.nave_id)) },
        { nombre: 'maquina_id', etiqueta: 'Máquina', tipo: 'select', opciones: (_c, v) => opc(m.filter((x) => x.area_id === v.area_id)) },
        { nombre: 'turno_id', etiqueta: 'Turno', tipo: 'select', opciones: (c, v) => opc(c.turnos.filter((x) => x.planta_id === v.planta_id)) },
        { nombre: 'especialidad_id', etiqueta: 'Especialidad', tipo: 'select', opciones: (c) => opc(c.especialidades) },
        { nombre: 'descripcion', etiqueta: 'Descripción de la responsabilidad', tipo: 'textarea' },
      ]} />
  );
}

const NOMBRE_MODO: Record<string, string> = { SIEMPRE: 'Siempre genera solicitud', NUNCA: 'Nunca genera solicitud', OPCIONAL: 'El operador decide' };

/** Tipos de detención (sección 5.2): botones que ve el operador al notificar una falla. */
export function TiposDetencion() {
  const { puede } = useSesion();
  return (
    <TablaMaestra titulo="Tipos de detención" singular="Tipo de detención" endpoint="/admin/tipos-detencion" puedeEditar={puede('admin.tipos_detencion.gestionar')}
      descripcion="Las fallas técnicas detienen la máquina hasta su reparación y siempre pueden generar solicitud. Las operacionales (limpieza, falta de personal, ajustes) las reanuda el operador."
      columnas={[{ titulo: 'Orden', valor: (f) => t(f.orden) }, { titulo: 'Código', valor: (f) => <span className="mono">{t(f.codigo)}</span> }, { titulo: 'Nombre', valor: (f) => t(f.nombre) },
        { titulo: 'Categoría', valor: (f) => (f.categoria === 'TECNICA' ? 'Técnica' : 'Operacional') },
        { titulo: 'Especialidad', valor: (f, c) => (f.especialidad_id ? nombre(c.especialidades, f.especialidad_id) : '—') },
        { titulo: 'Solicitud', valor: (f) => NOMBRE_MODO[String(f.solicitud_modo)] ?? '—' }]}
      campos={[
        { nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre (texto del botón)', obligatorio: true },
        { nombre: 'categoria', etiqueta: 'Categoría', tipo: 'select', obligatorio: true, opciones: () => [{ valor: 'TECNICA', texto: 'Técnica' }, { valor: 'OPERACIONAL', texto: 'Operacional' }] },
        { nombre: 'especialidad_id', etiqueta: 'Especialidad requerida', tipo: 'select', opciones: (c) => opc(c.especialidades), ayuda: 'Se asigna a la solicitud generada.' },
        { nombre: 'solicitud_modo', etiqueta: 'Solicitud de mantenimiento', tipo: 'select', obligatorio: true, opciones: () => Object.entries(NOMBRE_MODO).map(([valor, texto]) => ({ valor, texto })) },
        { nombre: 'orden', etiqueta: 'Orden en pantalla', porDefecto: '100' },
      ]} />
  );
}

/** Catálogo de repuestos para registrar consumos en las intervenciones (el control de stock llega en una etapa posterior). */
export function Repuestos() {
  const { puede } = useSesion();
  return (
    <TablaMaestra titulo="Repuestos" singular="Repuesto" endpoint="/admin/repuestos" puedeEditar={puede('repuestos.gestionar')}
      descripcion="Los técnicos eligen estos repuestos al finalizar una reparación; también pueden describir uno que no esté en la lista. El inventario y stock se habilitan en una etapa posterior."
      columnas={[{ titulo: 'Código', valor: (f) => <span className="mono">{t(f.codigo)}</span> }, { titulo: 'Nombre', valor: (f) => t(f.nombre) }, { titulo: 'Unidad', valor: (f) => t(f.unidad) },
        { titulo: 'Material SAP', valor: (f) => <span className="mono">{t(f.sap_material)}</span> }]}
      campos={[{ nombre: 'codigo', etiqueta: 'Código', obligatorio: true }, { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true },
        { nombre: 'unidad', etiqueta: 'Unidad', obligatorio: true, porDefecto: 'unidad', ayuda: 'Para SAP use la unidad de medida del material (ej.: UN, M, KG).' },
        { nombre: 'sap_material', etiqueta: 'Material SAP', ayuda: 'Número de material en SAP. Para exportar el consumo contra la orden.' }]} />
  );
}
