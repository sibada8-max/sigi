# Exportación de SIGI a SAP PM

SIGI no se conecta a SAP. Genera archivos con los campos estándar de SAP PM para que la planta los revise y los cargue en SAP (a mano, con una plantilla LSMW o con la herramienta de carga que use TI de CMPC). La conexión directa (OData, BAPI o RFC) queda para cuando TI de CMPC entregue autorización y un usuario técnico.

## SIGI con SAP o sin SAP

Es el mismo programa. Cada instalación elige en su `.env` (decisión de Luis Sibada, 2026-12-18):

- `SAP_ACTIVO=true`: SIGI con SAP. Aparecen los campos de códigos SAP en las fichas, el menú "Exportar a SAP" y el botón "Vincular con SAP (IH06)" en Máquinas (ficha).
- `SAP_ACTIVO=false` (o sin definir): SIGI sin SAP. No aparece nada de SAP y la API de SAP no existe (responde 404).

Reinicie SIGI después de cambiarlo. Cambiar de una a otra no borra datos: los códigos SAP ya guardados se conservan y vuelven a verse al activar SAP.

## Vincular las máquinas con SAP desde la IH06

1. En SAP, transacción IH06, exporte a Excel las ubicaciones técnicas del centro (planta 2501).
2. En SIGI: Administración → Máquinas (ficha) → **Vincular con SAP (IH06)** y suba el archivo.
3. SIGI reconoce las ubicaciones de tercer nivel que son máquinas (2501-NV1-410 "HARTMAN 1", 2501-MCO-423 "PLANCHADORA 1", ...) y propone una por máquina según nombre y nave ("Mismo nombre" o "Nombre parecido: revise"). Se puede cambiar cualquiera.
4. Al confirmar se guardan la ubicación técnica, el centro de coste y el grupo de planificación de cada máquina, y el centro (2501) en la planta. Cada vínculo queda en la bitácora (`MAQUINA_VINCULADA_SAP`).

En la planta 2501 el grupo de planificación depende del sector (100 en las naves, 110 en el módulo de conversión), por eso se guarda en la máquina; si la máquina no tiene uno, se usa el de la planta.

## Antes de exportar: códigos SAP (una sola vez)

| Dónde en SIGI | Campo | Campo SAP |
|---|---|---|
| Plantas, naves y áreas → Plantas | Centro SAP, Grupo de planificación, clases de aviso y orden | IWERK / WERKS, INGRP, QMART, AUART |
| Máquinas (ficha) o Vincular con SAP (IH06) | Ubicación técnica, Equipo, Centro de coste, Grupo de planificación | TPLNR, EQUNR, KOSTL, INGRP |
| Departamentos y puestos → Especialidades | Puesto de trabajo SAP | ARBPL / VAPLZ |
| Usuarios | N° de personal SAP | PERNR |
| Repuestos | Material SAP (y la unidad de medida de SAP) | MATNR, MEINS |

Todos son opcionales. Si falta alguno, el archivo se descarga igual y la columna "Falta para cargar en SAP" dice qué completar.

## Hojas del archivo

- **Avisos** (IW21): una fila por falla que pasó a mantenimiento. Clase de aviso de la planta (M1), texto breve de 40 caracteres, prioridad SAP (1 crítica, 2 alta, 3 media, 4 baja), inicio y fin de avería desde la detención, parada (X), duración, y texto largo con diagnóstico, causa y trabajo realizado.
- **Órdenes** (IW31): correctivas (una por falla, con su aviso relacionado), preventivas y programadas o de contratista. Centro de coste de la máquina, fechas extremas, inicio y fin real, trabajo planificado y real en horas, responsable.
- **Notificaciones** (IW41): horas por persona y trabajo, desde la llegada (o aceptación) hasta que terminó o fue reemplazado; en órdenes, cada ejecutor de inicio a término. Notificación final (X) en el trabajo cerrado.
- **Repuestos**: consumo contra la orden (clase de movimiento 261), con material SAP; el almacén (LGORT) queda en blanco para completarlo.
- **Detenciones**: tiempos de máquina detenida con los avisos relacionados.

La columna "Referencia SIGI" une todo: el aviso, su orden, sus horas y sus repuestos llevan el mismo código (SOL-… u OT-…).

## Reglas

- Periodo: avisos y correctivas por fecha de la falla; órdenes por fecha de ejecución (o programada); detenciones por fecha de inicio. Máximo un año.
- "Solo trabajos terminados" (por defecto): solicitudes cerradas (con puesta en marcha), órdenes ejecutadas y detenciones cerradas. Las órdenes anuladas nunca se exportan.
- Solo se exportan las máquinas que el usuario puede ver. Cada descarga queda en la auditoría (evento `EXPORTACION_SAP`).
- Pendiente: ajustar columnas y formato al ejemplo real de lo que CMPC carga hoy en SAP.
