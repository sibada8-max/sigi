import { construirApp } from './app';

const app = await construirApp();
try {
  await app.listen({ port: app.config.port, host: app.config.host });
} catch (e) {
  app.log.error(e);
  process.exit(1);
}
for (const s of ['SIGINT', 'SIGTERM'] as const) {
  process.on(s, () => { void app.close().then(() => process.exit(0)); });
}
