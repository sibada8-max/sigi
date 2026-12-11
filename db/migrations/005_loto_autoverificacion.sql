-- =====================================================================
-- SIGI · Migración 005 · LOTO autoverificado cuando no hay prevencionista en planta
-- Decisión de Luis Sibada (2026-12-11): en horas sin prevencionista, el técnico de turno puede
-- registrar el bloqueo y autorizar su propio trabajo. Condiciones:
--   * solo cuando no hay prevencionista activo en la planta: fuera del horario de prevención (lunes a viernes
--     08:30-17:30 por defecto, hora de la planta, editable) o si no existe ningún prevencionista a quien avisar.
--     Dentro del horario la firma del prevencionista sigue siendo obligatoria (sin plazo de espera alternativo);
--   * con candados y llaves en caja ya declarados, motivo obligatorio y re-identificación;
--   * el permiso queda marcado "sin revisión de prevención" y prevención lo revisa después.
-- =====================================================================

CREATE TABLE configuracion_loto (
  id                       boolean PRIMARY KEY DEFAULT true CHECK (id),     -- una sola fila
  autoverificacion_activa  boolean NOT NULL DEFAULT true,
  prevencion_dias          smallint[] NOT NULL DEFAULT '{1,2,3,4,5}',      -- días ISO (1 = lunes ... 7 = domingo)
  prevencion_desde         time NOT NULL DEFAULT '08:30',
  prevencion_hasta         time NOT NULL DEFAULT '17:30',
  actualizado_en           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO configuracion_loto DEFAULT VALUES;
ALTER TABLE configuracion_loto ADD CONSTRAINT configuracion_loto_horario_ck CHECK (prevencion_desde < prevencion_hasta AND prevencion_dias <@ '{1,2,3,4,5,6,7}'::smallint[]);

-- ¿Está prevención en horario ahora mismo en la planta de esta máquina?
CREATE OR REPLACE FUNCTION sigi_prevencion_en_horario(p_maquina uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT extract(isodow FROM l.local)::smallint = ANY (c.prevencion_dias) AND l.local::time >= c.prevencion_desde AND l.local::time < c.prevencion_hasta
    FROM configuracion_loto c,
         (SELECT now() AT TIME ZONE pl.zona_horaria AS local FROM maquina m JOIN area a ON a.id = m.area_id JOIN nave n ON n.id = a.nave_id
            JOIN planta pl ON pl.id = n.planta_id WHERE m.id = p_maquina) l
$$;

ALTER TABLE permiso_loto
  ADD COLUMN modo                    text NOT NULL DEFAULT 'PREVENCION' CHECK (modo IN ('PREVENCION', 'AUTOVERIFICADO')),
  ADD COLUMN prevencionistas_avisados integer,
  ADD COLUMN motivo_autoverificacion text,
  ADD COLUMN revisado_por            uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  ADD COLUMN revisado_en             timestamptz,
  ADD COLUMN revision_resultado      text CHECK (revision_resultado IN ('CONFORME', 'OBSERVADO')),
  ADD COLUMN revision_observaciones  text;

-- La firma por el mismo técnico solo se admite en modo autoverificado y con motivo.
ALTER TABLE permiso_loto DROP CONSTRAINT permiso_loto_firma_distinta_ck;
ALTER TABLE permiso_loto ADD CONSTRAINT permiso_loto_firma_distinta_ck
  CHECK (firmado_por IS NULL OR firmado_por <> iniciado_por OR modo = 'AUTOVERIFICADO');
ALTER TABLE permiso_loto ADD CONSTRAINT permiso_loto_autoverificado_ck
  CHECK (modo <> 'AUTOVERIFICADO' OR (firmado_en IS NOT NULL AND length(trim(coalesce(motivo_autoverificacion, ''))) >= 3));
ALTER TABLE permiso_loto ADD CONSTRAINT permiso_loto_revision_ck
  CHECK ((revisado_en IS NULL) = (revisado_por IS NULL) AND (revisado_en IS NULL) = (revision_resultado IS NULL)
         AND (revisado_en IS NULL OR modo = 'AUTOVERIFICADO'));

-- El modo y el motivo tampoco cambian una vez firmado; la revisión se registra una sola vez.
CREATE OR REPLACE FUNCTION sigi_permiso_loto_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.firmado_en IS NOT NULL AND (NEW.firmado_en IS DISTINCT FROM OLD.firmado_en OR NEW.firmado_por IS DISTINCT FROM OLD.firmado_por
     OR NEW.candados IS DISTINCT FROM OLD.candados OR NEW.terminado_en IS DISTINCT FROM OLD.terminado_en OR NEW.iniciado_en <> OLD.iniciado_en
     OR NEW.modo IS DISTINCT FROM OLD.modo OR NEW.motivo_autoverificacion IS DISTINCT FROM OLD.motivo_autoverificacion) THEN
    RAISE EXCEPTION 'El permiso LOTO firmado no se modifica' USING ERRCODE = '42501';
  END IF;
  IF OLD.revisado_en IS NOT NULL AND (NEW.revisado_en IS DISTINCT FROM OLD.revisado_en OR NEW.revisado_por IS DISTINCT FROM OLD.revisado_por
     OR NEW.revision_resultado IS DISTINCT FROM OLD.revision_resultado OR NEW.revision_observaciones IS DISTINCT FROM OLD.revision_observaciones) THEN
    RAISE EXCEPTION 'La revisión de prevención no se modifica' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE notificacion DROP CONSTRAINT IF EXISTS notificacion_tipo_check;
ALTER TABLE notificacion ADD CONSTRAINT notificacion_tipo_check CHECK (tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SIN_RESPUESTA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO',
  'TECNICO_EN_INTERVENCION', 'REPARACION_FINALIZADA', 'PRODUCCION_REANUDADA', 'SOLICITUD_APOYO', 'SOLICITUD_DERIVADA',
  'SOLICITUD_BLOQUEO', 'BLOQUEOS_TERMINADOS', 'BLOQUEO_RECHAZADO', 'TRABAJO_AUTORIZADO', 'PENDIENTE_PUESTA_EN_MARCHA', 'LOTO_AUTOVERIFICADO'));

CREATE TRIGGER configuracion_loto_auditoria AFTER INSERT OR UPDATE OR DELETE ON configuracion_loto FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
