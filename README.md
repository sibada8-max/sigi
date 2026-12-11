# SIGI · Sistema Integral de Gestión Industrial

Plataforma web (PWA) en español para centralizar producción, mantenimiento, seguridad LOTO, prevención de riesgos y contratistas sobre una sola base PostgreSQL.

- Especificación oficial: *SIGI_DOCUMENTO_MAESTRO* (referencia permanente).
- Arquitectura, modelo de datos y plan por etapas: [documento de arquitectura](https://claude.ai/artifact/XoLvjjpq6WC3EwFmav6w3W).
- Estado: **versión 0.6.1: etapa 6 (portal de contratistas) en curso: registro de empresas y personal, trabajos con código de acceso y QR, portal externo y solicitud de trabajo con autorización de prevención. Etapas 4 y 5 completadas (prevención de riesgos; LOTO por punto, candado personal, retiro excepcional, bloqueos de técnicos de turno, candado del supervisor, bloqueo grupal de la carta Gantt y permisos de trabajo por tipo).** Ver [docs/etapas/etapa-6.md](docs/etapas/etapa-6.md), [etapa 5](docs/etapas/etapa-5.md), [etapa 4](docs/etapas/etapa-4.md), [etapa 3](docs/etapas/etapa-3.md), [etapa 2](docs/etapas/etapa-2.md) y [etapa 1](docs/etapas/etapa-1.md).

## Stack

| Capa | Tecnología |
| --- | --- |
| API | Node.js 22, TypeScript, Fastify 5, Kysely |
| Base de datos | PostgreSQL 16, migraciones SQL versionadas en `db/migrations` |
| Web | React 18, Vite, React Router, TanStack Query (PWA instalable) |
| Seguridad | Sesiones en servidor (cookie httpOnly + SameSite), Argon2id, RBAC con permisos atómicos |
| Pruebas | Vitest contra PostgreSQL real; recorrido en navegador con Playwright (`e2e/`) |

## Inicio rápido (desarrollo)

```bash
npm install
cp .env.example apps/api/.env      # ajuste DATABASE_URL; COOKIE_SECURE=false en local
export DATABASE_URL=postgres://sigi:CLAVE@localhost:5432/sigi
npm run db:migrate
npm run db:seed -- --planta        # perfiles, permisos, planta inicial y usuario admin
npm run dev:api                    # http://localhost:3000
npm run dev:web                    # http://localhost:5173
```

Instalación completa, producción y Docker: [docs/INSTALACION.md](docs/INSTALACION.md). Cambios: [docs/CHANGELOG.md](docs/CHANGELOG.md).

## Estructura

```
apps/api      API (core/ transversal, modules/ un dominio por carpeta)
apps/web      Aplicación web
packages/shared  Catálogo de permisos, perfiles iniciales y validaciones compartidas
db/migrations SQL; una migración aplicada nunca se edita
docs/         Instalación, changelog e informes por etapa
e2e/          Recorrido funcional en navegador
```

## Reglas del proyecto

1. Aplicación real: nada de botones decorativos ni funciones simuladas. Lo que aún no existe se muestra como pendiente con su etapa.
2. Monolito modular con base de datos centralizada; los módulos se relacionan por claves foráneas, sin duplicar datos.
3. Toda hora proviene del servidor. Los eventos y la auditoría son de solo inserción.
4. Los registros maestros no se borran: se desactivan.
5. Cada etapa se entrega con pruebas y su informe en `docs/etapas/`.
