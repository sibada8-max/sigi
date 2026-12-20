import { describe, expect, it } from 'vitest';
import { resolverCarta, siglasPorCodigoEquipo, type LineaGantt } from '../src/modules/preventivo/carta-gantt';

describe('numeración de motores Hartmann 2 / Hartmann 3', () => {
  it('1xxx es de H2 y 2xxx de H3', () => {
    expect(siglasPorCodigoEquipo('Cambio rodamiento motor 1204')).toEqual(['H2']);
    expect(siglasPorCodigoEquipo('Revisar bomba 2204')).toEqual(['H3']);
    expect(siglasPorCodigoEquipo('Bombas 1213 y 2213')).toEqual(['H2', 'H3']);
    expect(siglasPorCodigoEquipo('Motor M-2206 agua blanca')).toEqual(['H3']);
    // Años, órdenes y números sueltos no cuentan.
    expect(siglasPorCodigoEquipo('Detención 2026, OS 1204')).toEqual([]);
    expect(siglasPorCodigoEquipo('Motor 3204')).toEqual([]);
  });

  it('la carta H2/H3 asigna la máquina por el número del motor', () => {
    const maquinas = [{ id: 'h2', nombre: 'Hartmann 2', codigo: 'H2' }, { id: 'h3', nombre: 'Hartmann 3', codigo: 'H3' }, { id: 't1', nombre: 'TPM 1', codigo: 'TPM1' }];
    const linea = (descripcion: string): LineaGantt => ({ equipo: 'P.PASTA', descripcion, seccion: null, ejecutores: 'ELECTRICO TURNO', n_ejecutores: 1, horas: 1,
      hora_inicio: null, hora_fin: null, es_bloqueo: false, orden_servicio: null, grupo: null } as LineaGantt);
    const carta = { titulo: 'DETENCION H2-H3', fecha: null, encabezados: [], requisitos_produccion: [], advertencias: [], jornada: null,
      lineas: [linea('Cambio de rodamientos motor 1204'), linea('Alineamiento bomba 2204'), linea('Limpieza general')] };
    const r = resolverCarta(carta, maquinas, [], []);
    expect(r.lineas.map((l) => [l.maquina_id, l.origen_maquina])).toEqual([['h2', 'CODIGO'], ['h3', 'CODIGO'], [null, null]]);
    // Si la carta es de otra máquina, el número no la cambia.
    const r2 = resolverCarta({ ...carta, titulo: 'DETENCION TPM 1' }, maquinas, [], []);
    expect(r2.lineas[0]).toMatchObject({ maquina_id: 't1', origen_maquina: 'TITULO' });
  });
});
