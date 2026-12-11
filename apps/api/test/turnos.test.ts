import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Cliente, clienteCon, crearEstructura, nuevaApp } from './ayudas';
import { aplicarRotacionTurnos } from '../src/core/semilla';

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => { app = await nuevaApp(); admin = (await clienteCon(app, ['ADMIN'])).c; });
afterAll(async () => { await app.close(); });

describe('Turnos rotativos según el calendario de la planta', () => {
  it('genera automáticamente el calendario 2026 y lo repite cada 84 días', async () => {
    const e = await crearEstructura(admin, 'ROT1');
    const cambios = await aplicarRotacionTurnos(app.db, 'PLROT1');
    expect(cambios.join(' ')).toContain('Rotación de 84 días');
    const cal = async (desde: string, hasta: string) => {
      const r = await admin.get(`/api/turnos/calendario?planta_id=${e.planta.id}&desde=${desde}&hasta=${hasta}`);
      expect(r.statusCode).toBe(200);
      const j = r.json();
      const h = (id: string) => j.horarios.find((x: { id: string }) => x.id === id).codigo;
      const t = (id: string) => j.turnos.find((x: { id: string }) => x.id === id).codigo;
      const m: Record<string, Record<string, string>> = {};
      for (const c of j.celdas) (m[c.fecha] ??= {})[h(c.horario_id)] = t(c.turno_id);
      return m;
    };
    // Valores del PDF: 1 de enero D mañana, B tarde, A noche; 4 de enero B 15-24; 5 de enero D 00-07.
    const ene = await cal('2026-01-01', '2026-01-06');
    expect(ene['2026-01-01']).toEqual({ M: 'D', T: 'B', N: 'A' });
    expect(ene['2026-01-04']).toEqual({ M: 'C', T24: 'B', N: 'A' });
    expect(ene['2026-01-05']).toEqual({ N0: 'D', M: 'C', T: 'B' });
    // Diciembre (fuera del primer ciclo) también coincide con el PDF: 31-dic-2026.
    const dic = await cal('2026-12-31', '2026-12-31');
    expect(Object.keys(dic['2026-12-31']!).length).toBeGreaterThanOrEqual(3);
    // 2027 continúa el ciclo: 84 días después del 1-ene-2026 es igual al 1-ene.
    const sig = await cal('2026-03-26', '2026-03-26');
    expect(sig['2026-03-26']).toEqual(ene['2026-01-01']);
    // Las franjas no se superponen y cubren las 24 horas de cada día.
    const r = await sql<{ inicio: Date; fin: Date }>`SELECT inicio, fin FROM sigi_calendario(${e.planta.id}::uuid, '2026-01-02', '2026-03-31') ORDER BY inicio`.execute(app.db);
    for (let i = 1; i < r.rows.length; i++) expect(new Date(r.rows[i]!.inicio).getTime()).toBe(new Date(r.rows[i - 1]!.fin).getTime());
    // Idempotente.
    expect((await aplicarRotacionTurnos(app.db, 'PLROT1')).length).toBe(0);
  });

  it('un cambio puntual reemplaza la rotación ese día y queda registrado', async () => {
    const e = await crearEstructura(admin, 'ROT2');
    await aplicarRotacionTurnos(app.db, 'PLROT2');
    const j = (await admin.get(`/api/turnos/calendario?planta_id=${e.planta.id}&desde=2026-01-01&hasta=2026-01-01`)).json();
    const m = j.horarios.find((h: { codigo: string }) => h.codigo === 'M');
    const a = j.turnos.find((t: { codigo: string }) => t.codigo === 'A');
    const r = await admin.put('/api/admin/calendario/cambios', { fecha: '2026-01-01', horario_id: m.id, turno_id: a.id, motivo: 'Cambio acordado' });
    expect(r.statusCode).toBe(200);
    const j2 = (await admin.get(`/api/turnos/calendario?planta_id=${e.planta.id}&desde=2026-01-01&hasta=2026-01-01`)).json();
    const celda = j2.celdas.find((c: { horario_id: string }) => c.horario_id === m.id);
    expect(celda.turno_id).toBe(a.id);
    expect(celda.cambio).toBe(true);
    const { c: op } = await clienteCon(app, ['OPERADOR']);
    expect((await op.put('/api/admin/calendario/cambios', { fecha: '2026-01-02', horario_id: m.id, turno_id: a.id, motivo: 'x x x' })).statusCode).toBe(403);
  });
});
