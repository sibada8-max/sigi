-- 0.6.1 · Etapa 6 parte 2: trabajos de contratistas y acceso al portal externo (documento maestro 3 y 11.1).
--
-- Decisión de Luis Sibada (2026-12-11, "Ambos"): la empresa registrada entra con el RUT de su responsable más un
-- código temporal por trabajo (con QR) que genera el supervisor; una empresa nueva pide su registro desde el portal
-- y la planta la aprueba. Ingreso ágil (datos precargados por el código) con los pasos de seguridad obligatorios.
--
-- Un trabajo de contratista es una orden de trabajo de la planta (tipo CONTRATISTA): comparte la máquina, la matriz,
-- el procedimiento, el LOTO por técnicos de turno, el candado del supervisor y los permisos de trabajo de prevención.

ALTER TABLE orden_trabajo DROP CONSTRAINT orden_trabajo_tipo_check;
ALTER TABLE orden_trabajo ADD CONSTRAINT orden_trabajo_tipo_check CHECK (tipo IN ('PREVENTIVA', 'PROGRAMADA', 'CONTRATISTA'));

CREATE TABLE trabajo_contratista (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo                text NOT NULL UNIQUE,
  orden_id              uuid NOT NULL UNIQUE REFERENCES orden_trabajo(id) ON DELETE RESTRICT,
  empresa_id            uuid NOT NULL REFERENCES empresa_contratista(id) ON DELETE RESTRICT,
  responsable_id        uuid NOT NULL REFERENCES trabajador_contratista(id) ON DELETE RESTRICT,
  tipo_permiso_id       uuid NOT NULL REFERENCES tipo_permiso_trabajo(id) ON DELETE RESTRICT,
  ubicacion             text CHECK (ubicacion IS NULL OR length(ubicacion) <= 300),
  inicio_previsto       timestamptz NOT NULL,
  fin_previsto          timestamptz NOT NULL,
  estado                text NOT NULL DEFAULT 'PROGRAMADO'
                        CHECK (estado IN ('PROGRAMADO', 'ENVIADO', 'EN_EJECUCION', 'FINALIZADO', 'CERRADO', 'ANULADO')),
  -- Código de acceso temporal: solo se guarda su hash (token_hash); se muestra una vez al supervisor (y en el QR).
  token_hash            text NOT NULL,      -- Argon2id del código; el disparador de auditoría omite token_hash
  acceso_vence_en       timestamptz NOT NULL,
  acceso_generado_por   uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  acceso_generado_en    timestamptz NOT NULL DEFAULT clock_timestamp(),
  acceso_intentos       integer NOT NULL DEFAULT 0,
  acceso_bloqueado_hasta timestamptz,
  -- Envío desde el portal (11.1): el responsable declara que su personal conoce la matriz y el procedimiento.
  enviado_en            timestamptz,
  instruccion_declarada boolean NOT NULL DEFAULT false,
  observaciones_contratista text CHECK (observaciones_contratista IS NULL OR length(observaciones_contratista) <= 2000),
  permiso_trabajo_id    uuid REFERENCES permiso_trabajo(id) ON DELETE RESTRICT,
  motivo_anulacion      text,
  creado_por            uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en             timestamptz NOT NULL DEFAULT now(),
  actualizado_en        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trabajo_contratista_fechas_ck CHECK (fin_previsto > inicio_previsto),
  CONSTRAINT trabajo_contratista_envio_ck CHECK ((estado = 'PROGRAMADO' OR estado = 'ANULADO') OR (enviado_en IS NOT NULL AND instruccion_declarada AND permiso_trabajo_id IS NOT NULL))
);
CREATE INDEX trabajo_contratista_empresa_idx ON trabajo_contratista(empresa_id);

-- Personal que trabaja (cada uno identificado por RUT; su candado personal lo registra él mismo desde el portal).
CREATE TABLE trabajo_contratista_trabajador (
  trabajo_id     uuid NOT NULL REFERENCES trabajo_contratista(id) ON DELETE RESTRICT,
  trabajador_id  uuid NOT NULL REFERENCES trabajador_contratista(id) ON DELETE RESTRICT,
  agregado_en    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (trabajo_id, trabajador_id)
);

-- El personal debe ser de la empresa del trabajo, estar activo y con la inducción de seguridad vigente.
CREATE OR REPLACE FUNCTION sigi_trabajo_contratista_personal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t record;
BEGIN
  SELECT x.empresa_id, x.inicio_previsto INTO STRICT t FROM trabajo_contratista x WHERE x.id = NEW.trabajo_id;
  IF NOT EXISTS (SELECT 1 FROM trabajador_contratista w WHERE w.id = NEW.trabajador_id AND w.empresa_id = t.empresa_id AND w.activo
                    AND w.induccion_vigente_hasta IS NOT NULL AND w.induccion_vigente_hasta >= (t.inicio_previsto AT TIME ZONE 'America/Santiago')::date) THEN
    RAISE EXCEPTION 'El trabajador no es de la empresa, no está activo o no tiene la inducción de seguridad vigente' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trabajo_contratista_personal BEFORE INSERT ON trabajo_contratista_trabajador FOR EACH ROW EXECUTE FUNCTION sigi_trabajo_contratista_personal();

-- Sesión del portal externo: ligada a un trabajo y a la persona responsable; no da acceso a la aplicación interna.
CREATE TABLE sesion_contratista (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trabajo_id     uuid NOT NULL REFERENCES trabajo_contratista(id) ON DELETE RESTRICT,
  trabajador_id  uuid NOT NULL REFERENCES trabajador_contratista(id) ON DELETE RESTRICT,
  token_hash     text NOT NULL UNIQUE,
  expira_en      timestamptz NOT NULL,
  revocada_en    timestamptz,
  ip             text,
  user_agent     text,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

-- Avisos ligados al trabajo de contratista.
ALTER TABLE notificacion ADD COLUMN trabajo_contratista_id uuid REFERENCES trabajo_contratista(id) ON DELETE RESTRICT;
ALTER TABLE notificacion DROP CONSTRAINT notificacion_tipo_check;
ALTER TABLE notificacion ADD CONSTRAINT notificacion_tipo_check CHECK (tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SIN_RESPUESTA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO',
  'TECNICO_EN_INTERVENCION', 'REPARACION_FINALIZADA', 'PRODUCCION_REANUDADA', 'SOLICITUD_APOYO', 'SOLICITUD_DERIVADA', 'SOLICITUD_BLOQUEO', 'BLOQUEOS_TERMINADOS',
  'BLOQUEO_RECHAZADO', 'TRABAJO_AUTORIZADO', 'PENDIENTE_PUESTA_EN_MARCHA', 'LOTO_AUTOVERIFICADO', 'PREVENTIVO_PROXIMO', 'PREVENTIVO_ATRASADO', 'ORDEN_ASIGNADA',
  'ORDEN_EJECUTADA', 'RETIRO_EXCEPCIONAL', 'PERMISO_TRABAJO', 'CONTRATISTA'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['trabajo_contratista', 'sesion_contratista'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['trabajo_contratista', 'trabajo_contratista_trabajador', 'sesion_contratista'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;
