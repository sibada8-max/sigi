import { Link } from 'react-router-dom';

/** Pantalla de inicio con los dos accesos de la sección 3 del documento maestro. */
export function Portal() {
  return (
    <div className="portal">
      <h1>SIGI</h1>
      <div className="sub">Sistema Integral de Gestión Industrial</div>
      <div className="portal-accesos">
        <Link to="/login" className="acceso">
          <span className="icono" aria-hidden>🏭</span>
          Personal de planta
          <small>Ingreso con usuario y contraseña</small>
        </Link>
        <div className="acceso" aria-disabled="true" role="link" title="Disponible en la etapa 6">
          <span className="icono" aria-hidden>🦺</span>
          Personal externo
          <small>Portal de contratistas (código temporal, QR o N.º de solicitud). En construcción: disponible en la etapa 6.</small>
        </div>
      </div>
      <div className="pie-portal">Acceso restringido. Toda actividad queda registrada.</div>
    </div>
  );
}
