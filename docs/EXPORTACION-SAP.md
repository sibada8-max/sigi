# Exportación de SIGI a SAP PM

SIGI no se conecta a SAP. Genera archivos con los campos estándar de SAP PM para que la planta los revise y los cargue en SAP (a mano, con una plantilla LSMW o con la herramienta de carga que use TI de CMPC). La conexión directa (OData, BAPI o RFC) queda para cuando TI de CMPC entregue autorización y un usuario técnico.

## Antes de exportar: códigos SAP (una sola vez)

| Dónde en SIGI | Campo | Campo SAP |
|---|---|---|
| Plantas, naves y áreas → Plantas | Centro SAP, Grupo de planificación, clases de aviso y orden | IWERK / WERKS, INGRP, QMART, AUART |
| Máquinas (ficha) | Equipo SAP y/o Ubicación técnica SAP | EQUNR, TPLNR |
| Departamentos y puestos → Especialidades | Puesto de trabajo SAP | ARBPL / VAPLZ |
| Usuarios | N° de personal SAP | PERNR |
| Repuestos | Material SAP (y la unidad de medida de SAP) | MATNR, MEINS |

Todos son opcionales. Si falta alguno, el archivo se descarga igual y la columna "Falta para cargar en SAP" dice qué completar.

## Hojas del archivo

- **Avisos** (IW21): una fila por falla que pasó a mantenimiento. Clase de aviso de la planta (M1), texto breve de 40 caracteres, prioridad SAP (1 crítica, 2 alta, 3 media, 4 baja), inicio y fin de avería desde la detención, parada (X), duración, y texto largo con diagnóstico, causa y trabajo realizado.
- **Órdenes** (IW31): correctivas (una por falla, con su aviso relacionado), preventivas y programadas o de contratista. Fechas extremas, inicio y fin real, trabajo planificado y real en horas, responsable.
- **Notificaciones** (IW41): horas por persona y trabajo, desde la llegada (o aceptación) hasta que terminó o fue reemplazado; en órdenes, cada ejecutor de inicio a término. Notificación final (X) en el trabajo cerrado.
- **Repuestos**: consumo contra la orden (clase de movimiento 261), con material SAP; el almacén (LGORT) queda en blanco para completarlo.
- **Detenciones**: tiempos de máquina detenida con los avisos relacionados.

La columna "Referencia SIGI" une todo: el aviso, su orden, sus horas y sus repuestos llevan el mismo código (SOL-… u OT-…).

## Reglas

- Periodo: avisos y correctivas por fecha de la falla; órdenes por fecha de ejecución (o programada); detenciones por fecha de inicio. Máximo un año.
- "Solo trabajos terminados" (por defecto): solicitudes cerradas (con puesta en marcha), órdenes ejecutadas y detenciones cerradas. Las órdenes anuladas nunca se exportan.
- Solo se exportan las máquinas que el usuario puede ver. Cada descarga queda en la auditoría (evento `EXPORTACION_SAP`).
- Pendiente: ajustar columnas y formato al ejemplo real de lo que CMPC carga hoy en SAP.
