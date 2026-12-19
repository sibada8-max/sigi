import pg from 'pg';
import type { WebSocket } from 'ws';

/** Mensaje que la base publica con pg_notify('sigi_aviso', ...) al confirmar una transacción. */
export interface Aviso {
  t: 'notificacion' | 'solicitud' | 'orden' | 'falla_recurrente';
  id?: string;
  usuarios?: string[];   // destinatarios; si falta, se envía a todos los conectados
}

/**
 * Avisos en tiempo real por WebSocket. Las transacciones publican con pg_notify (se entrega solo si confirman),
 * y cada instancia de la API escucha con LISTEN y reenvía a sus conexiones: funciona con varias instancias.
 */
export class CentroTiempoReal {
  private conexiones = new Map<string, Set<WebSocket>>();
  private cliente: pg.Client | null = null;
  private cerrado = false;
  private oyentes: ((a: Aviso) => void)[] = [];

  constructor(private databaseUrl: string, private log: (m: string, e?: unknown) => void) {}

  async iniciar() {
    if (this.cerrado) return;
    const c = new pg.Client({ connectionString: this.databaseUrl });
    c.on('error', (e) => { this.log('Conexión LISTEN perdida; reintentando', e); this.reconectar(); });
    c.on('notification', (n) => {
      if (n.channel !== 'sigi_aviso' || !n.payload) return;
      try {
        const aviso = JSON.parse(n.payload) as Aviso;
        this.reenviar(aviso);
        for (const o of this.oyentes) o(aviso);
      } catch (e) { this.log('Aviso inválido', e); }
    });
    await c.connect();
    await c.query('LISTEN sigi_aviso');
    this.cliente = c;
  }

  private reconectar() {
    const anterior = this.cliente;
    this.cliente = null;
    anterior?.end().catch(() => undefined);
    if (!this.cerrado) setTimeout(() => { this.iniciar().catch((e) => { this.log('No se pudo reconectar LISTEN', e); this.reconectar(); }); }, 3000).unref();
  }

  alAviso(fn: (a: Aviso) => void) { this.oyentes.push(fn); }

  agregar(usuarioId: string, ws: WebSocket) {
    let s = this.conexiones.get(usuarioId);
    if (!s) { s = new Set(); this.conexiones.set(usuarioId, s); }
    s.add(ws);
    ws.on('close', () => { s!.delete(ws); if (!s!.size) this.conexiones.delete(usuarioId); });
  }

  conectados(usuarioId: string) { return this.conexiones.get(usuarioId)?.size ?? 0; }

  private reenviar(a: Aviso) {
    const texto = JSON.stringify({ t: a.t, id: a.id });
    const destinos = a.usuarios ? a.usuarios.map((u) => this.conexiones.get(u)) : [...this.conexiones.values()];
    for (const s of destinos) for (const ws of s ?? []) if (ws.readyState === ws.OPEN) ws.send(texto);
  }

  async cerrar() {
    this.cerrado = true;
    for (const s of this.conexiones.values()) for (const ws of s) ws.close();
    await this.cliente?.end().catch(() => undefined);
  }
}
