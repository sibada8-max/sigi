import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProveedorSesion, useSesion } from './lib/sesion';
import { Disposicion } from './components/Disposicion';
import { Portal } from './pages/Portal';
import { Login } from './pages/Login';
import { Inicio } from './pages/Inicio';
import { FichaMaquina, Maquinas } from './pages/Maquinas';
import { MiCuenta } from './pages/MiCuenta';
import { Auditoria } from './pages/Auditoria';
import { Produccion } from './pages/Produccion';
import { DetalleSolicitud, Solicitudes } from './pages/Solicitudes';
import { Mantenimiento } from './pages/Mantenimiento';
import { Loto } from './pages/Loto';
import { VerificadorLotoPagina } from './components/VerificadorLoto';
import { ImprimirPermisoTrabajo } from './pages/ImprimirPermiso';
import { Supervision } from './pages/Supervision';
import { DetalleMatriz, DetalleProcedimiento, Prevencion } from './pages/Prevencion';
import { ImportarCarta } from './pages/ImportarCarta';
import { ConocimientoCarta } from './pages/ConocimientoCarta';
import { DetallePrograma, Preventivo } from './pages/Preventivo';
import { DetalleOrden } from './pages/Ordenes';
import { DetallePermisoTrabajo, PermisosTrabajo } from './pages/PermisosTrabajo';
import { Contratistas, DetalleContratista } from './pages/Contratistas';
import { DetalleTrabajoContratista } from './pages/TrabajosContratistas';
import { IngresoExterno, TrabajoExterno } from './pages/Externo';
import { Notificaciones } from './pages/Notificaciones';
import { DetalleFallaRecurrente, FallasRecurrentes } from './pages/FallasRecurrentes';
import { CalendarioTurnos } from './pages/Turnos';
import { ExportarSap } from './pages/ExportarSap';
import { PoliticaAlertas } from './pages/admin/PoliticaAlertas';
import { Usuarios } from './pages/admin/Usuarios';
import { Perfiles } from './pages/admin/Perfiles';
import { Estructura, MaquinasAdmin, Organizacion, Repuestos, Responsabilidades, TiposDetencion, Turnos } from './pages/admin/Maestros';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import '@fontsource/lato/900.css';
import './estilos.css';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

/** Protege una ruta por permiso: si no lo tiene, muestra un aviso en vez de la pantalla. */
function Requiere({ permisos, children }: { permisos: string[]; children: JSX.Element }) {
  const { puede } = useSesion();
  return puede(...permisos) ? children : <div className="alerta error">No tiene permiso para ver esta sección.</div>;
}

/** Secciones de la integración con SAP: solo existen en instalaciones con SAP activo. */
function SoloConSap({ children }: { children: JSX.Element }) {
  const { sap } = useSesion();
  return sap ? children : <Navigate to="/app" replace />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ProveedorSesion>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Portal />} />
            <Route path="/login" element={<Login />} />
            <Route path="/externo" element={<IngresoExterno />} />
            <Route path="/externo/trabajo" element={<TrabajoExterno />} />
            <Route path="/app" element={<Disposicion />}>
              <Route index element={<Inicio />} />
              <Route path="maquinas" element={<Requiere permisos={['maquinas.ver', 'maquinas.ver_todas']}><Maquinas /></Requiere>} />
              <Route path="maquinas/:id" element={<Requiere permisos={['maquinas.ver', 'maquinas.ver_todas']}><FichaMaquina /></Requiere>} />
              <Route path="produccion" element={<Requiere permisos={['produccion.registrar', 'falla.registrar', 'produccion.ver']}><Produccion /></Requiere>} />
              <Route path="solicitudes" element={<Requiere permisos={['solicitud.ver']}><Solicitudes /></Requiere>} />
              <Route path="solicitudes/:id" element={<Requiere permisos={['solicitud.ver']}><DetalleSolicitud /></Requiere>} />
              <Route path="mantenimiento" element={<Requiere permisos={['solicitud.atender']}><Mantenimiento /></Requiere>} />
              <Route path="supervision" element={<Requiere permisos={['supervision.panel']}><Supervision /></Requiere>} />
              <Route path="preventivo" element={<Requiere permisos={['preventivo.gestionar', 'orden.ejecutar', 'supervision.panel']}><Preventivo /></Requiere>} />
              <Route path="ordenes/:id" element={<Requiere permisos={['preventivo.gestionar', 'orden.ejecutar', 'supervision.panel', 'loto.autorizar']}><DetalleOrden /></Requiere>} />
              <Route path="programas/importar" element={<Requiere permisos={['preventivo.gestionar']}><ImportarCarta /></Requiere>} />
              <Route path="programas/aprendido" element={<Requiere permisos={['preventivo.gestionar']}><ConocimientoCarta /></Requiere>} />
              <Route path="programas/:id" element={<Requiere permisos={['preventivo.gestionar', 'orden.ejecutar', 'supervision.panel']}><DetallePrograma /></Requiere>} />
              <Route path="prevencion" element={<Requiere permisos={['maquinas.ver', 'maquinas.ver_todas']}><Prevencion /></Requiere>} />
              <Route path="prevencion/matrices/:id" element={<Requiere permisos={['maquinas.ver', 'maquinas.ver_todas']}><DetalleMatriz /></Requiere>} />
              <Route path="prevencion/procedimientos/:id" element={<Requiere permisos={['maquinas.ver', 'maquinas.ver_todas']}><DetalleProcedimiento /></Requiere>} />
              <Route path="permisos-trabajo" element={<Requiere permisos={['permiso_trabajo.solicitar', 'permiso_trabajo.aprobar', 'supervision.panel']}><PermisosTrabajo /></Requiere>} />
              <Route path="permisos-trabajo/:id/imprimir" element={<Requiere permisos={['permiso_trabajo.solicitar', 'permiso_trabajo.aprobar', 'supervision.panel']}><ImprimirPermisoTrabajo /></Requiere>} />
              <Route path="permisos-trabajo/:id" element={<Requiere permisos={['permiso_trabajo.solicitar', 'permiso_trabajo.aprobar', 'supervision.panel']}><DetallePermisoTrabajo /></Requiere>} />
              <Route path="contratistas" element={<Requiere permisos={['admin.contratistas.gestionar', 'contratistas.revisar', 'supervision.panel', 'contratistas.trabajos.programar']}><Contratistas /></Requiere>} />
              <Route path="contratistas/trabajos/:id" element={<Requiere permisos={['admin.contratistas.gestionar', 'contratistas.revisar', 'supervision.panel', 'contratistas.trabajos.programar']}><DetalleTrabajoContratista /></Requiere>} />
              <Route path="contratistas/:id" element={<Requiere permisos={['admin.contratistas.gestionar', 'contratistas.revisar', 'supervision.panel', 'contratistas.trabajos.programar']}><DetalleContratista /></Requiere>} />
              <Route path="loto" element={<Requiere permisos={['loto.autorizar', 'loto.ver']}><Loto /></Requiere>} />
              <Route path="loto/:id/verificador" element={<Requiere permisos={['loto.ver', 'loto.autorizar', 'loto.ejecutar', 'solicitud.atender', 'orden.ejecutar', 'supervision.panel']}><VerificadorLotoPagina /></Requiere>} />
              <Route path="sap" element={<SoloConSap><Requiere permisos={['reportes.exportar']}><ExportarSap /></Requiere></SoloConSap>} />
              <Route path="fallas-recurrentes" element={<Requiere permisos={['preventivo.gestionar', 'supervision.panel']}><FallasRecurrentes /></Requiere>} />
              <Route path="fallas-recurrentes/:id" element={<Requiere permisos={['preventivo.gestionar', 'supervision.panel']}><DetalleFallaRecurrente /></Requiere>} />
              <Route path="notificaciones" element={<Notificaciones />} />
              <Route path="turnos" element={<CalendarioTurnos />} />
              <Route path="admin/alertas" element={<Requiere permisos={['admin.notificaciones.configurar']}><PoliticaAlertas /></Requiere>} />
              <Route path="admin/repuestos" element={<Requiere permisos={['repuestos.gestionar']}><Repuestos /></Requiere>} />
              <Route path="admin/tipos-detencion" element={<Requiere permisos={['admin.tipos_detencion.gestionar']}><TiposDetencion /></Requiere>} />
              <Route path="cuenta" element={<MiCuenta />} />
              <Route path="auditoria" element={<Requiere permisos={['auditoria.ver']}><Auditoria /></Requiere>} />
              <Route path="admin/usuarios" element={<Requiere permisos={['admin.usuarios.ver', 'admin.usuarios.gestionar']}><Usuarios /></Requiere>} />
              <Route path="admin/perfiles" element={<Requiere permisos={['admin.roles.gestionar']}><Perfiles /></Requiere>} />
              <Route path="admin/estructura" element={<Requiere permisos={['admin.estructura.gestionar']}><Estructura /></Requiere>} />
              <Route path="admin/organizacion" element={<Requiere permisos={['admin.estructura.gestionar']}><Organizacion /></Requiere>} />
              <Route path="admin/turnos" element={<Requiere permisos={['admin.turnos.gestionar']}><Turnos /></Requiere>} />
              <Route path="admin/maquinas" element={<Requiere permisos={['admin.maquinas.gestionar']}><MaquinasAdmin /></Requiere>} />
              <Route path="admin/responsabilidades" element={<Requiere permisos={['admin.responsabilidades.gestionar']}><Responsabilidades /></Requiere>} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </ProveedorSesion>
    </QueryClientProvider>
  </StrictMode>,
);
