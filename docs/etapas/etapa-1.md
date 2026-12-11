# Informe de la etapa 1 · Fundación

Fecha: 2026-12-11 · Versión 0.1.0 · Estado: **completada y probada**

Formato según la sección 23 del documento maestro.

## Funcionalidades implementadas

| Requisito del documento maestro | Implementación |
| --- | --- |
| 3. Portal principal con dos accesos | Portal con "Personal de planta" (usuario y contraseña) y "Personal externo" visible y marcado como pendiente de la etapa 6, sin simular funcionamiento |
| 3. Diseño industrial, colores, móvil | Azul institucional, paneles gris/blanco, verde/amarillo/rojo para estados, menú lateral adaptable a móvil, PWA instalable (manifiesto) |
| 4. Crear, modificar, desactivar usuarios y restablecer contraseñas | Pantalla Usuarios; contraseña temporal mostrada una sola vez y cambio obligatorio; desbloqueo |
| 4. Crear áreas, puestos, departamentos, turnos, naves, máquinas | Pantallas de administración con alta, edición y desactivación (sin borrado físico) |
| 4. Asignar supervisores y técnicos, definir responsabilidades | Pantalla Responsabilidades por planta, nave, área, máquina, turno y especialidad |
| 4. Configurar permisos | Perfiles con permisos atómicos y permisos individuales concedidos o denegados |
| 4.1 Los 11 perfiles iniciales y perfiles adicionales | Cargados como datos; el administrador crea perfiles nuevos; los iniciales no se desactivan |
| 5.1 Operador ve las máquinas de su área, nave y turno | Alcance por usuario; la API filtra las máquinas visibles |
| 5.1 Máquinas iniciales | Hartmann 2, Hartmann 3, TPM 1, TPM 2 (editables) |
| 12. Ficha digital de la máquina | Identificación, ubicación, responsables, bitácora de eventos y cambios |
| 16. Eventos con hora del servidor, auditables | Tabla `evento` con hora asignada por PostgreSQL; `auditoria` con antes/después; ambas inmutables |
| 18. Seguridad informática | Argon2id, sesiones en servidor revocables, registro de dispositivos y sesiones, bloqueo por intentos, CSRF, límite de peticiones, validación en servidor, cierre de sesión, cierre por inactividad |
| 21.1 Identidad única de máquina | Código único por planta, validado en base de datos |
| 21.12 Modificaciones auditadas | Disparadores en todas las tablas maestras y de permisos |

Además, por seguridad: nadie puede otorgar permisos que no posee, el sistema nunca queda sin administrador activo, y el administrador general no recibe por defecto la aprobación de permisos de trabajo ni la autorización LOTO (separación de funciones).

## Archivos creados

- `db/migrations/001_fundacion.sql`: esquema completo de la etapa.
- `packages/shared/src/`: `permisos.ts` (catálogo y perfiles iniciales), `esquemas.ts` (validaciones Zod).
- `apps/api/src/core/`: configuración, conexión, sesiones y permisos, errores, eventos, contraseñas, migraciones, datos iniciales.
- `apps/api/src/modules/`: `auth`, `admin` (CRUD genérico, usuarios, perfiles, validaciones, seguridad), `activos`, `auditoria`.
- `apps/api/test/`: 4 archivos de pruebas y ayudas.
- `apps/web/src/`: portal, login, inicio, máquinas y ficha, mi cuenta, auditoría, y administración (usuarios, perfiles, estructura, organización, turnos, máquinas, responsabilidades).
- `e2e/recorrido.mjs`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `README.md`, `docs/`.

## Base de datos

20 tablas: `planta`, `nave`, `area`, `departamento`, `puesto_trabajo`, `especialidad`, `turno`, `maquina`, `permiso`, `rol`, `rol_permiso`, `usuario`, `usuario_rol`, `usuario_permiso`, `usuario_alcance`, `responsabilidad`, `sesion`, `evento`, `auditoria`, `schema_migraciones`.

Restricciones relevantes: claves foráneas `ON DELETE RESTRICT`; códigos únicos por ámbito; turnos con columna calculada `cruza_medianoche`; validación de zona horaria por planta; coherencia jerárquica de alcances; disparadores de solo inserción en `evento` y `auditoria` (bloquean UPDATE, DELETE y TRUNCATE); disparadores que impiden borrar registros maestros; la auditoría excluye hashes de contraseñas y tokens.

`evento.solicitud_id` queda creado sin clave foránea; la etapa 2 la agrega al crear `solicitud_mantenimiento`.

## Pruebas realizadas

**Automáticas (Vitest contra PostgreSQL 16 real): 38 de 38 pasan.**

| Archivo | Cubre |
| --- | --- |
| `auth.test.ts` (12) | Inicio de sesión, cookie httpOnly/SameSite, token guardado solo como hash, mismo mensaje para usuario inexistente y clave errónea, bloqueo tras 5 intentos, desbloqueo, usuario desactivado pierde sesiones, cierre de sesión, cambio obligatorio de clave temporal, cierre de otras sesiones al cambiar clave, revocación por dispositivo, CSRF, 401 sin sesión |
| `permisos.test.ts` (10) | **Prueba 8 del documento**: operador, técnico, supervisor de turno y auditor no pueden administrar; auditor lee sin escribir; separación de funciones del admin; denegación individual prevalece; concesión individual; anti-escalada; último administrador; perfiles iniciales protegidos; alcance de máquinas del operador |
| `maestros.test.ts` (11) | Alta de estructura y máquinas, código único por planta, validación por campo, turnos que cruzan medianoche, desactivar en lugar de borrar y orden de dependencias, auditoría antes/después con usuario, ficha con bitácora, responsabilidades con jerarquía válida, gestión de usuarios y clave temporal, auditoría sin hashes, catálogo |
| `trazabilidad.test.ts` (5) | Hora del evento la pone el servidor, eventos y auditoría inmutables, zona horaria válida, control de hash de migraciones |

**Recorrido en navegador real (Chrome, `e2e/recorrido.mjs`): 15 de 15 pasos.** Portal → login fallido → cambio obligatorio de clave → inicio con las 4 máquinas → crear máquina desde la UI → rechazo de duplicado → crear operador con alcance → perfiles → auditoría de eventos y de cambios → ficha con bitácora → cierre de sesión → el operador cambia su clave, ve solo sus máquinas, no ve el menú de administración y es rechazado al abrir una ruta de administración → vista móvil.

**Compilación de producción**: `npm run build`, migración y arranque desde `dist/` verificados; la API sirve la web en el mismo origen.

## Errores encontrados y corregidos

- Botón "Nuevo máquina": se corrigió la concordancia de género en los botones y títulos de alta.
- La web compilada no cargaba si se recompilaba con la API en marcha (archivos registrados al inicio); se cambió el servidor de estáticos para resolverlos en cada petición.
- El límite de intentos de login por minuto bloqueaba la batería de pruebas; ahora es configurable (`LOGIN_LIMITE_POR_MINUTO`).

## Limitaciones conocidas

- El `Dockerfile` y `docker-compose.yml` no se pudieron construir en el entorno de desarrollo (sin servicio Docker). Debe validarse en el primer despliegue.
- El acceso de personal externo es un botón deshabilitado hasta la etapa 6.
- Configurar notificaciones y gestionar empresas contratistas (sección 4) tienen permiso en el catálogo, pero sus pantallas llegan con las etapas 3 y 6.
- La estructura de planta inicial (nombres y horarios de turno) es supuesta y debe ajustarse a la planta real.

## Funcionalidades pendientes (siguientes etapas)

Etapa 2: panel del operador, registro de producción, NOTIFICAR FALLA, detenciones operacionales y solicitudes de mantenimiento. Etapas 3 a 8 según el plan del documento de arquitectura.

## Instrucciones para continuar

1. Instalar según `docs/INSTALACION.md` y ajustar la estructura real de la planta desde Administración.
2. Revisar los perfiles iniciales y sus permisos con los responsables de cada área.
3. Confirmar las decisiones pendientes del documento de arquitectura (dominio HTTPS, política de alertas, PIN del técnico).
4. Iniciar la etapa 2 con una nueva migración `002_produccion.sql`.
