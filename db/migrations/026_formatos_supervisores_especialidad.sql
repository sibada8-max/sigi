-- =====================================================================
-- SIGI · Migración 026 · Formatos de fabricación para los supervisores de especialidad (v0.13.1)
-- La migración 016 (v0.7.0) dio "produccion.formato.asignar" solo al supervisor de turno y al administrador,
-- aunque el perfil de los supervisores de electrocontrol y mecánico (permisos.ts) también lo incluye.
-- Luis (2026-12-19) pidió igualarlos con el supervisor de matricería, que ya lo tiene.
-- =====================================================================
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'produccion.formato.asignar' FROM rol
 WHERE codigo IN ('SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO', 'SUPERVISOR_MATRICERIA') AND es_sistema
ON CONFLICT DO NOTHING;
