-- =====================================================================
-- SIGI · Migración 006 · Toma de una solicitud por otro técnico
-- Si el técnico responsable aceptó pero aún no llega a la máquina, otro técnico (por ejemplo, el de turno)
-- puede tomar la solicitud con motivo. La intervención anterior no se borra: queda marcada como reemplazada.
-- =====================================================================
ALTER TABLE intervencion
  ADD COLUMN reemplazada_en  timestamptz,
  ADD COLUMN reemplazada_por uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  ADD COLUMN motivo_reemplazo text,
  ADD CONSTRAINT intervencion_reemplazo_ck CHECK ((reemplazada_en IS NULL) = (reemplazada_por IS NULL)
    AND (reemplazada_en IS NULL OR (llegada_en IS NULL AND finalizada_en IS NULL AND length(trim(coalesce(motivo_reemplazo, ''))) >= 3)));

DROP INDEX intervencion_principal_uk;
CREATE UNIQUE INDEX intervencion_principal_uk ON intervencion(solicitud_id) WHERE rol = 'PRINCIPAL' AND reemplazada_en IS NULL;

-- Un técnico reemplazado puede volver a tomar la solicitud más adelante: la unicidad aplica solo a intervenciones vigentes.
ALTER TABLE intervencion DROP CONSTRAINT intervencion_tecnico_uk;
CREATE UNIQUE INDEX intervencion_tecnico_uk ON intervencion(solicitud_id, tecnico_id) WHERE reemplazada_en IS NULL;
