# Registro de cambios

Formato: una entrada por entrega, la más reciente arriba. Cada etapa tiene además su informe en `docs/etapas/`.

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
