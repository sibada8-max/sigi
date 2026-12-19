-- 0.17.0 · Un bloqueo por trabajo de la carta Gantt, cada uno con su caja departamental (Luis Sibada, 2026-12-19).
-- Los trabajos de una detención no siempre son en la misma zona de la máquina, así que cada trabajo lleva su propio
-- permiso LOTO: lo que indica su procedimiento (tarea tipo) o, si no hay procedimiento con equipos, lo que decide el
-- técnico de turno. Cada permiso usa su propia caja de bloqueo departamental, que el técnico identifica al bloquear
-- para que ejecutores, supervisor y prevención sepan dónde poner su candado.
-- El bloqueo grupal (un permiso para varios trabajos) ya no se crea; los que existan siguen funcionando hasta cerrarse.
ALTER TABLE permiso_loto ADD COLUMN caja_departamental text
  CHECK (caja_departamental IS NULL OR length(btrim(caja_departamental)) BETWEEN 1 AND 100);
COMMENT ON COLUMN permiso_loto.caja_departamental IS 'Caja de bloqueo departamental donde quedan las llaves y los candados de este trabajo (número o ubicación)';

-- Bloqueo solo del entorno del trabajo (Luis Sibada, 2026-12-19): la máquina tiene varias partes (moldeadora, secador,
-- stacker...) con sus propios motores y válvulas; si se trabaja en el stacker no se bloquea la moldeadora. Cada punto de
-- aislamiento indica la parte de la máquina a la que pertenece. En una orden se bloquea lo que dice su procedimiento; si
-- no lo hay, los puntos de la parte que se interviene (obligatorios si prevención marcó la ficha como obligatoria) más lo
-- que decida el técnico de turno. La ficha obligatoria ya no exige la máquina entera en las órdenes (se valida en la API
-- por trabajo); en fallas y en bloqueos grupales antiguos sigue exigiendo todos los puntos.
ALTER TABLE punto_aislamiento ADD COLUMN parte text CHECK (parte IS NULL OR length(btrim(parte)) BETWEEN 2 AND 80);
COMMENT ON COLUMN punto_aislamiento.parte IS 'Parte de la máquina a la que pertenece el punto (p. ej. Moldeadora, Secador, Stacker)';

CREATE OR REPLACE FUNCTION sigi_loto_reglas_candados() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.terminado_en IS NOT NULL AND OLD.terminado_en IS NULL AND NEW.orden_id IS NULL AND EXISTS (
       SELECT 1 FROM maquina_ficha_loto f JOIN punto_aislamiento pa ON pa.maquina_id = f.maquina_id AND pa.activo
        WHERE f.maquina_id = NEW.maquina_id AND f.obligatoria
          AND NOT EXISTS (SELECT 1 FROM loto_punto_bloqueo b WHERE b.permiso_loto_id = NEW.id AND b.punto_id = pa.id)) THEN
    RAISE EXCEPTION 'La ficha de la máquina es obligatoria: registre el bloqueo de todos los puntos de aislamiento' USING ERRCODE = '23514';
  END IF;
  IF NEW.firmado_en IS NOT NULL AND OLD.firmado_en IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.id AND c.tipo = 'PERSONAL' AND c.retirado_en IS NULL) THEN
      RAISE EXCEPTION 'El permiso no se firma sin al menos un candado personal registrado' USING ERRCODE = '23514';
    END IF;
    IF NEW.exige_supervisor AND NEW.solicitud_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.id AND c.tipo = 'SUPERVISOR' AND c.retirado_en IS NULL) THEN
      RAISE EXCEPTION 'El permiso no se firma sin el candado del supervisor eléctrico o mecánico en la caja' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.retiro_declarado_en IS NOT NULL AND OLD.retiro_declarado_en IS NULL
     AND EXISTS (SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.id AND c.retirado_en IS NULL) THEN
    RAISE EXCEPTION 'Quedan candados en la caja: cada persona debe declarar el retiro del suyo' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
