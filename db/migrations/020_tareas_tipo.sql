-- =====================================================================
-- SIGI · Migración 020 · Tareas tipo cargadas por prevención (v0.9.0)
-- Pedido de Luis Sibada (2026-12-18): al escribir el trabajo que se hará (propio o de una contratista), SIGI debe
-- entregar sola toda la información de seguridad que definió prevención: procedimiento, matriz, equipos y energías
-- a bloquear y los permisos de trabajo requeridos. Una misma tarea puede exigir varios permisos a la vez
-- (por ejemplo LOTO + trabajo en altura + espacio confinado).
--
-- * El procedimiento de trabajo (versionado, publicado por prevención) es la "tarea tipo": suma las energías a
--   bloquear, los puntos de aislamiento de sus máquinas y los tipos de permiso de trabajo que exige. Igual que sus
--   máquinas, todo eso solo se cambia en el borrador y pasa a la versión siguiente.
-- * El trabajo de contratista guarda todos los tipos de permiso que exige (no uno solo). Al enviar desde el portal
--   se solicita un permiso de trabajo por cada tipo; el trabajo no inicia hasta que prevención autoriza todos
--   (regla existente sigi_permiso_trabajo_pendiente, que ya revisa todos los permisos abiertos de la orden).
-- * Los puntos que el procedimiento manda bloquear son obligatorios al declarar terminados los bloqueos (API).
-- =====================================================================

ALTER TABLE procedimiento_trabajo
  ADD COLUMN energias text[] NOT NULL DEFAULT '{}'
    CHECK (energias <@ ARRAY['ELECTRICA', 'NEUMATICA', 'HIDRAULICA', 'MECANICA', 'TERMICA', 'ALMACENADA', 'QUIMICA', 'GRAVITACIONAL', 'OTRA']);

-- Permisos de trabajo que exige la tarea (solo tipos definidos por prevención).
CREATE TABLE procedimiento_tipo_permiso (
  procedimiento_id uuid NOT NULL REFERENCES procedimiento_trabajo(id) ON DELETE RESTRICT,
  tipo_permiso_id  uuid NOT NULL REFERENCES tipo_permiso_trabajo(id) ON DELETE RESTRICT,
  PRIMARY KEY (procedimiento_id, tipo_permiso_id)
);
CREATE INDEX procedimiento_tipo_permiso_tipo_idx ON procedimiento_tipo_permiso(tipo_permiso_id);

-- Puntos de aislamiento que la tarea manda bloquear (de las máquinas del procedimiento).
CREATE TABLE procedimiento_punto (
  procedimiento_id uuid NOT NULL REFERENCES procedimiento_trabajo(id) ON DELETE RESTRICT,
  punto_id         uuid NOT NULL REFERENCES punto_aislamiento(id) ON DELETE RESTRICT,
  PRIMARY KEY (procedimiento_id, punto_id)
);
CREATE INDEX procedimiento_punto_punto_idx ON procedimiento_punto(punto_id);

CREATE OR REPLACE FUNCTION sigi_procedimiento_punto_maquina() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM punto_aislamiento pa JOIN procedimiento_maquina pm ON pm.maquina_id = pa.maquina_id
                  WHERE pa.id = NEW.punto_id AND pm.procedimiento_id = NEW.procedimiento_id) THEN
    RAISE EXCEPTION 'El punto de aislamiento no es de una máquina del procedimiento' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER procedimiento_tipo_permiso_borrador BEFORE INSERT OR UPDATE OR DELETE ON procedimiento_tipo_permiso
  FOR EACH ROW EXECUTE FUNCTION sigi_hija_de_borrador('procedimiento_trabajo', 'procedimiento_id');
CREATE TRIGGER procedimiento_punto_borrador BEFORE INSERT OR UPDATE OR DELETE ON procedimiento_punto
  FOR EACH ROW EXECUTE FUNCTION sigi_hija_de_borrador('procedimiento_trabajo', 'procedimiento_id');
CREATE TRIGGER procedimiento_punto_maquina BEFORE INSERT OR UPDATE ON procedimiento_punto
  FOR EACH ROW EXECUTE FUNCTION sigi_procedimiento_punto_maquina();
CREATE TRIGGER procedimiento_tipo_permiso_auditoria AFTER INSERT OR UPDATE OR DELETE ON procedimiento_tipo_permiso FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER procedimiento_punto_auditoria AFTER INSERT OR UPDATE OR DELETE ON procedimiento_punto FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- Todos los permisos de trabajo que exige un trabajo de contratista (trabajo_contratista.tipo_permiso_id queda como el principal).
CREATE TABLE trabajo_contratista_tipo_permiso (
  trabajo_id      uuid NOT NULL REFERENCES trabajo_contratista(id) ON DELETE RESTRICT,
  tipo_permiso_id uuid NOT NULL REFERENCES tipo_permiso_trabajo(id) ON DELETE RESTRICT,
  -- Origen: PROCEDIMIENTO (lo exige la tarea tipo de prevención) o SUPERVISOR (agregado al programar).
  origen          text NOT NULL DEFAULT 'SUPERVISOR' CHECK (origen IN ('PROCEDIMIENTO', 'SUPERVISOR')),
  permiso_trabajo_id uuid UNIQUE REFERENCES permiso_trabajo(id) ON DELETE RESTRICT,
  PRIMARY KEY (trabajo_id, tipo_permiso_id)
);
CREATE TRIGGER trabajo_contratista_tipo_permiso_auditoria AFTER INSERT OR UPDATE OR DELETE ON trabajo_contratista_tipo_permiso FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- Los trabajos existentes conservan su permiso único.
INSERT INTO trabajo_contratista_tipo_permiso (trabajo_id, tipo_permiso_id, origen, permiso_trabajo_id)
SELECT id, tipo_permiso_id, 'SUPERVISOR', permiso_trabajo_id FROM trabajo_contratista;

-- Tipos de permiso que exige el procedimiento (tarea tipo) de la orden y que aún no tienen un permiso autorizado y vigente.
CREATE OR REPLACE FUNCTION sigi_permisos_tarea_faltantes(p_orden uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(tp.nombre, ', ' ORDER BY tp.nombre)
    FROM orden_trabajo o
    JOIN procedimiento_trabajo pr ON pr.familia_id = o.procedimiento_familia_id AND pr.estado = 'VIGENTE'
    JOIN procedimiento_tipo_permiso x ON x.procedimiento_id = pr.id
    JOIN tipo_permiso_trabajo tp ON tp.id = x.tipo_permiso_id
   WHERE o.id = p_orden
     AND NOT EXISTS (SELECT 1 FROM permiso_trabajo pt WHERE pt.orden_id = o.id AND pt.tipo_id = tp.id
                        AND pt.estado = 'AUTORIZADO' AND pt.autorizado_hasta > clock_timestamp())
$$;

-- Además del permiso abierto sin autorizar (regla 0.5.3), una orden no pasa a ejecución sin todos los permisos que exige su tarea tipo.
CREATE OR REPLACE FUNCTION sigi_exigir_permiso_trabajo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c text; f text;
BEGIN
  IF TG_TABLE_NAME = 'solicitud_mantenimiento' THEN
    IF NEW.estado = 'TRABAJO_EN_EJECUCION' AND OLD.estado IS DISTINCT FROM NEW.estado THEN c := sigi_permiso_trabajo_pendiente(NEW.id, NULL); END IF;
  ELSIF NEW.estado = 'EN_EJECUCION' AND OLD.estado IS DISTINCT FROM NEW.estado THEN
    c := sigi_permiso_trabajo_pendiente(NULL, NEW.id);
    IF c IS NULL THEN f := sigi_permisos_tarea_faltantes(NEW.id); END IF;
  END IF;
  IF c IS NOT NULL THEN
    RAISE EXCEPTION 'El trabajo no puede iniciar: el permiso de trabajo % no está autorizado por prevención o venció', c USING ERRCODE = '23514';
  END IF;
  IF f IS NOT NULL THEN
    RAISE EXCEPTION 'El trabajo no puede iniciar: el procedimiento de prevención exige permiso de trabajo autorizado de %', lower(f) USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
