-- =====================================================================
-- SIGI · Migración 021 · Códigos SAP para exportar a SAP PM (v0.10.0)
-- Pedido de Luis (2026-12-18): CMPC lleva el inventario y el mantenimiento oficial en SAP. SIGI exporta
-- avisos, órdenes, horas, repuestos y detenciones en archivos (Excel / CSV) listos para cargar en SAP PM.
-- Decisión de Luis (2026-12-18): los códigos SAP se guardan en SIGI una sola vez (campos opcionales):
--   · planta: centro SAP, grupo de planificación y clases de aviso / orden que usa la planta;
--   · máquina: equipo, ubicación técnica, centro de coste y grupo de planificación SAP (en la planta 2501 el grupo
--     cambia por sector: 100 en las naves, 110 en el módulo de conversión; por eso va en la máquina y no solo en la planta);
--   · especialidad: puesto de trabajo SAP (eléctrico, mecánico...);
--   · usuario: número de personal SAP (para notificar horas);
--   · repuesto: número de material SAP.
-- Las ubicaciones técnicas se pueden vincular en bloque desde la exportación IH06 de SAP (Máquinas → Vincular con SAP).
-- No hay conexión directa con SAP: SIGI no escribe en SAP; solo genera los archivos.
-- =====================================================================

ALTER TABLE planta
  ADD COLUMN sap_centro                 text CHECK (sap_centro ~ '^[A-Za-z0-9]{1,4}$'),
  ADD COLUMN sap_grupo_planificacion    text CHECK (sap_grupo_planificacion ~ '^[A-Za-z0-9]{1,3}$'),
  ADD COLUMN sap_clase_aviso_falla      text NOT NULL DEFAULT 'M1' CHECK (sap_clase_aviso_falla ~ '^[A-Za-z0-9]{1,2}$'),
  ADD COLUMN sap_clase_orden_correctiva text NOT NULL DEFAULT 'PM01' CHECK (sap_clase_orden_correctiva ~ '^[A-Za-z0-9]{1,4}$'),
  ADD COLUMN sap_clase_orden_preventiva text NOT NULL DEFAULT 'PM02' CHECK (sap_clase_orden_preventiva ~ '^[A-Za-z0-9]{1,4}$'),
  ADD COLUMN sap_clase_orden_programada text NOT NULL DEFAULT 'PM03' CHECK (sap_clase_orden_programada ~ '^[A-Za-z0-9]{1,4}$');

ALTER TABLE maquina
  ADD COLUMN sap_equipo            text CHECK (sap_equipo ~ '^[A-Za-z0-9._-]{1,18}$'),
  ADD COLUMN sap_ubicacion_tecnica text CHECK (sap_ubicacion_tecnica ~ '^[A-Za-z0-9._/-]{1,40}$'),
  ADD COLUMN sap_centro_coste text CHECK (sap_centro_coste ~ '^[A-Za-z0-9]{1,10}$'),
  ADD COLUMN sap_grupo_planificacion text CHECK (sap_grupo_planificacion ~ '^[A-Za-z0-9]{1,3}$');

ALTER TABLE especialidad
  ADD COLUMN sap_puesto_trabajo text CHECK (sap_puesto_trabajo ~ '^[A-Za-z0-9._-]{1,8}$');

ALTER TABLE usuario
  ADD COLUMN sap_numero_personal text CHECK (sap_numero_personal ~ '^[0-9]{1,8}$');

ALTER TABLE repuesto
  ADD COLUMN sap_material text CHECK (sap_material ~ '^[A-Za-z0-9._-]{1,40}$');

-- La exportación queda en manos de quienes ya podían exportar reportes (supervisores de especialidad, gerente, administrador).
-- El permiso existía desde la etapa 1 en el catálogo (etapa 7); desde ahora tiene función.
UPDATE permiso SET descripcion = 'Exportar reportes a Excel y PDF, y los archivos para cargar en SAP PM', etapa = 4
 WHERE codigo = 'reportes.exportar';
