import { Link } from 'react-router-dom';
import { LogoEmpresa } from '../components/Marca';

/** Pantalla de inicio con los dos accesos de la sección 3 del documento maestro. */
export function Portal() {
  return (
    <div className="portal">
      <LogoEmpresa />
      <h1>SIGI</h1>
      <div className="sub">Sistema Integral de Gestión Industrial</div>
      <div className="portal-accesos">
        <Link to="/login" className="acceso">
          <span className="icono" aria-hidden>🏭</span>
          Personal de planta
          <small>Ingreso con usuario y contraseña</small>
        </Link>
        <Link to="/externo" className="acceso">
          <span className="icono" aria-hidden>🦺</span>
          Personal externo
          <small>Portal de contratistas: RUT del responsable y código del trabajo (o QR). Empresas nuevas pueden solicitar su registro.</small>
        </Link>
      </div>
      <div className="pie-portal">Acceso restringido. Toda actividad queda registrada.</div>
    </div>
  );
}
