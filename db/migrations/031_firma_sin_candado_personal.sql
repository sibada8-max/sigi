-- 0.17.3 · La firma de prevención ya no exige un candado personal (Luis Sibada, 2026-12-19).
-- Para ejecutar el trabajo basta el bloqueo del técnico de turno: sus llaves van dentro de la caja departamental. Los
-- candados personales de quienes ejecutan el trabajo van en las argollas de afuera de la caja y se registran en la sección IV
-- del verificador, pero no son requisito para que prevención firme. Se mantienen: el candado del supervisor en órdenes que lo
-- exigen, el de cada persona contratista (regla del portal) y que nadie retire el bloqueo con candados aún puestos.
CREATE OR REPLACE FUNCTION sigi_loto_reglas_candados() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.terminado_en IS NOT NULL AND OLD.terminado_en IS NULL AND NEW.orden_id IS NULL AND EXISTS (
       SELECT 1 FROM maquina_ficha_loto f JOIN punto_aislamiento pa ON pa.maquina_id = f.maquina_id AND pa.activo
        WHERE f.maquina_id = NEW.maquina_id AND f.obligatoria
          AND NOT EXISTS (SELECT 1 FROM loto_punto_bloqueo b WHERE b.permiso_loto_id = NEW.id AND b.punto_id = pa.id)) THEN
    RAISE EXCEPTION 'La ficha de la máquina es obligatoria: registre el bloqueo de todos los puntos de aislamiento' USING ERRCODE = '23514';
  END IF;
  IF NEW.firmado_en IS NOT NULL AND OLD.firmado_en IS NULL THEN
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
