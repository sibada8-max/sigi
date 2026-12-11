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
| Portal externo con RUT y código del trabajo (QR) | Pendiente | Parte 2 |
| Solicitud de trabajo con matriz y procedimiento (11.1) | Pendiente | Parte 2 |
| Bloqueo LOTO con candado del contratista por RUT (11.2) | Pendiente | Parte 3 |
| Autorización de prevención (11.3) y FINALIZAR TRABAJO (11.4) | Pendiente | Parte 3 |

Permisos: prevención y administración gestionan el registro (`admin.contratistas.gestionar`); los supervisores lo consultan.

Pruebas: `apps/api/test/contratistas.test.ts`, recorrido `e2e/recorrido-contratistas.mjs`.
