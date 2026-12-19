-- =====================================================================
-- 023 · Llenado automático de permisos de trabajo (v0.12.0, pedido de Luis 2026-12-19)
-- Prevención deja marcadas UNA vez, en cada tarea tipo, las medidas de control que no aplican (N/A) para cada permiso
-- que exige. Al solicitar el permiso desde la orden, SIGI las trae marcadas en N/A; el solicitante confirma el resto
-- con "Confirmar todas SÍ" y su firma. Solo se aceptan textos que existan en las medidas del tipo (lo valida la API).
-- =====================================================================

ALTER TABLE procedimiento_tipo_permiso ADD COLUMN requisitos_na text[] NOT NULL DEFAULT '{}';
