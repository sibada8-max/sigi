import { describe, expect, it } from 'vitest';
import { partesDelTrabajo } from '../src/modules/mantenimiento/bloqueo-pedido';

// v0.17.0 (Luis Sibada): un trabajo bloquea solo la parte de la máquina que interviene. Partes según los planos eléctricos.
const HARTMANN = ['Moldeadora', 'Secador', 'Stacker', 'Preparación de pasta', 'Vacío y agua'];
const TPM = ['Formación', 'Pre-secado', 'Secado', 'Regadera', 'Hidráulica', 'Stacker', 'Pasta y circulación'];

describe('Parte de la máquina que interviene el trabajo', () => {
  it('Hartmann: por el equipo de la carta Gantt y, si no, por el título', () => {
    expect(partesDelTrabajo({ equipo: 'STACKER H2', titulo: 'Revisión de reductor' }, HARTMANN)).toEqual(['Stacker']);
    expect(partesDelTrabajo({ equipo: 'P.PASTA', titulo: 'Cambio de válvula' }, HARTMANN)).toEqual(['Preparación de pasta']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Cambio de cuchillos del moldeador' }, HARTMANN)).toEqual(['Moldeadora']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Limpieza de gabinetes eléctricos' }, HARTMANN)).toEqual([]);
    // Nave 1 (flow-sheet Keyes y Hartmann): equipos de pasta y de agua y vacío.
    expect(partesDelTrabajo({ equipo: null, titulo: 'Cambio de rodamientos turbo refinador' }, HARTMANN)).toEqual(['Preparación de pasta']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Revisión bomba estanque agua clarificada' }, HARTMANN)).toEqual(['Vacío y agua']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Limpieza separador de agua bomba de vacío' }, HARTMANN)).toEqual(['Vacío y agua']);
    // Con la pasta dividida en disgregación y depuración (presentación de preparación de pasta).
    const PASTA = ['Disgregación', 'Depuración', 'Moldeadora'];
    expect(partesDelTrabajo({ equipo: 'P. PASTA', titulo: 'Cambio de correas pulper Keyes II' }, PASTA)).toEqual(['Disgregación']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Cambio de tamiz zaranda' }, PASTA)).toEqual(['Depuración']);
    expect(partesDelTrabajo({ equipo: 'Fibersorter H1', titulo: 'Cambio de válvula junk trap' }, PASTA)).toEqual(['Depuración']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Revisión bomba P-01' }, PASTA)).toEqual(['Disgregación']);
  });
  it('TPM: formación, pre-secado y secado por separado; "pre-secado" no cuenta como "secado"', () => {
    expect(partesDelTrabajo({ equipo: null, titulo: 'LUBRICACION ESTACIONES FORMACION/PRE-SECADO/SECADO' }, TPM)).toEqual(['Formación', 'Pre-secado', 'Secado']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Revisión calefactor pre-secado' }, TPM)).toEqual(['Pre-secado']);
    expect(partesDelTrabajo({ equipo: null, titulo: 'Revisión de eje regadera' }, TPM)).toEqual(['Regadera']);
    expect(partesDelTrabajo({ equipo: 'P. PASTA', titulo: 'Embarrilar cañería sobre estanque regaderas' }, TPM)).toEqual(['Pasta y circulación']);
  });
});
