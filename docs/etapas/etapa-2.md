# Informe de la etapa 2 · Producción y NOTIFICAR FALLA

Fecha: 2026-12-11 · Versión 0.2.0 · Estado: **completada y probada**

Formato según la sección 23 del documento maestro.

## Funcionalidades implementadas

| Requisito del documento maestro | Implementación |
| --- | --- |
| 5.1 Panel del operador con sus máquinas | Pantalla "Producción y fallas": tarjetas por máquina con estado (en producción, detenida, con solicitud, restringida, sin registro), cronómetros y acciones según permisos |
| 5.1 Registro de producción | Inicio y cierre con contador inicial/final (volumen calculado) o volumen manual; turno y fecha de turno los calcula el servidor según la zona horaria de la planta; una sola producción abierta por máquina |
| 5.2 Tipos de detención | Configurables desde Administración: categoría técnica u operacional, especialidad requerida y si generan solicitud (siempre, nunca, opcional). Datos iniciales: falla eléctrica, mecánica, de instrumentación, de automatización, limpieza, falta de personal, falta de materia prima, ajustes operacionales y otros |
| 5.3 Botón NOTIFICAR FALLA | Botón rojo visible en el inicio y en el panel. Registra máquina, tipo, descripción, prioridad, estado de la máquina, fotografía opcional y observaciones. La hora la pone el servidor; código único `FAL-AAAA-NNNNNN` |
| 5.3 / 6 Solicitud automática | Las fallas técnicas crean la solicitud `SOL-AAAA-NNNNNN` en estado "Falla reportada" con su especialidad, visible para mantenimiento y supervisión |
| 5.4 Tiempos de detención | Detención `DET-AAAA-NNNNNN` con rango de tiempo; si dos personas reportan la misma máquina se comparte la detención; los totales usan unión de rangos (sin doble conteo) |
| 6.1 Lista de solicitudes | Orden por prioridad y antigüedad, tiempo de espera en vivo, filtro abiertas/cerradas/todas, detalle con línea de tiempo y fotografía |
| 12. Ficha de la máquina | Historial de fallas, detenciones y registros de producción, y tiempo detenido en 24 h, 7 días y 30 días |
| 16. Trazabilidad | Eventos `PRODUCCION_INICIADA`, `PRODUCCION_CERRADA`, `DETENCION_INICIADA`, `DETENCION_RECATEGORIZADA`, `FALLA_REGISTRADA`, `SOLICITUD_CREADA`, `PRODUCCION_REANUDADA`, `ARCHIVO_SUBIDO`; fallas inmutables |

Decisiones aplicadas (anunciadas al iniciar la etapa):
- Una detención técnica solo se cierra tras la reparación y la puesta en marcha (etapa 3). El operador no puede reanudarla; sí reanuda las operacionales.
- Reportes simultáneos de la misma máquina comparten una sola detención; si una operacional pasa a técnica queda registrado el cambio.

## Corrección de la etapa 1: creación de técnicos

Al probar en el navegador se detectó que el administrador no podía crear técnicos ni prevencionistas: la regla anti-escalada le impedía asignar perfiles con `loto.ejecutar`, `loto.autorizar` o `permiso_trabajo.aprobar`, que él no tiene por separación de funciones. Con las aclaraciones de Luis Sibada (el permiso LOTO es por trabajo y lo firma prevención), se resolvió así:

- El administrador puede asignar a otras personas perfiles que contienen permisos de seguridad, pero nunca a sí mismo.
- Nadie puede modificar sus propios perfiles ni permisos individuales.
- Conceder un permiso de seguridad suelto (fuera de un perfil) sigue sujeto a la regla anti-escalada.
- Tener `loto.ejecutar` en el perfil no autoriza ningún trabajo: cada trabajo requerirá su propio permiso LOTO (etapa 5).

Flujo LOTO confirmado para la etapa 5: el técnico eléctrico o mecánico coloca los candados de bloqueo, deposita las llaves en la caja de bloqueo departamental y entonces se avisa al prevencionista de riesgos, que revisa y firma el permiso LOTO del trabajo. El trabajo no puede iniciarse sin esa firma.

## Archivos creados o modificados

- `db/migrations/002_produccion.sql`.
- API: `modules/produccion` (servicio y rutas), `modules/mantenimiento`, `modules/archivos`; ficha y catálogo en `modules/activos`; tipos de detención en `modules/admin/rutas.ts`; regla de perfiles en `modules/admin/seguridad.ts` y `usuarios.ts`.
- Compartido: esquemas de producción, falla y tipo de detención; permiso `admin.tipos_detencion.gestionar`; lista `PERMISOS_SEGURIDAD`.
- Web: `pages/Produccion.tsx`, `pages/Solicitudes.tsx`, ficha en `pages/Maquinas.tsx`, `TiposDetencion` en `pages/admin/Maestros.tsx`, menú, rutas, inicio y estilos.
- Pruebas: `apps/api/test/produccion.test.ts` y un caso nuevo en `permisos.test.ts`; `e2e/recorrido-etapa2.mjs`.

## Base de datos

Tablas nuevas: `contador_codigo`, `tipo_detencion`, `archivo`, `registro_produccion`, `detencion`, `falla`, `estado_solicitud`, `transicion_estado`, `solicitud_mantenimiento`, `solicitud_especialidad`. Funciones `sigi_siguiente_codigo` y `sigi_segundos_detenido` (unión de rangos con `range_agg`). Restricciones: una detención abierta y un registro abierto por máquina, volumen = contador final − inicial, "detenida" ⇔ con detención, una solicitud por falla, falla de solo inserción con hora del servidor.

## Pruebas realizadas

**Automáticas (Vitest contra PostgreSQL 16): 59 de 59 pasan.** `produccion.test.ts` (20): registros y contadores, alcance del operador, tiempo efectivo, fallas técnicas y operacionales, sin doble conteo, operación restringida, "Otros" opcional, inmutabilidad, validaciones, orden de solicitudes, ficha, fotografía (subida, acceso y rechazo de archivos no imagen) y tipos de detención. `permisos.test.ts` suma el caso de creación de técnicos y prevencionistas sin autoasignación.

**Navegador real (Chrome):** recorrido de la etapa 1 (15 de 15 pasos, sin regresiones) y de la etapa 2 (11 de 11 pasos, sin errores de consola): el administrador crea un técnico y ve los tipos de detención → el operador ve NOTIFICAR FALLA, inicia un registro con contador, notifica una falla eléctrica crítica con fotografía (detención y solicitud automáticas, sin opción de reanudar), registra y reanuda una limpieza, cierra el registro con volumen calculado → ficha con historial → vista móvil → el técnico cambia su clave, ve la solicitud con prioridad y espera, y abre el detalle con línea de tiempo y fotografía.

## Errores encontrados y corregidos

- El administrador no podía crear técnicos (ver sección anterior).
- Los segundos de detención llegaban como texto desde PostgreSQL; se convierten a entero en la consulta.
- La espera de las solicitudes se calcula desde el servidor, no con el reloj del equipo.

## Limitaciones conocidas

- El aviso automático a técnicos (sonido, push, escalamiento) y la atención de la solicitud llegan en la etapa 3; la pantalla lo indica sin simularlo.
- No hay integración con PLC/SCADA: el origen de datos queda como "manual" (`origen_datos` preparado para el futuro).
- Las fotografías se guardan en disco (`DIR_ARCHIVOS`); deben respaldarse junto con la base.
- Dockerfile sigue sin verificar en este entorno.

## Funcionalidades pendientes

Etapa 3: atención de solicitudes por el técnico (aceptar, llegada, diagnóstico, reparación, repuestos), puesta en marcha que cierra la detención técnica, notificaciones y escalamiento. Etapa 5: LOTO por trabajo según el flujo confirmado.

## Instrucciones para probar

1. `npm install`, `npm run db:migrate` (aplica la 002) y, en una base nueva, `npm run db:seed -- --planta`.
2. Como administrador, cree un operador con alcance en la planta y un técnico eléctrico.
3. Ingrese como operador: "Producción y fallas" → Iniciar registro → NOTIFICAR FALLA → Cerrar registro.
4. Ingrese como técnico: "Solicitudes" → abra la solicitud.
