import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { unidadVelocidad } from '@sigi/shared';
import type { Catalogo, Maquina } from '../lib/tipos';
import { Cargando, MensajeError } from '../components/ui';
import { GraficoColumnas, Leyenda, COLOR_DIA, COLOR_SERIE } from '../components/Graficos';

/** Indicadores de un grupo (planta, máquina, turno, día o mes) calculados por la API (v0.13.0). */
interface Ind {
  seg_planificado: number; seg_operativo: number; seg_planificadas: number; seg_no_planificadas: number; seg_tecnicas: number; seg_sin_registro: number;
  fallas_tecnicas: number; golpes: number; piezas: number; piezas_rechazadas: number;
  disponibilidad: number | null; rendimiento: number | null; calidad: number | null; oee: number | null; disponibilidad_oee: number | null;
  mtbf_seg: number | null; mttr_seg: number | null;
}
interface RespOee {
  sin_maquinas?: boolean; fecha: string; hoy: string; mes_desde: string; mes_hasta: string; mes_en_curso: boolean; base: 'CALENDARIO' | 'REGISTRO';
  dia: Ind; mes: Ind; serie: (Ind & { fecha: string })[];
  por_maquina: { maquina_id: string; maquina: string; nave: string; produccion_por_gpm: boolean; gpm_nominal: number | null; unidad_velocidad: string; aplica_oee: boolean; dia: Ind; mes: Ind }[];
  por_turno: { turno: string; dia: Ind | null; mes: Ind }[];
  sin_velocidad_nominal: string[];
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const fechaLarga = (f: string) => { const x = new Date(`${f}T12:00:00`); return `${DIAS[x.getDay()]} ${x.getDate()} de ${MESES[x.getMonth()]}`; };
const hoyLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 })}%`);
const horas = (seg: number | null) => {
  if (seg == null) return '—';
  const m = Math.round(seg / 60); const h = Math.floor(m / 60);
  return h >= 48 ? `${(seg / 86400).toLocaleString('es-CL', { maximumFractionDigits: 1 })} d` : h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
};
const miles = (v: number) => v.toLocaleString('es-CL');
/** Semáforo del OEE: verde desde 85 % (clase mundial), amarillo desde 65 %, rojo bajo eso. */
const claseOee = (v: number | null) => (v == null ? '' : v >= 0.85 ? '' : v >= 0.65 ? 'amarillo' : 'rojo');

function Tarjeta({ titulo, dia, mes, formato, nota, clase }: { titulo: string; dia: number | null; mes: number | null; formato: (v: number | null) => string; nota?: string; clase?: string }) {
  return (
    <div className={`indicador ${clase ?? ''}`}>
      <span>{titulo}</span>
      <b>{formato(dia)}</b>
      <small>mes: {formato(mes)}</small>
      {nota && <small>{nota}</small>}
    </div>
  );
}

function FilaInd({ nombre, i, extra }: { nombre: ReactNode; i: Ind | null; extra?: ReactNode }) {
  if (!i) return <tr><td>{nombre}</td><td colSpan={9} className="vacio">Sin turno ese día</td></tr>;
  return (
    <tr>
      <td>{nombre}{extra}</td>
      <td style={claseOee(i.oee) === 'rojo' ? { color: 'var(--rojo)' } : undefined}><b>{pct(i.oee)}</b></td>
      <td>{pct(i.disponibilidad)}</td><td>{pct(i.rendimiento)}</td><td>{pct(i.calidad)}</td>
      <td className="mono">{horas(i.mtbf_seg)}</td><td className="mono">{horas(i.mttr_seg)}</td><td>{i.fallas_tecnicas}</td>
      <td className="mono">{horas(i.seg_no_planificadas)}</td><td>{i.piezas ? miles(i.piezas) : '—'}</td>
    </tr>
  );
}
const Encabezado = ({ primera }: { primera: string }) => (
  <thead><tr><th>{primera}</th><th>OEE</th><th>Disponibilidad</th><th>Rendimiento</th><th>Calidad</th><th>MTBF</th><th>MTTR</th><th>Fallas técnicas</th><th>Detenido (no planificado)</th><th>Bandejas brutas</th></tr></thead>
);

/**
 * OEE e indicadores de mantenimiento del sistema de gestión BEST / Plan K2 (CMPC): OEE = Disponibilidad × Rendimiento × Calidad,
 * MTBF y MTTR, por planta, máquina, turno, día y mes. Se calculan con las detenciones, los GPM y el rechazo que ya registra SIGI.
 */
export function IndicadoresOee() {
  const cat = useQuery({ queryKey: ['catalogo'], queryFn: () => api.get<Catalogo>('/catalogo') });
  const maquinas = useQuery({ queryKey: ['maquinas'], queryFn: () => api.get<Maquina[]>('/maquinas') });
  const [f, setF] = useState({ fecha: hoyLocal(), nave_id: '', maquina_id: '' });
  const [vista, setVista] = useState<'dia' | 'mes'>('mes');
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
  const q = useQuery({ queryKey: ['indicadores-oee', params.toString()], queryFn: () => api.get<RespOee>(`/supervision/indicadores/oee?${params}`), refetchInterval: 60_000 });
  const i = q.data;
  const elegir = (fecha: string) => setF({ ...f, fecha });
  const mesTexto = i ? `${MESES[Number(i.fecha.slice(5, 7)) - 1]} ${i.fecha.slice(0, 4)}` : '';
  const listaMaquinas = (maquinas.data ?? []).filter((m) => !f.nave_id || m.nave_id === f.nave_id);
  return (
    <div>
      <div className="barra-filtros">
        <div className="campo"><label htmlFor="oee-f">Día</label><input id="oee-f" type="date" max={hoyLocal()} value={f.fecha} onChange={(x) => x.target.value && setF({ ...f, fecha: x.target.value })} /></div>
        <div className="campo"><label htmlFor="oee-n">Nave</label><select id="oee-n" value={f.nave_id} onChange={(x) => setF({ ...f, nave_id: x.target.value, maquina_id: '' })}><option value="">Todas</option>{cat.data?.naves.map((n) => <option key={n.id} value={n.id}>{n.nombre}</option>)}</select></div>
        <div className="campo"><label htmlFor="oee-m">Máquina</label><select id="oee-m" value={f.maquina_id} onChange={(x) => setF({ ...f, maquina_id: x.target.value })}><option value="">Todas</option>{listaMaquinas.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}</select></div>
      </div>
      <MensajeError error={q.error} />
      {q.isLoading ? <Cargando /> : !i || i.sin_maquinas ? <p className="vacio">Sin máquinas visibles con estos filtros.</p> : (
        <>
          <h2 style={{ marginBottom: 4 }}>{fechaLarga(i.fecha)}{i.fecha === i.hoy ? ' (hoy)' : ''}</h2>
          <p style={{ marginTop: 0, color: 'var(--gris-3)', fontSize: '0.85rem' }}>
            Cada tarjeta muestra el día y, abajo, {mesTexto}{i.mes_en_curso ? ' hasta hoy' : ' completo'}. Tiempo planificado:{' '}
            {i.base === 'CALENDARIO' ? '24 horas del día menos las detenciones planificadas' : 'tiempo con registro de producción abierto, menos las detenciones planificadas'}.
          </p>
          {i.sin_velocidad_nominal.length > 0 && (
            <div className="alerta aviso" role="status">
              Falta la velocidad nominal (GPM o CPM estándar) de {i.sin_velocidad_nominal.join(', ')}: sin ella no se calcula su rendimiento ni su OEE.
              Se configura en Administración → Máquinas, o por formato en Producción → Formatos.
            </div>
          )}
          <div className="indicadores">
            <Tarjeta titulo="OEE" dia={i.dia.oee} mes={i.mes.oee} formato={pct} clase={claseOee(i.dia.oee)} nota="disponibilidad × rendimiento × calidad" />
            <Tarjeta titulo="Disponibilidad" dia={i.dia.disponibilidad} mes={i.mes.disponibilidad} formato={pct} nota="tiempo operativo / planificado" />
            <Tarjeta titulo="Rendimiento" dia={i.dia.rendimiento} mes={i.mes.rendimiento} formato={pct} nota="velocidad real / nominal (GPM o CPM)" />
            <Tarjeta titulo="Calidad" dia={i.dia.calidad} mes={i.mes.calidad} formato={pct} nota="bandejas buenas / brutas" />
            <Tarjeta titulo="MTBF" dia={i.dia.mtbf_seg} mes={i.mes.mtbf_seg} formato={horas} nota="tiempo operativo entre fallas técnicas" />
            <Tarjeta titulo="MTTR" dia={i.dia.mttr_seg} mes={i.mes.mttr_seg} formato={horas} nota="tiempo detenido por falla técnica" />
          </div>
          <div className="tarjeta">
            <h2>OEE por día en {mesTexto}</h2>
            <Leyenda elementos={[{ color: COLOR_DIA, texto: 'Día seleccionado' }, { color: COLOR_SERIE, texto: 'Otros días del mes' }]} />
            <GraficoColumnas titulo={`OEE por día en ${mesTexto}`} formato={(v) => pct(v)} alElegir={elegir}
              datos={i.serie.map((x) => ({ clave: x.fecha, etiqueta: String(Number(x.fecha.slice(8))), valor: x.oee ?? 0, destacada: x.fecha === i.fecha,
                detalle: `${fechaLarga(x.fecha)}: OEE ${pct(x.oee)} · disponibilidad ${pct(x.disponibilidad)} · rendimiento ${pct(x.rendimiento)} · calidad ${pct(x.calidad)}` }))} />
          </div>
          <div className="tarjeta">
            <h2>Disponibilidad por día en {mesTexto}</h2>
            <GraficoColumnas titulo={`Disponibilidad por día en ${mesTexto}`} formato={(v) => pct(v)} alElegir={elegir}
              datos={i.serie.map((x) => ({ clave: x.fecha, etiqueta: String(Number(x.fecha.slice(8))), valor: x.disponibilidad ?? 0, destacada: x.fecha === i.fecha,
                detalle: `${fechaLarga(x.fecha)}: disponibilidad ${pct(x.disponibilidad)} · ${horas(x.seg_no_planificadas)} detenidas sin planificar · ${x.fallas_tecnicas} fallas técnicas` }))} />
          </div>
          <div className="acciones" style={{ marginBottom: 8 }}>
            <button className={`btn chico ${vista === 'dia' ? '' : 'secundario'}`} onClick={() => setVista('dia')}>Tablas del día</button>
            <button className={`btn chico ${vista === 'mes' ? '' : 'secundario'}`} onClick={() => setVista('mes')}>Tablas del mes</button>
          </div>
          <div className="tarjeta tabla-caja">
            <h2>Por máquina ({vista === 'dia' ? fechaLarga(i.fecha) : mesTexto})</h2>
            <table><Encabezado primera="Máquina" />
              <tbody>{i.por_maquina.map((m) => (
                <FilaInd key={m.maquina_id} i={m[vista]} nombre={m.maquina}
                  extra={<small style={{ display: 'block', color: 'var(--gris-3)' }}>{m.nave}{m.produccion_por_gpm ? (m.gpm_nominal ? ` · nominal ${m.gpm_nominal} ${unidadVelocidad(m.unidad_velocidad).sigla}` : m.aplica_oee ? ' · nominal por formato' : ` · sin ${unidadVelocidad(m.unidad_velocidad).sigla} nominal`) : ' · sin producción por velocidad'}</small>} />))}
                <FilaInd nombre={<b>Total</b>} i={i[vista]} />
              </tbody></table>
          </div>
          <div className="tarjeta tabla-caja">
            <h2>Por turno ({vista === 'dia' ? fechaLarga(i.fecha) : mesTexto})</h2>
            {i.por_turno.length === 0 ? <p className="vacio">La planta no tiene calendario de turnos rotativos configurado.</p> : (
              <table><Encabezado primera="Turno" />
                <tbody>{i.por_turno.map((t) => <FilaInd key={t.turno} nombre={t.turno} i={vista === 'dia' ? t.dia : t.mes} />)}</tbody></table>
            )}
          </div>
          <details className="tarjeta">
            <summary>Cómo calcula SIGI estos indicadores</summary>
            <ul style={{ fontSize: '0.9rem' }}>
              <li><b>Disponibilidad</b> = tiempo operativo / tiempo planificado. El tiempo operativo descuenta todas las detenciones no planificadas registradas (fallas técnicas y operacionales). Las detenciones de tipo planificado (Administración → Tipos de detención) salen del tiempo planificado.</li>
              <li><b>Rendimiento</b> = golpes reales / golpes a velocidad nominal, en el tiempo en marcha. Los golpes reales salen de los GPM que informa el operador.</li>
              <li><b>Calidad</b> = (bandejas brutas − rechazo) / bandejas brutas. El rechazo lo registra control de calidad por máquina y turno (menú Control de calidad).</li>
              <li><b>OEE</b> = disponibilidad × rendimiento × calidad. Solo en máquinas con producción por GPM y velocidad nominal. El total suma los tiempos y golpes de las máquinas (no promedia porcentajes).</li>
              <li><b>MTBF</b> = tiempo operativo / número de fallas técnicas. <b>MTTR</b> = tiempo detenido por fallas técnicas / número de fallas técnicas (desde el aviso hasta la puesta en marcha).</li>
              <li>Tiempo operativo sin registro de producción abierto en el periodo: {horas(i[vista].seg_sin_registro)}.</li>
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
