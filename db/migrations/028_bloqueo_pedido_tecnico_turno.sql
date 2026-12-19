-- 0.16.0 · Bloqueo pedido al técnico de turno (pedido de Luis Sibada, 2026-12-19).
-- Cuando la contratista (o un ejecutor de día) pide el bloqueo, el técnico eléctrico o mecánico de turno que SOLO bloquea
-- recibe quién lo pide, para qué trabajo y qué equipos bloquear, y registra únicamente los números de candado de su
-- especialidad. Cada especialidad deja aquí su registro; cuando están todas, SIGI declara los bloqueos terminados.
-- Si el técnico de turno además ejecuta el trabajo, sigue el formulario completo (permiso y verificador).
CREATE TABLE loto_bloqueo_especialidad (
  permiso_loto_id uuid NOT NULL REFERENCES permiso_loto(id) ON DELETE RESTRICT,
  especialidad    text NOT NULL CHECK (especialidad IN ('ELEC', 'MEC')),
  usuario_id      uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  candados        text NOT NULL CHECK (length(trim(candados)) BETWEEN 1 AND 300),
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (permiso_loto_id, especialidad)
);
CREATE INDEX loto_bloqueo_especialidad_usuario_ix ON loto_bloqueo_especialidad (usuario_id);

CREATE TRIGGER loto_bloqueo_especialidad_auditoria AFTER INSERT OR UPDATE OR DELETE ON loto_bloqueo_especialidad
  FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER loto_bloqueo_especialidad_sin_borrado BEFORE DELETE ON loto_bloqueo_especialidad
  FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado();

COMMENT ON TABLE loto_bloqueo_especialidad IS
  'Candados que registró el técnico de turno de cada especialidad (eléctrica o mecánica) en un bloqueo pedido por otro (contratista o ejecutor de día).';
