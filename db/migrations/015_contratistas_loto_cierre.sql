-- 0.6.2 · Etapa 6 parte 3: bloqueo LOTO con candado personal del contratista, inicio y FINALIZAR TRABAJO desde el
-- portal, e inspección y recepción del área por la planta (documento maestro 11.2 a 11.4).
--
-- Decisión de Luis Sibada (2026-12-11, "Desde el portal con su RUT"): cada trabajador contratista registra y retira
-- su propio candado personal en el portal identificándose con su RUT. El software nunca lo retira por sí solo; si
-- el trabajador no está, rige el retiro excepcional con dos aprobaciones (decisión 3 de la etapa 5).

-- Candado personal: de un usuario de planta o de un trabajador contratista (uno de los dos). El de supervisor, siempre de planta.
ALTER TABLE loto_candado_personal ALTER COLUMN usuario_id DROP NOT NULL;
ALTER TABLE loto_candado_personal ADD COLUMN trabajador_contratista_id uuid REFERENCES trabajador_contratista(id) ON DELETE RESTRICT;
ALTER TABLE loto_candado_personal ADD CONSTRAINT loto_candado_dueno_ck CHECK (
  (usuario_id IS NOT NULL) <> (trabajador_contratista_id IS NOT NULL) AND (tipo = 'PERSONAL' OR usuario_id IS NOT NULL));
CREATE UNIQUE INDEX loto_candado_contratista_uk ON loto_candado_personal(permiso_loto_id, trabajador_contratista_id)
  WHERE retirado_en IS NULL AND trabajador_contratista_id IS NOT NULL;

CREATE OR REPLACE FUNCTION sigi_loto_candado_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.retirado_en IS NOT NULL OR NEW.usuario_id IS DISTINCT FROM OLD.usuario_id
     OR NEW.trabajador_contratista_id IS DISTINCT FROM OLD.trabajador_contratista_id OR NEW.permiso_loto_id <> OLD.permiso_loto_id
     OR NEW.candado <> OLD.candado OR NEW.colocado_en <> OLD.colocado_en OR NEW.tipo <> OLD.tipo THEN
    RAISE EXCEPTION 'El registro del candado no se puede modificar' USING ERRCODE = '23514';
  END IF;
  -- Último en sacar: el candado del supervisor sale cuando ya no queda ningún candado personal.
  IF NEW.tipo = 'SUPERVISOR' AND NEW.retirado_en IS NOT NULL AND EXISTS (
       SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.permiso_loto_id AND c.tipo = 'PERSONAL' AND c.retirado_en IS NULL) THEN
    RAISE EXCEPTION 'El candado del supervisor es el último en retirarse: aún quedan candados personales en la caja' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- La firma de prevención exige el candado personal de TODO el personal contratista del trabajo.
CREATE OR REPLACE FUNCTION sigi_loto_candados_contratista() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE faltan text;
BEGIN
  IF NEW.firmado_en IS NOT NULL AND OLD.firmado_en IS NULL THEN
    SELECT string_agg(w.nombres || ' ' || w.apellidos, ', ') INTO faltan
      FROM trabajo_contratista t
      JOIN trabajo_contratista_trabajador x ON x.trabajo_id = t.id
      JOIN trabajador_contratista w ON w.id = x.trabajador_id
     WHERE (t.orden_id = NEW.orden_id OR t.orden_id IN (SELECT orden_id FROM permiso_loto_orden WHERE permiso_loto_id = NEW.id))
       AND t.estado NOT IN ('ANULADO', 'CERRADO')
       AND NOT EXISTS (SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.id AND c.trabajador_contratista_id = w.id AND c.retirado_en IS NULL);
    IF faltan IS NOT NULL THEN
      RAISE EXCEPTION 'Falta el candado personal del personal contratista: %', faltan USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_loto_candados_contratista BEFORE UPDATE ON permiso_loto FOR EACH ROW EXECUTE FUNCTION sigi_loto_candados_contratista();

-- Una orden de contratista la inicia y finaliza la empresa desde el portal: sin usuario de planta en iniciada_por / ejecutada_por.
ALTER TABLE orden_trabajo DROP CONSTRAINT orden_inicio_ck;
ALTER TABLE orden_trabajo ADD CONSTRAINT orden_inicio_ck CHECK (iniciada_por IS NULL OR iniciada_en IS NOT NULL);
ALTER TABLE orden_trabajo ADD CONSTRAINT orden_inicio_planta_ck CHECK (tipo = 'CONTRATISTA' OR (iniciada_en IS NULL) = (iniciada_por IS NULL));
ALTER TABLE orden_trabajo DROP CONSTRAINT orden_ejecucion_ck;
ALTER TABLE orden_trabajo ADD CONSTRAINT orden_ejecucion_ck CHECK (estado <> 'EJECUTADA' OR (ejecutada_en IS NOT NULL AND iniciada_en IS NOT NULL
  AND (ejecutada_por IS NOT NULL OR tipo = 'CONTRATISTA') AND length(trim(coalesce(trabajo_realizado, ''))) >= 3));

-- Seguimiento del trabajo de contratista.
ALTER TABLE trabajo_contratista
  ADD COLUMN bloqueo_solicitado_en timestamptz,
  ADD COLUMN iniciado_en           timestamptz,
  ADD COLUMN iniciado_por_trabajador uuid REFERENCES trabajador_contratista(id) ON DELETE RESTRICT,
  ADD COLUMN finalizado_en         timestamptz,
  ADD COLUMN finalizado_por_trabajador uuid REFERENCES trabajador_contratista(id) ON DELETE RESTRICT,
  ADD COLUMN trabajo_realizado     text CHECK (trabajo_realizado IS NULL OR length(trabajo_realizado) <= 4000),
  ADD COLUMN observaciones_cierre_contratista text CHECK (observaciones_cierre_contratista IS NULL OR length(observaciones_cierre_contratista) <= 2000),
  ADD COLUMN area_recibida_por     uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  ADD COLUMN area_recibida_en      timestamptz,
  ADD COLUMN observaciones_recepcion text CHECK (observaciones_recepcion IS NULL OR length(observaciones_recepcion) <= 2000);
ALTER TABLE trabajo_contratista ADD CONSTRAINT trabajo_contratista_finalizado_ck
  CHECK (estado NOT IN ('FINALIZADO', 'CERRADO') OR (finalizado_en IS NOT NULL AND length(trim(coalesce(trabajo_realizado, ''))) >= 3));
ALTER TABLE trabajo_contratista ADD CONSTRAINT trabajo_contratista_cerrado_ck
  CHECK (estado <> 'CERRADO' OR (area_recibida_por IS NOT NULL AND area_recibida_en IS NOT NULL));

-- El trabajo sigue a su orden: cuando la orden pasa a ejecución (por firma LOTO o inicio desde el portal), el trabajo también.
CREATE OR REPLACE FUNCTION sigi_orden_contratista_estado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tipo = 'CONTRATISTA' AND NEW.estado = 'EN_EJECUCION' AND OLD.estado <> 'EN_EJECUCION' THEN
    UPDATE trabajo_contratista SET estado = 'EN_EJECUCION', iniciado_en = coalesce(iniciado_en, NEW.iniciada_en)
     WHERE orden_id = NEW.id AND estado = 'ENVIADO';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orden_contratista_estado AFTER UPDATE OF estado ON orden_trabajo FOR EACH ROW EXECUTE FUNCTION sigi_orden_contratista_estado();

-- Evidencias que sube la contratista desde el portal (fotografías o PDF).
ALTER TABLE archivo ALTER COLUMN subido_por DROP NOT NULL;
ALTER TABLE archivo ADD COLUMN subido_por_contratista uuid REFERENCES trabajador_contratista(id) ON DELETE RESTRICT;
ALTER TABLE archivo ADD CONSTRAINT archivo_autor_ck CHECK ((subido_por IS NOT NULL) <> (subido_por_contratista IS NOT NULL));
CREATE TABLE trabajo_contratista_archivo (
  trabajo_id   uuid NOT NULL REFERENCES trabajo_contratista(id) ON DELETE RESTRICT,
  archivo_id   uuid NOT NULL REFERENCES archivo(id) ON DELETE RESTRICT,
  descripcion  text NOT NULL CHECK (length(trim(descripcion)) BETWEEN 2 AND 200),
  agregado_en  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (trabajo_id, archivo_id)
);
CREATE TRIGGER trabajo_contratista_archivo_auditoria AFTER INSERT OR UPDATE OR DELETE ON trabajo_contratista_archivo FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER trabajo_contratista_archivo_sin_borrado BEFORE DELETE ON trabajo_contratista_archivo FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado();
