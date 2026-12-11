# Informe de la etapa 3 · Mantenimiento, LOTO por trabajo, avisos y turnos

Fecha: 2026-12-11 · Versión 0.3.0 · Estado: **completada y probada**

Formato según la sección 23 del documento maestro.

## Funcionalidades implementadas

| Requisito del documento maestro | Implementación |
| --- | --- |
| 6.1 Panel del técnico | "Mantenimiento (técnico)": sus intervenciones, pendientes de su especialidad (prioridad y antigüedad, espera en vivo), pedidos de apoyo, permisos LOTO de sus trabajos e historial. Las tareas programadas se indican como pendientes de la etapa 4 |
| 6.2 Alerta sonora y visual | Aviso en tiempo real (WebSocket) sobre cualquier pantalla con máquina, ubicación, tipo, prioridad, hora y descripción; sonido y vibración; se repite según la política de la prioridad hasta que se reconoce; escalamiento al supervisor si nadie responde. Push del navegador con claves VAPID |
| 6.3 Aceptar, rechazar, derivar, apoyo | Aceptar (queda responsable), rechazar con motivo (no vuelve a recibir la alerta), derivar a otra especialidad (se vuelve a alertar), pedir apoyo y sumarse como apoyo |
| 6.4 Llegada | Se identifica de nuevo con contraseña o PIN y confirma máquina, solicitud y ubicación |
| 6.5 Intervención y cierre | Diagnóstico, esperas con motivo obligatorio (repuestos, autorización), finalización con diagnóstico, causa, trabajo, repuestos, observaciones, fotografías y estado final (reparada o provisoria); los apoyos finalizan su parte antes del cierre; entrega a producción con re-identificación; puesta en marcha confirmada por producción, que cierra la solicitud y la detención |
| 8 / 9 LOTO | Permiso LOTO por trabajo con el flujo definido por la planta (ver abajo). **Ningún trabajo puede iniciarse sin permiso firmado** (API y disparador de base de datos) |
| 14 Notificaciones | Historial por usuario con envío, vista, reconocimiento, repeticiones y push; campana con no vistas; política de alertas configurable por prioridad |
| 16.2 Tiempos separados | Tramos por estado con hora del servidor: notificación, reconocimiento, asignación, llegada, diagnóstico, reparación, esperas y puesta en marcha, sin solaparse |
| 2 / 3 Estructura y turnos | Estructura real de naves y máquinas, asignación de máquinas a nave o área por grupo, turnos rotativos A-D según el calendario de planta 2026 con técnicos de cada turno y cambios puntuales |

### Flujo LOTO (definido por Luis Sibada)

1. El técnico eléctrico o mecánico, ya en el lugar, presiona "Comenzar bloqueos LOTO": se crea el permiso `LOTO-AAAA-NNNNNN`, la solicitud pasa a "Espera de bloqueo" y **prevención recibe la alerta en ese momento** para ir en camino.
2. Prevención presiona "Voy en camino" (detiene la repetición de su alerta y avisa al técnico).
3. El técnico declara los candados colocados y que dejó las llaves en la caja de bloqueo departamental. Esta declaración no da por bloqueado el equipo.
4. Prevención revisa en terreno y firma en SIGI con su contraseña o PIN. Puede pedir corrección con motivo (los bloqueos vuelven a "en curso").
5. La firma inicia el trabajo ("Trabajo en ejecución") y notifica a los ejecutores.
6. Al finalizar, el técnico declara el retiro de sus candados. El sistema nunca retira candados ni autoriza nada por su cuenta.

**Sin prevencionista activo (0.3.2, decisión de Luis Sibada):** los prevencionistas trabajan de lunes a viernes de 08:30 a 17:30 (editable en Permisos LOTO o Política de alertas). Fuera de ese horario, o si no hay prevencionistas registrados, el técnico que participa en el trabajo puede autorizarlo él mismo tras declarar candados y llaves: indica el motivo, confirma que verificó los bloqueos y se identifica con clave o PIN. El permiso queda marcado como **autoverificado** y prevención lo revisa después (conforme u observado). Dentro del horario la firma del prevencionista es obligatoria, sin plazo alternativo.

Reglas: quien comenzó los bloqueos no puede firmar como prevención; el administrador no tiene permiso para firmar; un permiso firmado no se modifica (disparador).

### Turnos rotativos

El calendario de planta 2026 se repite exactamente cada 84 días desde el 1 de enero de 2026 (verificado con todo el año), por lo que SIGI genera automáticamente cualquier fecha. Horarios: mañana 07-15, tarde 15-23 o 15-24, noche 23-07 o 00-07. Como en el calendario, la noche 23:00-07:00 se anota en el día en que termina. Los cambios puntuales (feriados, cambios acordados) se registran por día y horario y se pueden anular. Técnicos de turno cargados: A Nicolás Pérez / Jhonatan Pais; B Francisco Martínez / Benjamin Escobar; C Luis Sibada / Christians Angel; D Kevin Chacón / Bernando Riquelme. Los nombres se editan en Usuarios y la cobertura en Responsabilidades.

## Archivos creados o modificados

- `db/migrations/003_mantenimiento.sql`, `db/migrations/004_turnos_rotativos.sql`.
- API: `modules/mantenimiento` (`atencion.ts`, `loto.ts`, `rutas.ts`), `modules/notificaciones` (servicio con trabajador de alertas y rutas), `modules/activos/turnos.ts`, `core/tiempo-real.ts`, `core/credencial.ts`, `core/rotacion.ts`, `core/semilla.ts`, PIN en `modules/auth`, repuestos y asignación por grupo en `modules/admin`, CLI `vapid.ts` y opción `--estructura` en `seed.ts`.
- Compartido: esquemas de PIN, credencial, atención, finalización, LOTO, política de alertas, push, calendario y turno rotativo.
- Web: `components/Alertas.tsx`, `components/Credencial.tsx`, `lib/push.ts`, `public/sw.js`, páginas `Mantenimiento`, `Atencion` (acciones y diálogos), `Solicitudes` (detalle ampliado), `Loto`, `Notificaciones`, `Turnos`, `admin/PoliticaAlertas`, repuestos, turnos y asignación por grupo en `admin/Maestros`, puesta en marcha en `Produccion`, PIN y push en `MiCuenta`, menú y rutas.
- Pruebas: `test/mantenimiento.test.ts`, `test/turnos.test.ts`; `e2e/recorrido-etapa3.mjs`.

## Base de datos

Tablas nuevas: `solicitud_tramo`, `intervencion`, `solicitud_accion`, `intervencion_archivo`, `repuesto`, `repuesto_usado`, `permiso_loto`, `politica_alerta`, `notificacion`, `notificacion_destinatario`, `suscripcion_push`, `horario_turno`, `rotacion_turno`, `rotacion_dia`, `calendario_cambio`. Funciones: `sigi_responsables`, `sigi_alcance_vigente`, `sigi_calendario`, `sigi_turno_actual`. Disparadores: tramos automáticos con validación de transiciones y motivo en esperas, exigencia de permiso LOTO firmado para "Trabajo en ejecución", inmutabilidad del permiso firmado y de los tramos cerrados.

## Pruebas realizadas

**Automáticas (Vitest contra PostgreSQL 16): 71 de 71 pasan.** `mantenimiento.test.ts` (10): destino de alertas por especialidad y alcance, repetición y escalamiento, rechazo y derivación, flujo completo con tiempos separados y repuestos, protecciones de transición en la base, apoyo y PIN, panel, LOTO completo (aviso al iniciar, sin firma no hay trabajo ni por API ni por SQL, corrección, firma, aviso a ejecutores, retiro), política de alertas y asignación por grupo. `turnos.test.ts` (2): rotación igual al calendario y cambios puntuales.

**Navegador real (Chrome):** etapa 1 (15 de 15), etapa 2 (11 de 11) y etapa 3 (18 de 18), sin errores de consola: el administrador crea una prevencionista, ve el calendario A-D con técnicos y turno vigente, registra y anula un feriado, asigna máquinas por grupo y revisa la política de alertas → la técnica recibe la alerta en pantalla, abre su panel, acepta, va en camino, registra la llegada (se rechaza una clave incorrecta), diagnostica y comienza los bloqueos → la prevencionista recibe la alerta y va en camino → la técnica declara candados y llaves → la prevencionista firma → la técnica recibe el aviso de trabajo autorizado, finaliza con repuesto y retiro de candados y entrega → el operador confirma la puesta en marcha y se cierra la detención → detalle con tiempos, tramos y LOTO completo → PIN y push en Mi cuenta → vista móvil.

## Errores encontrados y corregidos

- La semilla con `--planta` creaba a los técnicos de turno antes que al administrador y dejaba la instalación sin `admin`: ahora el administrador se crea primero.
- `web-push` 4 es solo ESM y no tiene exportación por defecto: el servidor no habría arrancado; se corrigió la importación y se verificó el paquete compilado.
- Los cambios de calendario "nadie trabaja" no se veían en la grilla: ahora se muestran.
- La fecha de última modificación de la política de alertas no se actualizaba.

## Decisiones tomadas

- LOTO obligatorio para todo trabajo: además del caso "espera de bloqueo", cualquier paso a "Trabajo en ejecución" exige permiso firmado y vigente. Se permite cerrar desde diagnóstico sin trabajo (por ejemplo, un problema resuelto con un reinicio).
- Benjamin Escobar se cargó en el turno B (en el mensaje decía A, que ya tenía mecánico). "Bernando" se cargó tal como se escribió.
- Los técnicos de turno se crean sin contraseña conocida: el administrador la restablece.
- Política de alertas inicial (editable): crítica repite cada 30 s y escala a los 2 min; alta 60 s / 5 min; media 60 s / 10 min; baja 2 min / 30 min.

## Limitaciones conocidas

- El push requiere HTTPS y claves VAPID. En este entorno no se pudo probar la entrega real a un teléfono (no hay salida a los servicios push de los navegadores): queda por verificar en la planta.
- El sonido requiere un toque del usuario en el navegador (botón "Activar sonido de alertas").
- Inventario y stock de repuestos: solo catálogo y consumo; el stock queda para una etapa posterior.
- LOTO de la etapa 5: energías, puntos de aislamiento por máquina y bloqueos múltiples por persona.
- Dockerfile sigue sin verificar en este entorno.

## Instrucciones para probar

1. `npm install`, `npm run db:migrate`. Base nueva: `npm run db:seed -- --planta`. Base existente: `npm run db:seed -- --estructura`.
2. Opcional: `npm run vapid` y copiar las claves en `.env` para push.
3. Como administrador: cree una prevencionista (perfil Prevencionista de riesgos) y restablezca la contraseña de un técnico de turno.
4. Operador: notifique una falla eléctrica. Técnico: atienda la alerta y siga el flujo hasta comenzar los bloqueos. Prevencionista: "Voy en camino", luego firme. Técnico: finalice y entregue. Operador: confirme la puesta en marcha.
