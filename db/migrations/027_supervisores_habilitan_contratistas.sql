-- 0.15.0 · Los supervisores de electrocontrol, mecánico y de matricería activan al personal contratista
-- (decisión de Luis Sibada, 2026-12-19). Prevención ya no lo activa: sigue gestionando las empresas y autorizando el
-- inicio del trabajo después de verificar los bloqueos. El administrador conserva la función como respaldo.
-- En una base nueva el permiso lo carga la semilla.
INSERT INTO permiso (codigo, modulo, descripcion, etapa) VALUES
  ('contratistas.personal.habilitar', 'Contratistas', 'Registrar y activar al personal de empresas contratistas', 6)
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'contratistas.personal.habilitar' FROM rol
 WHERE es_sistema AND codigo IN ('ADMIN', 'SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO', 'SUPERVISOR_MATRICERIA')
ON CONFLICT DO NOTHING;
