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

-- ---------------------------------------------------------------------
-- Unidad de velocidad por máquina (Luis, 2026-12-19): en las TPM la producción se mide en ciclos por minuto (CPM),
-- no en golpes por minuto. El cálculo es el mismo (velocidad × minutos en marcha × bandejas por golpe o ciclo);
-- cambia cómo se nombra en pantalla. Las TPM quedan en CICLOS; activar su producción por velocidad y sus
-- bandejas por ciclo se configura en Administración → Máquinas.
-- ---------------------------------------------------------------------
ALTER TABLE maquina ADD COLUMN unidad_velocidad text NOT NULL DEFAULT 'GOLPES' CHECK (unidad_velocidad IN ('GOLPES', 'CICLOS'));
UPDATE maquina SET unidad_velocidad = 'CICLOS'
 WHERE lower(regexp_replace(nombre, '[\s_-]+', '', 'g')) IN ('tpm1', 'tpm2')
    OR lower(regexp_replace(codigo, '[\s_-]+', '', 'g')) IN ('tpm1', 'tpm2');

-- ---------------------------------------------------------------------
-- Orden de las naves en pantalla (panel de producción agrupado por nave, pedido de Luis 2026-12-19).
-- Las "Nave N" primero según su número; el resto (Módulo de conversión) después. Editable en Administración.
-- ---------------------------------------------------------------------
ALTER TABLE nave ADD COLUMN orden integer NOT NULL DEFAULT 100 CHECK (orden BETWEEN 0 AND 9999);
UPDATE nave SET orden = CASE WHEN nombre ~* '^nave\s*\d+' THEN (substring(nombre FROM '\d+'))::int * 10 ELSE 100 END;
