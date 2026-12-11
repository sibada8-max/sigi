/** Identidad de la planta donde se usa SIGI: Chilena de Moldeados (CHIMOLSA), empresa CMPC. Pedido de Luis Sibada, 2026-12-11. */
export const EMPRESA = { nombre: 'Chilena de Moldeados', sigla: 'CHIMOLSA', grupo: 'CMPC', logo: '/logo-cmpc.webp' };

/** Logo sobre fondo blanco para las portadas (inicio, ingreso y portal externo). */
export function LogoEmpresa() {
  return (
    <div className="logo-empresa">
      <img src={EMPRESA.logo} alt={EMPRESA.grupo} width={170} height={71} />
      <small>{EMPRESA.nombre} · {EMPRESA.sigla}</small>
    </div>
  );
}
