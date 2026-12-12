import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { clienteCon, nuevaApp, type Cliente } from './ayudas';

let app: FastifyInstance;
let admin: Cliente;
beforeAll(async () => { app = await nuevaApp(); admin = (await clienteCon(app, ['ADMIN'])).c; });
afterAll(async () => { await app.close(); });

describe('Especialidades (v0.8.1)', () => {
  it('Eléctrica incluye instrumentación: no se ofrece Instrumentación aparte y la falla de instrumentación avisa a los eléctricos', async () => {
    const cat = (await admin.get('/api/catalogo')).json();
    const nombres = cat.especialidades.map((e: { nombre: string }) => e.nombre);
    expect(nombres).toContain('Eléctrica e instrumentación');
    expect(nombres).not.toContain('Instrumentación');
    const t = await app.db.selectFrom('tipo_detencion as t').innerJoin('especialidad as e', 'e.id', 't.especialidad_id')
      .select('e.codigo').where('t.codigo', '=', 'F-INST').executeTakeFirstOrThrow();
    expect(t.codigo).toBe('ELEC');
  });
  it('el perfil se llama Supervisor de electrocontrol', async () => {
    const r = await app.db.selectFrom('rol').select('nombre').where('codigo', '=', 'SUPERVISOR_ELECTRICO').executeTakeFirstOrThrow();
    expect(r.nombre).toBe('Supervisor de electrocontrol');
  });
});
