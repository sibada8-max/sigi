import { migrar } from '../core/migraciones';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Falta DATABASE_URL');
  process.exit(1);
}
migrar(url).catch((e) => {
  console.error(e.message);
  process.exit(1);
});
