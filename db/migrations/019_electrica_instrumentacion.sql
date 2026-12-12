-- =====================================================================
-- SIGI · Migración 019 · Especialidad "Eléctrica" e "Instrumentación" se unen (v0.8.1)
-- Pedido de Luis (2026-12-11): en la planta los eléctricos (de turno y de horario administrativo)
-- también ven instrumentación, y el cargo se llama eléctrico. Queda una sola especialidad,
-- "Eléctrica e instrumentación" (código ELEC).
-- Trazabilidad: lo histórico NO se reescribe (solicitudes ya cerradas y acciones registradas siguen
-- mostrando Instrumentación). Se pasa a ELEC lo que decide a quién se avisa desde ahora: usuarios,
-- tipos de detención, responsabilidades, planes preventivos y órdenes no terminadas; las solicitudes
-- abiertas que pedían Instrumentación suman Eléctrica para que los eléctricos de turno reciban el aviso.
-- INST queda inactiva (no aparece en las listas) y no se borra.
-- =====================================================================
DO $$
DECLARE
  elec uuid := (SELECT id FROM especialidad WHERE codigo = 'ELEC');
  inst uuid := (SELECT id FROM especialidad WHERE codigo = 'INST');
BEGIN
  IF elec IS NULL THEN RETURN; END IF;
  UPDATE especialidad SET nombre = 'Eléctrica e instrumentación', actualizado_en = now() WHERE id = elec AND nombre = 'Eléctrica';
  IF inst IS NULL THEN RETURN; END IF;
  UPDATE usuario         SET especialidad_id = elec WHERE especialidad_id = inst;
  UPDATE tipo_detencion  SET especialidad_id = elec WHERE especialidad_id = inst;
  UPDATE responsabilidad SET especialidad_id = elec WHERE especialidad_id = inst;
  UPDATE plan_preventivo SET especialidad_id = elec WHERE especialidad_id = inst;
  UPDATE orden_trabajo   SET especialidad_id = elec WHERE especialidad_id = inst AND estado IN ('PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION');
  INSERT INTO solicitud_especialidad (solicitud_id, especialidad_id)
  SELECT se.solicitud_id, elec FROM solicitud_especialidad se JOIN solicitud_mantenimiento s ON s.id = se.solicitud_id
   JOIN estado_solicitud es ON es.codigo = s.estado
   WHERE se.especialidad_id = inst AND NOT es.es_final
  ON CONFLICT DO NOTHING;
  UPDATE especialidad SET activo = false, actualizado_en = now() WHERE id = inst;
END $$;
