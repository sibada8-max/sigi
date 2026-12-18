# Instalación, configuración y ejecución

## Requisitos

- Node.js 22 o superior y npm 10.
- PostgreSQL 16 (extensiones `pgcrypto` y `btree_gist`, incluidas en la distribución estándar).
- Para producción: un dominio con HTTPS (obligatorio desde la etapa 3 para notificaciones push e instalar la PWA en móviles).

## 1. Base de datos

```sql
CREATE ROLE sigi LOGIN PASSWORD 'una-clave-segura';
CREATE DATABASE sigi OWNER sigi;
-- Para ejecutar las pruebas automáticas:
CREATE DATABASE sigi_test OWNER sigi;
```

El usuario `sigi` debe poder crear extensiones la primera vez (o créelas antes como superusuario: `CREATE EXTENSION pgcrypto; CREATE EXTENSION btree_gist;` en la base `sigi`).

## 2. Configuración

Copie `.env.example` y ajuste los valores. Variables principales:

| Variable | Uso | Por defecto |
| --- | --- | --- |
| `DATABASE_URL` | Conexión a PostgreSQL | (obligatoria) |
| `PORT` / `HOST` | Puerto y dirección de la API | 3000 / 0.0.0.0 |
| `COOKIE_SECURE` | Cookie solo por HTTPS. Use `false` para entrar por el Wi-Fi de la planta (http). Aun en `false`, una entrada por HTTPS (túnel o proxy) recibe la cookie segura | true |
| `CONFIAR_PROXY` | De qué proxy se aceptan `X-Forwarded-For`/`-Proto` (IP real y HTTPS). `loopback` = solo un túnel o proxy en el mismo equipo; así nadie en la red puede falsear su IP | loopback |
| `SAP_ACTIVO` | SIGI con SAP (`true`) o sin SAP (`false`). Con `true` aparecen los códigos SAP, "Exportar a SAP" y "Vincular con SAP (IH06)"; con `false` no aparece nada de SAP. Cambiarlo no borra datos: los códigos guardados se conservan. Ver `docs/EXPORTACION-SAP.md` | false |
| `SESION_HORAS` | Duración máxima de una sesión | 12 |
| `SESION_INACTIVIDAD_MIN` | Cierre automático por inactividad | 120 |
| `LOGIN_MAX_INTENTOS` / `LOGIN_BLOQUEO_MIN` | Bloqueo temporal por intentos fallidos | 5 / 15 |
| `WEB_DIST` | Carpeta de la web compilada; si existe, la API la sirve en el mismo origen | (vacío) |
| `DIR_ARCHIVOS` | Carpeta donde se guardan fotografías y adjuntos (respaldar junto con la base) | ./storage |
| `MAX_ARCHIVO_MB` | Tamaño máximo de cada archivo subido | 8 |
| `VAPID_PUBLICA` / `VAPID_PRIVADA` / `VAPID_CONTACTO` | Claves para notificaciones push del navegador. Genérelas con `npm run vapid`. Sin ellas las alertas siguen funcionando dentro de SIGI con sonido | (vacío) |
| `TRABAJADOR_ALERTAS` | Ejecuta la repetición, el push y el escalamiento de alertas en este proceso (`false` para desactivarlo) | true |
| `ALERTAS_INTERVALO_SEG` | Cada cuántos segundos se revisan las alertas pendientes | 5 |
| `SIGI_ADMIN_PASSWORD` | Contraseña del admin inicial; si falta se genera y se muestra una vez | (vacío) |

## 2.1 Usar SIGI en el celular por el Wi-Fi de la planta (iPhone y Android)

En el PC donde corre SIGI:

1. En `.env`: `HOST=0.0.0.0` y `COOKIE_SECURE=false` (por http no existe cookie segura).
2. Permita el puerto 3000 en el Firewall de Windows solo para redes privadas (PowerShell como administrador):
   `netsh advfirewall firewall add rule name="SIGI" dir=in action=allow protocol=TCP localport=3000 profile=private`
   La red Wi-Fi del PC debe estar marcada como "Privada" en Windows.
3. Reinicie SIGI y abra **Mi cuenta → Usar SIGI en el celular**: muestra la dirección (`http://IP-del-PC:3000`) y su QR.

En el celular, conectado al mismo Wi-Fi: escanee el QR o escriba la dirección. Para dejarlo como aplicación:
- **iPhone**: en Safari, Compartir → "Agregar a inicio".
- **Android**: en Chrome, menú ⋮ → "Instalar aplicación" (o "Agregar a la pantalla principal").

Por http las alertas llegan dentro de SIGI (campana, sonido y tiempo real). Las notificaciones push con la aplicación cerrada requieren HTTPS.
Fuera de la planta (datos móviles) se necesita una salida a internet con HTTPS; elegirla es una decisión aparte y no se expone nada sin aprobación.

## 3. Instalación y datos iniciales

```bash
npm install
export DATABASE_URL=postgres://sigi:CLAVE@localhost:5432/sigi
npm run db:migrate                 # aplica db/migrations en orden
npm run db:seed -- --planta        # catálogo de permisos, 11 perfiles, especialidades, usuario admin,
                                   # estructura real (Nave 1, Nave 2, Módulo de conversión y sus máquinas),
                                   # turnos rotativos A-D según el calendario de planta y técnicos de turno
npm run vapid                      # (opcional) claves para notificaciones push: copiarlas en .env
```

`db:seed` es idempotente: puede repetirse sin duplicar datos y no sobrescribe permisos que el administrador haya ajustado. Sin `--planta` no crea estructura de ejemplo.

El usuario `admin` debe cambiar su contraseña en el primer ingreso. Los técnicos de turno (nperez, jpais, fmartinez, bescobar, lsibada, cangel, kchacon, briquelme) se crean **sin contraseña conocida**: el administrador debe restablecerla desde **Usuarios** antes de que ingresen. Los nombres de las áreas internas son provisionales y se editan desde **Administración**.

En una base que ya existía (instalada con la etapa 1 o 2), ejecute `npm run db:migrate` y luego `npm run db:seed -- --estructura`: completa naves y máquinas (las existentes se reubican y quedan registradas), convierte los turnos en rotativos, crea el turno D y los técnicos de turno. No borra nada.

Las notificaciones push del navegador requieren HTTPS (o `localhost`).

## 4. Desarrollo

```bash
npm run dev:api     # API con recarga en http://localhost:3000 (COOKIE_SECURE=false)
npm run dev:web     # Web en http://localhost:5173 (redirige /api a la API)
```

## 5. Producción sin Docker

```bash
npm ci
npm run build                      # compila apps/api/dist y apps/web/dist
cd apps/api
DATABASE_URL=... WEB_DIST=../web/dist node dist/migrate.js
DATABASE_URL=... WEB_DIST=../web/dist node dist/server.js
```

Ponga delante un proxy inverso con HTTPS (Nginx, Caddy o el balanceador de su nube). La API confía en la cabecera `X-Forwarded-For` para registrar la IP real.

## 6. Producción con Docker Compose

```bash
echo "POSTGRES_PASSWORD=una-clave-segura" > .env
docker compose up -d --build
docker compose exec api node apps/api/dist/seed.js --planta
```

La imagen aplica las migraciones al arrancar. *Nota: el Dockerfile y el compose de la etapa 1 están escritos pero no se pudieron construir en el entorno de desarrollo (sin servicio Docker). La compilación y el arranque de producción sí se verificaron sin Docker.*

## 7. Pruebas

```bash
# Pruebas automáticas de la API (recrean el esquema de sigi_test en cada ejecución)
TEST_DATABASE_URL=postgres://sigi:CLAVE@localhost:5432/sigi_test npm test

# Recorrido en navegador real (requiere API sirviendo la web y base recién sembrada)
cd e2e && npm install
ADMIN_PASS=<clave temporal del admin> CHROME=/ruta/a/chrome node recorrido.mjs
```

Por seguridad, las pruebas se niegan a ejecutarse si el nombre de la base no contiene `test`.

## 8. Copias de seguridad

Respaldo diario recomendado con `pg_dump`:

```bash
pg_dump -Fc -d "$DATABASE_URL" -f sigi_$(date +%F).dump
# Restaurar en una base vacía:
pg_restore -d "$DATABASE_URL_DESTINO" --no-owner sigi_AAAA-MM-DD.dump
```

Las tablas `evento` y `auditoria` son de solo inserción incluso para el dueño de la base; una restauración las recrea completas.
