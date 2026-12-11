# Etapa 5: Seguridad industrial, prevención y LOTO avanzado

Referencia: SIGI_DOCUMENTO_MAESTRO, secciones 9 (prevención de riesgos), 10 (LOTO) y 11 (permisos de trabajo).

## Parte 1 (versión 0.5.0, 2026-12-11): entregada

| Requisito | Estado | Dónde |
|---|---|---|
| Matrices de riesgo con versiones, aprobadas por prevención | Hecho | Menú Prevención de riesgos; `/api/matrices` |
| Procedimientos de trabajo (secuencia, EPP, PDF, matriz) con versiones | Hecho | `/api/procedimientos` |
| Documentos publicados inmutables, historial de versiones | Hecho | trigger `sigi_documento_versionado` |
| Ejecutores de la carta Gantt ven sus trabajos con aviso, matriz y procedimiento | Hecho | `orden_ejecutor`; detalle de orden "Seguridad del trabajo" |
| Versión aplicada registrada al iniciar el trabajo | Hecho | `orden_trabajo.matriz_aplicada_id`, `procedimiento_aplicado_id` |
| Ficha de energías y puntos de aislamiento por máquina | API hecha; pantalla en parte 2 | `/api/maquinas/:id/seguridad` |
| Indicadores del día y su peso en el mes (pedido adicional) | Hecho | Supervisión → Indicadores |

Pruebas: `apps/api/test/prevencion.test.ts` (4), `supervision.test.ts` (indicadores del día), recorrido `e2e/recorrido-prevencion.mjs`.

## Decisiones de seguridad aprobadas por Luis Sibada (2026-12-11)

1. **Candado personal**: cada trabajador registra su candado personal sobre la caja de bloqueo departamental. El trabajo no se cierra hasta que cada uno declara el retiro de su candado. Aplica también al bloqueo grupal de la carta Gantt (un bloqueo del eléctrico de turno para varios trabajos).
2. **Puntos de aislamiento**: si la máquina tiene ficha, el bloqueo se registra por punto con verificación de energía cero (foto opcional) y prevención lo revisa al firmar. Sin ficha sigue el flujo actual con advertencia. Prevención puede hacer la ficha obligatoria por máquina.
3. **Retiro excepcional de candado**: exige dos aprobaciones de personas distintas (prevencionista y supervisor de la especialidad), motivo, registro del intento de ubicar al trabajador y verificación del área. El software nunca retira un candado por sí solo.
4. **Permisos de trabajo** por tipo configurable, aprobados solo por prevencionistas; cada tipo indica si exige LOTO.

## Parte 2 (versión 0.5.1, 2026-12-11): entregada

| Requisito | Estado | Dónde |
|---|---|---|
| Ficha de energías y puntos en la pantalla de la máquina | Hecho | Máquinas → ficha → "Seguridad: energías y puntos de aislamiento" |
| Bloqueo por punto con energía cero; ficha obligatoria exige todos los puntos | Hecho | `/api/loto/:id/puntos`; trigger `sigi_loto_reglas_candados` |
| Candado personal por trabajador; sin candado no hay firma; sin retiro no hay cierre | Hecho | `loto_candado_personal`; `/api/loto/:id/candados` |
| Retiro excepcional con dos aprobaciones distintas y registro del retiro hecho | Hecho | `loto_retiro_excepcional`; `/api/loto/candados/:id/retiro-excepcional`, `/api/loto/retiros/:id/...` |

Pruebas: `apps/api/test/loto-candados.test.ts`, recorrido `e2e/recorrido-loto-candados.mjs`.

## Parte 3 (versión 0.5.2, 2026-12-11): entregada

| Requisito | Estado | Dónde |
|---|---|---|
| Bloqueos los hacen el eléctrico y el mecánico de turno según la energía de cada punto | Hecho | `/api/loto/:id/puntos`; trigger `loto_punto_bloqueo_especialidad`; `sigi_especialidad_energia` |
| Ejecutores de día piden el bloqueo y ponen su candado personal | Hecho | Orden → "Pedir bloqueo LOTO a técnicos de turno" |
| Candado del supervisor: primero en poner, último en sacar | Hecho | `/api/loto/:id/candado-supervisor`; triggers `sigi_loto_reglas_candados`, `sigi_loto_candado_inmutable` |
| Candado del supervisor obligatorio solo en preventivos; opcional en fallas | Hecho (decisión de Luis "Solo en preventivos") | `permiso_loto.exige_supervisor` + `solicitud_id IS NULL` |
| Bloqueo grupal de la carta Gantt (decisión 1) | Hecho | Programa → "Bloqueo grupal LOTO"; `/api/programas/:id/bloqueos`; `permiso_loto_orden` |
| Cierre del permiso al salir el último candado | Hecho | `cerrarPermisoSiCorresponde` |

Caja departamental (según el documento de prevención de riesgos que indicó Luis): dentro, solo las llaves de los bloqueos de los técnicos de turno; en las argollas, el candado personal de cada persona que trabaja y el candado del supervisor eléctrico o mecánico.

Pruebas: `apps/api/test/loto-candados.test.ts` (3 pruebas), `mantenimiento.test.ts`, `supervision.test.ts`; recorridos `e2e/recorrido-etapa4.mjs` y `e2e/recorrido-loto-candados.mjs`.

## Parte 4 (versión 0.5.3, 2026-12-11): entregada

| Requisito (9.3) | Estado | Dónde |
|---|---|---|
| Crear permisos y asociarlos a solicitudes u órdenes | Hecho | Falla u orden → "Permisos de trabajo"; `POST /api/permisos-trabajo` |
| Tipos configurables (eléctrico, mecánico, caliente, altura, confinado, excavación, otros) | Hecho | Permisos de trabajo → Tipos de permiso; `tipo_permiso_trabajo` |
| Revisar documentación y solicitar correcciones | Hecho | `/api/permisos-trabajo/:id/correccion`, `PUT /api/permisos-trabajo/:id` |
| Autorizar o rechazar, solo prevención, con firma electrónica, fecha, hora y responsable | Hecho | `/autorizar` (clave o PIN), `/rechazar`; trigger `sigi_permiso_trabajo_control` |
| Cerrar permisos | Hecho | `/cerrar` con firma; `/anular` antes de autorizar |
| Sin permiso autorizado y vigente el trabajo no inicia | Hecho | trigger `sigi_exigir_permiso_trabajo` en solicitudes y órdenes |
| Tipos que exigen LOTO | Hecho | se autorizan con el LOTO del trabajo en curso |
| LOTO firmado solo por prevencionistas (decisión de Luis) | Hecho | migración 012 quita `loto.autorizar` a supervisores |

Pruebas: `apps/api/test/permisos-trabajo.test.ts`; recorrido `e2e/recorrido-permisos-trabajo.mjs`.

Con esto la etapa 5 queda completa. Siguiente: etapa 6 (contratistas), que usará estos permisos de trabajo.

Restricciones que se mantienen: SIGI no escribe en PLC; un LOTO nunca queda bloqueado por marcar una casilla; ningún candado personal se retira automáticamente; ninguna autorización de bypass se concede automáticamente.
