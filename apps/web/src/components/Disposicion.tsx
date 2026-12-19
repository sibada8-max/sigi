import { useEffect, useState } from 'react';
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useSesion } from '../lib/sesion';
import { Cargando } from './ui';
import { CentroAlertas, Campana } from './Alertas';
import { FormularioCambioPassword } from '../pages/MiCuenta';
import { EMPRESA } from './Marca';

interface Item { a: string; texto: string; permisos?: string[]; soloSap?: boolean }
const MENU: { grupo: string; items: Item[] }[] = [
  { grupo: 'Operación', items: [
    { a: '/app', texto: 'Inicio' },
    { a: '/app/produccion', texto: 'Producción y fallas', permisos: ['produccion.registrar', 'falla.registrar', 'produccion.ver'] },
    { a: '/app/supervision', texto: 'Supervisión', permisos: ['supervision.panel'] },
    { a: '/app/fallas-recurrentes', texto: 'Fallas recurrentes', permisos: ['preventivo.gestionar', 'supervision.panel'] },
    { a: '/app/mantenimiento', texto: 'Mantenimiento (técnico)', permisos: ['solicitud.atender'] },
    { a: '/app/prevencion', texto: 'Prevención de riesgos', permisos: ['maquinas.ver', 'maquinas.ver_todas'] },
    { a: '/app/permisos-trabajo', texto: 'Permisos de trabajo', permisos: ['permiso_trabajo.solicitar', 'permiso_trabajo.aprobar', 'supervision.panel'] },
    { a: '/app/contratistas', texto: 'Contratistas', permisos: ['admin.contratistas.gestionar', 'contratistas.revisar', 'supervision.panel', 'contratistas.trabajos.programar'] },
    { a: '/app/preventivo', texto: 'Preventivo y órdenes', permisos: ['preventivo.gestionar', 'orden.ejecutar', 'supervision.panel'] },
    { a: '/app/solicitudes', texto: 'Solicitudes', permisos: ['solicitud.ver'] },
    { a: '/app/loto', texto: 'Permisos LOTO', permisos: ['loto.autorizar', 'loto.ver'] },
    { a: '/app/turnos', texto: 'Calendario de turnos' },
    { a: '/app/notificaciones', texto: 'Notificaciones' },
    { a: '/app/maquinas', texto: 'Máquinas', permisos: ['maquinas.ver', 'maquinas.ver_todas'] },
    { a: '/app/sap', texto: 'Exportar a SAP', permisos: ['reportes.exportar'], soloSap: true },
  ] },
  { grupo: 'Administración', items: [
    { a: '/app/admin/usuarios', texto: 'Usuarios', permisos: ['admin.usuarios.ver', 'admin.usuarios.gestionar'] },
    { a: '/app/admin/perfiles', texto: 'Perfiles y permisos', permisos: ['admin.roles.gestionar'] },
    { a: '/app/admin/estructura', texto: 'Plantas, naves y áreas', permisos: ['admin.estructura.gestionar'] },
    { a: '/app/admin/organizacion', texto: 'Departamentos y puestos', permisos: ['admin.estructura.gestionar'] },
    { a: '/app/admin/turnos', texto: 'Turnos', permisos: ['admin.turnos.gestionar'] },
    { a: '/app/admin/maquinas', texto: 'Máquinas (ficha)', permisos: ['admin.maquinas.gestionar'] },
    { a: '/app/admin/repuestos', texto: 'Repuestos', permisos: ['repuestos.gestionar'] },
    { a: '/app/admin/alertas', texto: 'Política de alertas', permisos: ['admin.notificaciones.configurar'] },
    { a: '/app/admin/tipos-detencion', texto: 'Tipos de detención', permisos: ['admin.tipos_detencion.gestionar'] },
    { a: '/app/admin/responsabilidades', texto: 'Responsabilidades', permisos: ['admin.responsabilidades.gestionar'] },
    { a: '/app/auditoria', texto: 'Auditoría', permisos: ['auditoria.ver'] },
  ] },
  { grupo: 'Cuenta', items: [{ a: '/app/cuenta', texto: 'Mi cuenta' }] },
];

/** true en pantallas de celular (mismo corte que estilos.css). Se usa para mostrar el usuario y "Cerrar sesión" en un solo lugar. */
function useEsMovil() {
  const consulta = '(max-width: 820px)';
  const [movil, setMovil] = useState(() => window.matchMedia(consulta).matches);
  useEffect(() => {
    const m = window.matchMedia(consulta);
    const cambio = () => setMovil(m.matches);
    m.addEventListener('change', cambio);
    return () => m.removeEventListener('change', cambio);
  }, []);
  return movil;
}

/** Estructura de la aplicación interna: menú según los permisos del usuario. */
export function Disposicion() {
  const { yo, cargando, puede, salir, sap } = useSesion();
  const [abierto, setAbierto] = useState(false);
  const movil = useEsMovil();
  const ubic = useLocation();
  if (cargando) return <Cargando />;
  if (!yo) return <Navigate to="/login" replace state={{ desde: ubic.pathname }} />;

  if (yo.debe_cambiar_password) {
    return (
      <div className="portal">
        <div className="tarjeta login">
          <h2>Cambie su contraseña</h2>
          <p>Por seguridad, debe reemplazar su contraseña temporal antes de continuar.</p>
          <FormularioCambioPassword />
          <button className="btn secundario bloque" style={{ marginTop: 12 }} onClick={() => void salir()}>Cerrar sesión</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className={`lateral ${abierto ? 'abierto' : ''}`} onClick={() => setAbierto(false)}>
        <div className="marca">
          <img src={EMPRESA.logo} alt={EMPRESA.grupo} width={120} height={50} />
          <div className="nombre-sistema">SIG<span>I</span></div>
          <small>{EMPRESA.nombre} · {EMPRESA.sigla}</small>
        </div>
        <nav>
          {MENU.map((g) => {
            const visibles = g.items.filter((i) => (!i.soloSap || sap) && (!i.permisos || puede(...i.permisos)));
            if (!visibles.length) return null;
            return (
              <div key={g.grupo}>
                <div className="menu-grupo">{g.grupo}</div>
                {visibles.map((i) => <NavLink key={i.a} to={i.a} end={i.a === '/app'}>{i.texto}</NavLink>)}
              </div>
            );
          })}
        </nav>
        {/* En el celular, el usuario y el cierre de sesión van en el menú para dejar la cabecera despejada. */}
        {movil && <div className="lateral-usuario">
          <div><b>{yo.nombres} {yo.apellidos}</b></div>
          <div style={{ opacity: 0.8, fontSize: '0.85rem' }}>{yo.roles.map((r) => r.nombre).join(', ')}</div>
          <button className="btn secundario chico" style={{ marginTop: 8 }} onClick={() => void salir()}>Cerrar sesión</button>
        </div>}
      </aside>
      {abierto && <div className="fondo-menu" onClick={() => setAbierto(false)} aria-hidden />}
      <main className="contenido">
        <div className="cabecera">
          <button className="btn secundario chico boton-menu" onClick={() => setAbierto(true)} aria-label="Abrir menú">☰ Menú</button>
          <div className="marca-movil solo-movil"><img src={EMPRESA.logo} alt={EMPRESA.grupo} width={62} height={26} /><div>SIG<span>I</span></div></div>
          <div className="usuario-caja">
            <CentroAlertas />
            <Campana />
            {!movil && <>
              <div><b>{yo.nombres} {yo.apellidos}</b> · {yo.roles.map((r) => r.nombre).join(', ')}</div>
              <button className="btn secundario chico" onClick={() => void salir()}>Cerrar sesión</button>
            </>}
          </div>
        </div>
        <Outlet />
      </main>
    </div>
  );
}
