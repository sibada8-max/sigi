# Informe de la etapa 4 · Supervisión, asignación, mantenimiento preventivo e indicadores

Fecha: 2026-12-11 · Versión 0.4.0 · Estado: **completada y probada**

Formato según la sección 23 del documento maestro. Alcance del documento maestro para la etapa 4: panel de supervisores, asignaciones, indicadores y seguimiento de tareas.

## Funcionalidades implementadas

| Requisito del documento maestro | Implementación |
| --- | --- |
| 7 Panel de supervisores | "Supervisión → Panel de planta": turno vigente, máquinas detenidas (con tiempo detenida hoy), fallas activas, solicitudes sin técnico, asignadas y en ejecución (espera de técnico, responsable, estado LOTO), técnicos (disponible, ocupado con su trabajo actual, fuera de turno), detenciones activas, actividades programadas del día y tarjetas de máquinas. Tiempo real por WebSocket |
| 8 Asignaciones | El supervisor asigna el técnico responsable desde la solicitud o el panel, eligiendo entre los técnicos con alcance sobre la máquina. Reasignación con motivo obligatorio mientras el responsable no llega; la intervención anterior queda reemplazada (quién, cuándo, motivo). Cambio de prioridad con motivo. El técnico asignado recibe una alerta que debe reconocer y puede "Iniciar reparación (estoy en la máquina)" |
| 8 Seguimiento de tareas / agenda | "Preventivo y órdenes → Agenda": semana con órdenes por día, atrasadas siempre visibles, filtros por especialidad, turno y "solo mías"; órdenes manuales programadas |
| 13 Mantenimiento preventivo | Planes por calendario (diaria, semanal, mensual, trimestral, semestral, anual, con intervalo) o por horómetro y ciclos; procedimiento adjunto; responsable y especialidad; aviso anticipado. SIGI genera la orden en su fecha (o al alcanzar la lectura), avisa "próxima" y "atrasada" una sola vez cada una y genera la siguiente al ejecutar. Reprogramar una orden atrasada deja registrado el incumplimiento |
| 13 Ejecución de la orden | Iniciar, "Trabajo finalizado" con contraseña o PIN, trabajo realizado, observaciones, repuestos, lectura del contador y declaración de retiro de candados |
| 8 / 9 LOTO en preventivos | Toda orden que interviene el equipo exige el flujo LOTO completo con firma del prevencionista. Sin autoverificación (restricción de base de datos `permiso_loto_orden_prevencion_ck`). Disparador: ninguna orden pasa a ejecución sin permiso firmado vigente |
| 14 Notificaciones | Nuevos avisos: orden asignada, preventivo próximo, preventivo atrasado (alerta que se repite hasta reconocerse o hasta que la orden avance), orden ejecutada (a supervisores), solicitud asignada y cambio de prioridad |
| 16 / 17 Indicadores | "Supervisión → Indicadores" por rango de fechas, nave, especialidad y técnico: solicitudes recibidas y cerradas, tiempos promedio de respuesta y reparación, detalle por técnico, por máquina y por especialidad; cumplimiento preventivo general y por técnico |
| Carta Gantt de los supervisores | "Programas de mantención": detención programada con fecha, PDF de la carta Gantt, lista "Solicitar a producción" y trabajos con equipo, ejecutores, horario (hora inicio y fin) y LOTO. Cada trabajo es una orden de trabajo real con su flujo completo |

## Decisiones de Luis Sibada aplicadas en esta etapa

- **Solo los técnicos aceptan solicitudes.** Se quitó `solicitud.atender` al perfil Administrador (migración 007 y definición del perfil). El administrador sigue creando técnicos.
- **Preventivos con LOTO completo.** Los preventivos se hacen en horario administrativo, por lo que siempre exigen la firma de prevención; la autoverificación de 0.3.2 aplica solo a fallas fuera del horario de prevención.
- **Carta Gantt.** Hoy la carta existe solo en PDF. En esta etapa el supervisor registra el programa, adjunta el PDF y carga los trabajos. Queda planificado un importador que lea el PDF y proponga los trabajos para que el supervisor los revise y confirme antes de crearlos (nunca se crean órdenes sin confirmación).

## Técnicos de horario administrativo (0.4.1)

Pedido de Luis Sibada: los técnicos eléctricos y mecánicos que solo trabajan en horario administrativo (preventivo y apoyo) tienen usuario con los perfiles "Técnico eléctrico (horario administrativo)" y "Técnico mecánico (horario administrativo)". Ejecutan órdenes de trabajo con LOTO completo y ven fallas, llamados y bloqueos activos, pero no reciben alertas de falla ni pueden aceptar o tomar solicitudes. Para esto se separó el permiso `orden.ejecutar` de `solicitud.atender` y se agregó `loto.ver` (consulta de bloqueos). Migración `008_tecnico_administrativo.sql`.

## Importar la carta Gantt (0.4.2)

"Programas de mantención → Importar carta Gantt (PDF)": SIGI lee el PDF de la carta y propone el programa (título, fecha, lo que se pide a producción) y un trabajo por línea con equipo, ejecutores, horas, máquina y responsable sugeridos. El supervisor revisa y confirma; nada se crea antes. Las líneas de bloqueo del eléctrico de turno quedan anotadas en cada orden del equipo, que exige su propio LOTO. Probado con la carta real "DETENCION H2-H3": 28 líneas leídas, 22 trabajos propuestos, técnicos de turno reconocidos por apellido.

## Archivos creados o modificados

- `db/migrations/007_supervision.sql`.
- API: `modules/supervision/rutas.ts` (panel, indicadores, candidatos, asignar, prioridad), `modules/preventivo/servicio.ts` (generación de órdenes y avisos con bloqueo de exclusión) y `rutas.ts` (planes, lecturas, órdenes, LOTO de órdenes, programas), `modules/mantenimiento` (iniciar reparación, tareas programadas en el panel del técnico, bandeja LOTO con órdenes), `modules/notificaciones` (avisos de órdenes), `modules/archivos` (PDF y Excel), `modules/activos/consultas.ts`, `app.ts` (trabajador de preventivo).
- Compartido: esquemas de asignación, prioridad, plan, orden, programa, lectura y cierre; perfil Administrador sin `solicitud.atender`.
- Web: páginas `Supervision`, `Preventivo`, `Ordenes` (detalle y diálogos), cambios en `Atencion`, `Mantenimiento`, `Loto`, `Notificaciones`, `Produccion`, `components/Alertas`, menú y rutas.
- Pruebas: `test/supervision.test.ts`; `e2e/recorrido-etapa4.mjs`; `e2e/recorrido-tomar-solicitud.mjs` actualizado.

## Base de datos

Tablas nuevas: `maquina_lectura` (lecturas que nunca disminuyen), `plan_preventivo`, `orden_trabajo`, `orden_repuesto`, `programa_mantencion`. Cambios: `intervencion.asignada_por`; `permiso_loto` ahora pertenece a una solicitud **o** a una orden (exactamente una); `notificacion.orden_id` y nuevos tipos. Funciones: `sigi_hoy_maquina`, `sigi_avanzar_fecha`, `sigi_zona_maquina`. Disparadores: exigencia de LOTO firmado para ejecutar una orden, `requiere_loto` inmutable una vez iniciada, órdenes cerradas inmutables, auditoría y prohibición de borrado en las tablas nuevas.

## Pruebas realizadas

**Automáticas (Vitest contra PostgreSQL 16): 91 de 91 pasan** (incluye la prueba del técnico de horario administrativo). `supervision.test.ts` (8): panel y permisos; asignar, reasignar con motivo e iniciar; cambio de prioridad; el administrador no puede aceptar (403); preventivo con LOTO (sin firma no inicia ni por API ni por SQL, firma de prevención, el técnico ejecutor no puede firmar, ejecución con clave, siguiente orden generada); orden sin LOTO, reprogramación de orden atrasada con incumplimiento, avisos próximos y atrasados e indicadores; plan por horas; programa de mantención con PDF adjunto visible para el técnico y no para el operador.

**Navegador real (Chrome), sin errores de consola:** etapas 1, 2 y 3, LOTO autoverificado, toma de solicitud (el supervisor asigna a un técnico que no llega y otro técnico la toma con motivo) y etapa 4 (9 de 9, incluida la técnica de horario administrativo): panel de planta → plan preventivo mensual con PDF y LOTO → orden generada en la agenda → programa "Detención H2-H3" con carta Gantt y un trabajo → la técnica comienza y declara bloqueos (no puede iniciar sin firma) → la prevencionista firma desde su bandeja → la técnica finaliza con PIN y se genera la orden del mes siguiente → indicadores.

## Errores encontrados y corregidos

- El detalle de la orden fallaba al cruzar identificadores de eventos (texto) con permisos (uuid).
- Al quitar `solicitud.atender` al administrador, la regla anti-escalada le impedía crear técnicos: se definió el conjunto de permisos de función separada que puede otorgar a otros perfiles sin tenerlos.
- La prevencionista no podía abrir la orden para firmar: se agregó el permiso `loto.autorizar` al detalle de órdenes.
- El bloqueo de exclusión de los trabajadores de alertas y preventivo podía quedar en otra conexión del pool.
- El panel de producción decía "espera de mantenimiento" cuando la máquina ya estaba entregada y solo faltaba la puesta en marcha.

## Limitaciones conocidas

- Importador de la carta Gantt: listo para PDF con texto (0.4.2). Excel queda para cuando exista el archivo original; un PDF escaneado no se puede leer.
- Bloqueo grupal (un bloqueo del eléctrico de turno que cubre varios trabajos, con candado personal de cada ejecutor): se definirá en la etapa 5 (LOTO).
- MTTR, MTBF y disponibilidad por máquina: etapa 7 (indicadores avanzados); en esta etapa se entregan tiempos promedio y cumplimiento.
- Lecturas de horómetro desde PLC o SCADA: la tabla ya distingue el origen, pero la integración real queda para su etapa (sin integraciones ficticias).
- Push a teléfonos sigue requiriendo HTTPS.

## Instrucciones para probar

1. `git pull`, `npm install`, `npm run build`, `npm run db:migrate` (aplica la 007 y la 008) y reiniciar SIGI.
   Para un técnico de horario administrativo: Usuarios → nuevo usuario con el perfil "Técnico eléctrico (horario administrativo)" o "mecánico", su especialidad y alcance en la planta.
2. Como administrador: cree un supervisor (perfil Supervisor eléctrico o mecánico, con especialidad) y asígnelo en Responsabilidades.
3. Supervisor: "Supervisión" para el panel; desde una solicitud nueva, "Asignar técnico (supervisión)".
4. Supervisor: "Preventivo y órdenes → Planes preventivos → Nuevo plan" con primera ejecución hoy; la orden aparece en la agenda y en el panel del técnico.
5. Técnico: abra la orden, "Comenzar bloqueos LOTO", "Terminé los bloqueos". Prevencionista: "Permisos LOTO → Revisar y firmar". Técnico: "Trabajo finalizado" con su clave o PIN.
6. Supervisor: "Programas de mantención → Nuevo programa" con el PDF de la carta Gantt y "Agregar trabajo" por cada línea.
