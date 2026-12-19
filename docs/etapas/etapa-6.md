# Etapa 6: Portal de contratistas

Referencia: SIGI_DOCUMENTO_MAESTRO, sección 3 (acceso de personal externo) y sección 11 (gestión de contratistas: 11.1 solicitud de trabajo, 11.2 solicitud de bloqueo, 11.3 autorización, 11.4 cierre).

## Decisiones de Luis Sibada (2026-12-11)

1. **Acceso al portal ("Ambos")**: las empresas registradas por la planta entran con el RUT del responsable más un código temporal por trabajo (y su QR) que genera el supervisor. Una empresa nueva puede pedir su registro desde el portal; la planta (administración o prevención) la aprueba antes de que pueda ingresar.
2. **Candado personal del contratista ("Desde el portal con su RUT")**: cada trabajador contratista registra su propio candado personal en el portal identificándose con su RUT.
3. **Criterio de diseño**: el ingreso de la contratista debe ser ágil (datos precargados por el código del trabajo, pocos pasos), pero con énfasis en los procesos de seguridad: matriz, procedimiento, LOTO y autorización de prevención visibles y obligatorios.

## Parte 1 (versión 0.6.0, 2026-12-11): entregada

| Requisito | Estado | Dónde |
|---|---|---|
| Registro de empresas contratistas con RUT validado (módulo 11) | Hecho | Menú Contratistas; `/api/contratistas/empresas` |
| Personal autorizado por empresa, con inducción de seguridad y su vencimiento | Hecho | Ficha de la empresa → Personal autorizado |
| Una persona activa en una sola empresa a la vez | Hecho | API (409 `OTRA_EMPRESA`) e índice único parcial |
| Documentos de la empresa o del trabajador con vencimiento | Hecho | Ficha de la empresa → Documentos |
| Aprobar empresa pendiente, suspender con motivo, reactivar | Hecho | `POST /api/contratistas/empresas/:id/estado` |
| La revisión de trabajos contratistas es una función de seguridad | Hecho | `contratistas.revisar` fuera del perfil administrador (migración 013) |
| Portal externo con RUT y código del trabajo (QR) | Hecho en 0.6.1 | `/externo`; `/api/portal/*` |
| Solicitud de trabajo con matriz y procedimiento (11.1) | Hecho en 0.6.1 | Portal → trabajo |
| Bloqueo LOTO con candado del contratista por RUT (11.2) | Pendiente | Parte 3 |
| Autorización de prevención (11.3) | Hecho en 0.6.1 | Permiso de trabajo del tipo programado |
| Inicio, FINALIZAR TRABAJO, inspección y entrega del área (11.4) | Pendiente | Parte 3 |

Permisos: prevención y administración gestionan el registro (`admin.contratistas.gestionar`). Desde 0.15.0 activan al personal los supervisores de electrocontrol, mecánico y de matricería (`contratistas.personal.habilitar`), no prevención, que autoriza el inicio del trabajo tras verificar los bloqueos.

Pruebas: `apps/api/test/contratistas.test.ts`, recorrido `e2e/recorrido-contratistas.mjs`.

## Parte 2 (versión 0.6.1, 2026-12-11): entregada

Flujo: el supervisor programa el trabajo en Contratistas → Trabajos y entrega al responsable el código (o el QR, que se puede imprimir). El responsable entra al portal desde su teléfono con su RUT y el código; el trabajo viene precargado. Lee con su personal la matriz y el procedimiento, elige quiénes trabajan (solo con inducción vigente), marca los requisitos del permiso, declara la instrucción y envía. Prevención revisa el permiso de trabajo generado y autoriza con su firma, o pide corregir (el portal lo muestra para reenviar).

Diseño: un trabajo de contratista es una orden de trabajo de tipo CONTRATISTA, para que use la misma máquina, matriz, procedimiento, LOTO por técnicos de turno, candado del supervisor y permisos de prevención que el resto de la planta.

Seguridad del acceso: el código no se guarda en claro (Argon2id), vence 12 h después del término previsto, se bloquea con 5 intentos fallidos y la sesión del portal solo sirve bajo `/api/portal` para ese trabajo.

Pruebas: `apps/api/test/portal-contratistas.test.ts`; recorrido `e2e/recorrido-contratistas.mjs`.
