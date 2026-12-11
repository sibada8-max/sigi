-- 0.5.2 · Etapa 5 parte 3 (decisiones de Luis Sibada, 2026-12-11):
-- * Los bloqueos los realizan el eléctrico y el mecánico de turno, según la energía de cada punto:
--   puntos eléctricos → técnico eléctrico; neumáticos, hidráulicos, mecánicos y demás → técnico mecánico.
--   Los ejecutores de día solo piden el bloqueo y ponen su candado personal.
-- * Bloqueo grupal de la carta Gantt: un solo permiso LOTO cubre varias órdenes de la misma máquina;
--   cada ejecutor pone su candado personal en la misma caja.

-- ---------------------------------------------------------------------------------------------- Bloqueo grupal
ALTER TABLE permiso_loto ADD COLUMN grupal boolean NOT NULL DEFAULT false;
ALTER TABLE permiso_loto ADD COLUMN programa_id uuid REFERENCES programa_mantencion(id) ON DELETE RESTRICT;
ALTER TABLE permiso_loto DROP CONSTRAINT permiso_loto_trabajo_ck;
ALTER TABLE permiso_loto ADD CONSTRAINT permiso_loto_trabajo_ck CHECK (
  (grupal AND solicitud_id IS NULL AND orden_id IS NULL) OR (NOT grupal AND num_nonnulls(solicitud_id, orden_id) = 1));
ALTER TABLE permiso_loto ADD CONSTRAINT permiso_loto_grupal_prevencion_ck CHECK (NOT grupal OR modo = 'PREVENCION');

CREATE TABLE permiso_loto_orden (
  permiso_loto_id uuid NOT NULL REFERENCES permiso_loto(id) ON DELETE RESTRICT,
  orden_id        uuid NOT NULL REFERENCES orden_trabajo(id) ON DELETE RESTRICT,
  agregado_por    uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  agregado_en     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (permiso_loto_id, orden_id)
);
CREATE INDEX permiso_loto_orden_orden_idx ON permiso_loto_orden(orden_id);

/** Permiso LOTO vigente de una orden: el propio o el bloqueo grupal que la cubre. */
CREATE OR REPLACE FUNCTION sigi_permiso_activo_orden(p_orden uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT p.id FROM permiso_loto p
   WHERE p.retiro_declarado_en IS NULL
     AND (p.orden_id = p_orden OR EXISTS (SELECT 1 FROM permiso_loto_orden po WHERE po.permiso_loto_id = p.id AND po.orden_id = p_orden))
   LIMIT 1
$$;

-- Una orden se agrega a un bloqueo grupal solo si es de la misma máquina, requiere LOTO, no ha comenzado,
-- no tiene otro permiso vigente y el bloqueo aún no está firmado.
CREATE OR REPLACE FUNCTION sigi_permiso_loto_orden_control() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; o record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Las órdenes de un bloqueo grupal no se quitan ni se cambian' USING ERRCODE = '42501';
  END IF;
  SELECT * FROM permiso_loto WHERE id = NEW.permiso_loto_id INTO p;
  SELECT * FROM orden_trabajo WHERE id = NEW.orden_id INTO o;
  IF NOT p.grupal OR p.firmado_en IS NOT NULL OR p.retiro_declarado_en IS NOT NULL THEN
    RAISE EXCEPTION 'Solo se agregan órdenes a un bloqueo grupal sin firmar' USING ERRCODE = '23514';
  END IF;
  IF o.maquina_id <> p.maquina_id OR NOT o.requiere_loto OR o.estado NOT IN ('PROGRAMADA', 'ESPERA_BLOQUEO') THEN
    RAISE EXCEPTION 'La orden % no se puede cubrir con este bloqueo (otra máquina, sin LOTO o ya comenzó)', o.codigo USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM permiso_loto x WHERE x.retiro_declarado_en IS NULL AND x.id <> p.id
              AND (x.orden_id = o.id OR EXISTS (SELECT 1 FROM permiso_loto_orden y WHERE y.permiso_loto_id = x.id AND y.orden_id = o.id))) THEN
    RAISE EXCEPTION 'La orden % ya tiene un permiso LOTO vigente', o.codigo USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_loto_orden_control BEFORE INSERT OR UPDATE OR DELETE ON permiso_loto_orden FOR EACH ROW EXECUTE FUNCTION sigi_permiso_loto_orden_control();

-- Un permiso propio de la orden no se crea si la orden ya está cubierta por un bloqueo grupal vigente.
CREATE OR REPLACE FUNCTION sigi_permiso_loto_orden_unico() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.orden_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM permiso_loto_orden po JOIN permiso_loto p ON p.id = po.permiso_loto_id
        WHERE po.orden_id = NEW.orden_id AND p.retiro_declarado_en IS NULL) THEN
    RAISE EXCEPTION 'La orden ya está cubierta por un bloqueo grupal vigente' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_loto_orden_unico BEFORE INSERT ON permiso_loto FOR EACH ROW EXECUTE FUNCTION sigi_permiso_loto_orden_unico();

-- La orden que requiere LOTO no pasa a ejecución sin permiso firmado y vigente, propio o grupal.
CREATE OR REPLACE FUNCTION sigi_orden_exigir_loto() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.estado = 'EN_EJECUCION' AND OLD.estado IS DISTINCT FROM NEW.estado AND (NEW.requiere_loto OR sigi_permiso_activo_orden(NEW.id) IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM permiso_loto p WHERE p.id = sigi_permiso_activo_orden(NEW.id) AND p.firmado_en IS NOT NULL) THEN
    RAISE EXCEPTION 'La orden no puede iniciar: falta la firma del permiso LOTO por prevención' USING ERRCODE = '23514';
  END IF;
  IF NEW.requiere_loto IS DISTINCT FROM OLD.requiere_loto AND OLD.estado <> 'PROGRAMADA' THEN
    RAISE EXCEPTION 'No se cambia el requisito LOTO de una orden en curso o cerrada' USING ERRCODE = '42501';
  END IF;
  IF OLD.estado IN ('EJECUTADA', 'INCUMPLIDA', 'ANULADA') AND (NEW.estado IS DISTINCT FROM OLD.estado OR NEW.ejecutada_en IS DISTINCT FROM OLD.ejecutada_en
       OR NEW.trabajo_realizado IS DISTINCT FROM OLD.trabajo_realizado OR NEW.fecha_programada IS DISTINCT FROM OLD.fecha_programada) THEN
    RAISE EXCEPTION 'Una orden cerrada no se modifica' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER permiso_loto_orden_auditoria AFTER INSERT OR UPDATE OR DELETE ON permiso_loto_orden FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- ---------------------------------------------------------------------------------------------- Bloqueo por especialidad
-- Puntos eléctricos: técnico de especialidad ELEC; el resto: MEC (decisión de Luis Sibada).
CREATE OR REPLACE FUNCTION sigi_especialidad_energia(p_energia text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_energia = 'ELECTRICA' THEN 'ELEC' ELSE 'MEC' END
$$;
CREATE OR REPLACE FUNCTION sigi_loto_punto_especialidad() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM punto_aislamiento pa, usuario u JOIN especialidad e ON e.id = u.especialidad_id
        WHERE pa.id = NEW.punto_id AND u.id = NEW.registrado_por AND e.codigo = sigi_especialidad_energia(pa.tipo_energia)) THEN
    RAISE EXCEPTION 'Este punto lo bloquea el técnico de turno de la especialidad que corresponde a su energía' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loto_punto_bloqueo_especialidad BEFORE INSERT OR UPDATE ON loto_punto_bloqueo FOR EACH ROW EXECUTE FUNCTION sigi_loto_punto_especialidad();

-- ---------------------------------------------------------------------------------------------- Candado del supervisor
-- Según el documento de prevención de la planta: en las argollas de la caja departamental van los candados personales
-- de quienes trabajan y el candado del supervisor eléctrico o mecánico; dentro de la caja, solo las llaves de los
-- bloqueos que hicieron los técnicos de turno. El supervisor es el primero en poner (sin su candado no hay firma)
-- y el último en sacar (no retira el suyo mientras quede un candado personal).
INSERT INTO permiso (codigo, modulo, descripcion, etapa) VALUES
  ('loto.candado_supervisor', 'LOTO', 'Poner el candado de supervisor en la caja de bloqueo departamental', 5)
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'loto.candado_supervisor' FROM rol WHERE codigo IN ('SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO') AND es_sistema
ON CONFLICT DO NOTHING;

ALTER TABLE loto_candado_personal ADD COLUMN tipo text NOT NULL DEFAULT 'PERSONAL' CHECK (tipo IN ('PERSONAL', 'SUPERVISOR'));
-- Permisos firmados antes de esta versión no exigen el candado del supervisor (ya están en curso).
ALTER TABLE permiso_loto ADD COLUMN exige_supervisor boolean NOT NULL DEFAULT false;
ALTER TABLE permiso_loto ALTER COLUMN exige_supervisor SET DEFAULT true;

CREATE OR REPLACE FUNCTION sigi_loto_candado_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.retirado_en IS NOT NULL OR NEW.usuario_id <> OLD.usuario_id OR NEW.permiso_loto_id <> OLD.permiso_loto_id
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

CREATE OR REPLACE FUNCTION sigi_loto_reglas_candados() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.terminado_en IS NOT NULL AND OLD.terminado_en IS NULL AND EXISTS (
       SELECT 1 FROM maquina_ficha_loto f JOIN punto_aislamiento pa ON pa.maquina_id = f.maquina_id AND pa.activo
        WHERE f.maquina_id = NEW.maquina_id AND f.obligatoria
          AND NOT EXISTS (SELECT 1 FROM loto_punto_bloqueo b WHERE b.permiso_loto_id = NEW.id AND b.punto_id = pa.id)) THEN
    RAISE EXCEPTION 'La ficha de la máquina es obligatoria: registre el bloqueo de todos los puntos de aislamiento' USING ERRCODE = '23514';
  END IF;
  IF NEW.firmado_en IS NOT NULL AND OLD.firmado_en IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.id AND c.tipo = 'PERSONAL' AND c.retirado_en IS NULL) THEN
      RAISE EXCEPTION 'El permiso no se firma sin al menos un candado personal registrado' USING ERRCODE = '23514';
    END IF;
    -- Primero en poner: en preventivos (órdenes y bloqueo grupal de la carta Gantt) se exige el candado del supervisor.
    -- Decisión de Luis Sibada (2026-12-11, "Solo en preventivos"): en fallas no se exige, de día ni de noche;
    -- si el supervisor igual lo pone, rige "último en sacar".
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
