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

## Parte 2 (siguiente)
- Pantalla de ficha de energías y puntos en la ficha de la máquina.
- LOTO por punto con energía cero, candados personales, bloqueo grupal y retiro excepcional (decisiones 1 a 3).
- Permisos de trabajo por tipo (decisión 4).

Restricciones que se mantienen: SIGI no escribe en PLC; un LOTO nunca queda bloqueado por marcar una casilla; ningún candado personal se retira automáticamente; ninguna autorización de bypass se concede automáticamente.
