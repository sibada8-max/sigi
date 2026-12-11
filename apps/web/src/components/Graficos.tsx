import { useState, type ReactNode } from 'react';

/**
 * Gráficos SVG propios (sin dependencias). Paleta validada para daltonismo:
 * azul = resto del mes / serie única, naranjo = día seleccionado. Cada valor también se muestra en texto (tooltip y tablas).
 */
export const COLOR_SERIE = '#257de0';
export const COLOR_DIA = '#f47230';

export interface Columna { clave: string; etiqueta: string; valor: number; detalle: string; destacada?: boolean }

/** Columnas verticales con un eje: la columna destacada va en naranjo y con su valor rotulado. */
export function GraficoColumnas({ datos, formato, alElegir, alto = 180, ancho = 720, titulo }: {
  datos: Columna[]; formato: (v: number) => string; alElegir?: (clave: string) => void; alto?: number; ancho?: number; titulo: string;
}) {
  const [sobre, setSobre] = useState<number | null>(null);
  const max = Math.max(1, ...datos.map((d) => d.valor));
  const izq = 44; const abajo = 22; const arriba = 18;
  const paso = (ancho - izq) / Math.max(1, datos.length);
  const barra = Math.max(2, Math.min(28, paso - 2));
  const h = alto - abajo - arriba;
  const y = (v: number) => arriba + h - (v / max) * h;
  const enteros = datos.every((d) => Number.isInteger(d.valor));
  const marcas = enteros && max <= 2 ? Array.from({ length: max + 1 }, (_x, k) => k) : [0, enteros ? Math.round(max / 2) : max / 2, max];
  const cadaEtiqueta = datos.length > 16 ? Math.ceil(datos.length / 16) : 1;
  const activa = sobre != null ? datos[sobre] : null;
  return (
    <div className="grafico" role="img" aria-label={titulo}>
      <div className="grafico-desliza"><svg viewBox={`0 0 ${ancho} ${alto}`} style={{ width: '100%', minWidth: ancho > 600 ? 600 : 0, height: 'auto', display: 'block' }} onMouseLeave={() => setSobre(null)}>
        {marcas.map((m, i) => (
          <g key={i}>
            <line x1={izq} x2={ancho} y1={y(m)} y2={y(m)} stroke="#e6eaee" strokeWidth={1} />
            <text x={izq - 6} y={y(m) + 4} textAnchor="end" fontSize={11} fill="#6b7785">{formato(m)}</text>
          </g>
        ))}
        {datos.map((d, i) => {
          const x = izq + i * paso + (paso - barra) / 2;
          const alturaBarra = d.valor > 0 ? Math.max(2, (d.valor / max) * h) : 0;
          return (
            <g key={d.clave} onMouseEnter={() => setSobre(i)} onClick={() => alElegir?.(d.clave)} style={{ cursor: alElegir ? 'pointer' : 'default' }}>
              <rect x={izq + i * paso} y={arriba} width={paso} height={h + abajo} fill="transparent" />
              {alturaBarra > 0 && <path pointerEvents="none" d={columna(x, y(0), barra, alturaBarra)} fill={d.destacada ? COLOR_DIA : COLOR_SERIE} opacity={sobre == null || sobre === i ? 1 : 0.55} />}
              {d.destacada && d.valor > 0 && <text x={x + barra / 2} y={y(d.valor) - 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="#1b2430">{formato(d.valor)}</text>}
              {(i % cadaEtiqueta === 0 || d.destacada) && <text x={x + barra / 2} y={alto - 6} textAnchor="middle" fontSize={11} fill={d.destacada ? '#1b2430' : '#6b7785'} fontWeight={d.destacada ? 700 : 400}>{d.etiqueta}</text>}
            </g>
          );
        })}
      </svg></div>
      <div className="grafico-tip" aria-live="polite">{activa ? activa.detalle : alElegir ? 'Pase el cursor por una columna para ver el detalle; haga clic para elegir ese día.' : 'Pase el cursor por una columna para ver el detalle.'}</div>
    </div>
  );
}

/** Columna con las puntas de arriba redondeadas (4 px) y la base recta sobre el eje. */
function columna(x: number, base: number, ancho: number, alto: number) {
  const r = Math.min(4, ancho / 2, alto);
  return `M${x},${base} V${base - alto + r} Q${x},${base - alto} ${x + r},${base - alto} H${x + ancho - r} Q${x + ancho},${base - alto} ${x + ancho},${base - alto + r} V${base} Z`;
}

export interface FilaParte { clave: string; nombre: string; dia: number; mes: number }

/** Barras horizontales: el total del mes, con la parte del día seleccionado en naranjo al inicio. */
export function BarrasDiaMes({ filas, formato, vacio }: { filas: FilaParte[]; formato: (v: number) => string; vacio: string }) {
  const max = Math.max(1, ...filas.map((f) => f.mes));
  if (!filas.length) return <p className="vacio">{vacio}</p>;
  return (
    <div>
      <Leyenda />
      <ul className="barras-dm">
        {filas.map((f) => {
          const pct = f.mes ? Math.round((f.dia / f.mes) * 100) : 0;
          return (
            <li key={f.clave} title={`${f.nombre}: ${formato(f.dia)} el día seleccionado de ${formato(f.mes)} en el mes (${pct}%)`}>
              <span className="barras-dm-nombre">{f.nombre}</span>
              <span className="barras-dm-pista">
                <span className="barras-dm-mes" style={{ width: `${(f.mes / max) * 100}%` }}>
                  {f.dia > 0 && <span className="barras-dm-dia" style={{ width: `${(f.dia / f.mes) * 100}%` }} />}
                </span>
              </span>
              <span className="barras-dm-valor">{formato(f.dia)} de {formato(f.mes)}{f.mes ? ` · ${pct}%` : ''}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Leyenda({ elementos }: { elementos?: { color: string; texto: string }[] }) {
  const e = elementos ?? [{ color: COLOR_DIA, texto: 'Día seleccionado' }, { color: COLOR_SERIE, texto: 'Resto del mes' }];
  return <div className="leyenda">{e.map((x) => <span key={x.texto}><i style={{ background: x.color }} />{x.texto}</span>)}</div>;
}

/** Tarjeta de un indicador: valor del día y cuánto representa del mes. */
export function ParteDelMes({ titulo, dia, mes, formato, nota }: { titulo: string; dia: number; mes: number; formato: (v: number) => string; nota?: ReactNode }) {
  const pct = mes ? Math.round((dia / mes) * 1000) / 10 : null;
  return (
    <div className="indicador parte-mes">
      <span>{titulo}</span>
      <b>{formato(dia)}</b>
      <small>de {formato(mes)} en el mes{pct != null ? ` · ${pct}%` : ''}</small>
      <span className="parte-mes-barra" aria-hidden="true"><span style={{ width: `${pct ?? 0}%` }} /></span>
      {nota && <small>{nota}</small>}
    </div>
  );
}
