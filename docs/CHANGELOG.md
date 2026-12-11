# Registro de cambios

Formato: una entrada por entrega, la más reciente arriba. Cada etapa tiene además su informe en `docs/etapas/`.

## [0.2.0] Etapa 2 · Producción y NOTIFICAR FALLA · 2026-12-11

### Agregado
- Migración `002_produccion.sql`: tipos de detención configurables, registros de producción, detenciones (rango de tiempo), fallas inmutables, solicitudes de mantenimiento con 15 estados y sus transiciones, especialidades por solicitud, archivos con hash y códigos correlativos `FAL/SOL/DET-AAAA-NNNNNN`.
- Panel del operador con el botón NOTIFICAR FALLA, estado de cada máquina y cronómetros sincronizados con la hora del servidor.
- Registro de producción: inicio y cierre con contadores o volumen manual; el tiempo detenido se descuenta del tiempo efectivo sin contar dos veces detenciones superpuestas.
- NOTIFICAR FALLA: tipo, descripción, prioridad, estado de la máquina, fotografía opcional (JPEG/PNG/WebP verificados por contenido) y observaciones. Las fallas técnicas detienen la máquina y crean la solicitud de mantenimiento automáticamente; las operacionales las reanuda el operador.
- Pantalla de solicitudes (orden por prioridad y antigüedad, tiempo de espera) y detalle con línea de tiempo y fotografía.
- Ficha de máquina con historial de fallas, detenciones, registros de producción y tiempo detenido en 24 h, 7 y 30 días.
- Administración de tipos de detención (permiso nuevo `admin.tipos_detencion.gestionar`; catálogo de 34 permisos).
- Variables `DIR_ARCHIVOS` y `MAX_ARCHIVO_MB`.
- 21 pruebas automáticas nuevas (59 en total) y recorrido de etapa 2 en navegador (`e2e/recorrido-etapa2.mjs`, 11 pasos).

### Cambiado
- El administrador puede asignar a otras personas perfiles que incluyen permisos de seguridad (técnicos, supervisores, prevencionistas), pero nunca a sí mismo. Nadie puede cambiar sus propios perfiles ni permisos individuales. Un permiso de seguridad suelto sigue sujeto a la regla anti-escalada. Corrige que en la etapa 1 el administrador no podía crear técnicos.

## [0.1.0] Etapa 1 · Fundación · 2026-12-11

### Agregado
- Monorepo con API (Fastify + TypeScript), web (React + Vite) y paquete compartido de permisos y validaciones.
- Migración `001_fundacion.sql`: organización (planta, nave, área, departamento, puesto, especialidad, turno), máquinas, identidad y acceso (usuario, rol, permiso, alcances, responsabilidades, sesiones), bitácora `evento` y `auditoria`.
- Eventos con hora del servidor y auditoría antes/después por disparadores; ambas tablas de solo inserción.
- Prohibición de borrado físico en tablas maestras (se desactivan).
- Autenticación con sesiones en servidor, Argon2id, bloqueo por intentos fallidos, cambio obligatorio de contraseña temporal, cierre de sesión y revocación por dispositivo, protección CSRF y límite de intentos por minuto.
- Catálogo de 33 permisos (10 protegen funciones de la etapa 1) y los 11 perfiles iniciales de la sección 4.1; permisos individuales concedidos o denegados; protección contra escalada de privilegios y contra quedarse sin administrador.
- Alcance por planta, nave, área y turno: cada usuario ve solo sus máquinas.
- Panel de administración: usuarios, perfiles y permisos, plantas/naves/áreas, departamentos/puestos/especialidades, turnos (incluye cruce de medianoche), máquinas, responsabilidades y auditoría.
- Portal de inicio con acceso de personal de planta y acceso externo marcado como pendiente (etapa 6).
- Ficha de máquina con identificación, responsables, bitácora y cambios.
- Datos iniciales: Hartmann 2, Hartmann 3, TPM 1, TPM 2.
- 38 pruebas automáticas de API y recorrido de 15 pasos en navegador.
- Documentación de instalación, Dockerfile y docker-compose.
