-- 0.5.1 · Etapa 5 parte 2: LOTO por punto de aislamiento, candado personal y retiro excepcional
-- (decisiones aprobadas por Luis Sibada, 2026-12-11).
--
-- 1. Cada trabajador registra su candado personal sobre la caja de bloqueo. El permiso no se firma sin al menos un
--    candado personal, y el trabajo no se cierra mientras quede un candado personal puesto.
-- 2. Si la máquina tiene ficha de energías, el bloqueo se registra por punto con verificación de energía cero.
--    Con ficha obligatoria, los bloqueos no se declaran terminados sin todos los puntos activos.
-- 3. Retiro excepcional de un candado ajeno: dos aprobaciones de personas distintas (prevención y supervisor de la
--    especialidad), motivo, intento de ubicar al trabajador y verificación del área. El software nunca retira un
--    candado: una de las personas que aprobó registra el retiro ejecutado, identificándose.

INSERT INTO permiso (codigo, modulo, descripcion, etapa) VALUES
  ('loto.retiro.aprobar_prevencion', 'LOTO', 'Aprobar, como prevención, el retiro excepcional de un candado personal', 5),
  ('loto.retiro.aprobar_supervision', 'LOTO', 'Aprobar, como supervisor de especialidad, el retiro excepcional de un candado personal', 5)
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'loto.retiro.aprobar_prevencion' FROM rol WHERE codigo = 'PREVENCIONISTA' AND es_sistema
ON CONFLICT DO NOTHING;
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'loto.retiro.aprobar_supervision' FROM rol WHERE codigo IN ('SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO') AND es_sistema
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------------------- Bloqueo por punto
CREATE TABLE loto_punto_bloqueo (
  permiso_loto_id uuid NOT NULL REFERENCES permiso_loto(id) ON DELETE RESTRICT,
  punto_id        uuid NOT NULL REFERENCES punto_aislamiento(id) ON DELETE RESTRICT,
  candado         text NOT NULL CHECK (length(trim(candado)) BETWEEN 1 AND 100),
  energia_cero    boolean NOT NULL CHECK (energia_cero),       -- se registra solo con la verificación hecha
  verificacion    text CHECK (verificacion IS NULL OR length(verificacion) <= 1000),
  foto_id         uuid REFERENCES archivo(id) ON DELETE RESTRICT,
  registrado_por  uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (permiso_loto_id, punto_id)
);

-- Los puntos se registran o corrigen solo mientras los bloqueos están en curso (o devueltos para corrección).
CREATE OR REPLACE FUNCTION sigi_loto_punto_editable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  SELECT terminado_en, firmado_en FROM permiso_loto WHERE id = coalesce(NEW.permiso_loto_id, OLD.permiso_loto_id) INTO p;
  IF p.terminado_en IS NOT NULL OR p.firmado_en IS NOT NULL THEN
    RAISE EXCEPTION 'Los bloqueos por punto ya se declararon terminados' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM punto_aislamiento pa JOIN permiso_loto pl ON pl.maquina_id = pa.maquina_id
                                       WHERE pa.id = NEW.punto_id AND pl.id = NEW.permiso_loto_id AND pa.activo) THEN
    RAISE EXCEPTION 'El punto de aislamiento no pertenece a la máquina o está inactivo' USING ERRCODE = '23514';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER loto_punto_bloqueo_editable BEFORE INSERT OR UPDATE OR DELETE ON loto_punto_bloqueo FOR EACH ROW EXECUTE FUNCTION sigi_loto_punto_editable();

-- ---------------------------------------------------------------------------------------------- Candado personal
CREATE TABLE loto_candado_personal (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permiso_loto_id       uuid NOT NULL REFERENCES permiso_loto(id) ON DELETE RESTRICT,
  usuario_id            uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  candado               text NOT NULL CHECK (length(trim(candado)) BETWEEN 1 AND 100),
  colocado_en           timestamptz NOT NULL DEFAULT clock_timestamp(),
  retirado_en           timestamptz,
  retiro_modo           text CHECK (retiro_modo IN ('PROPIO', 'EXCEPCIONAL')),
  retiro_excepcional_id uuid,
  creado_en             timestamptz NOT NULL DEFAULT now(),
  actualizado_en        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT loto_candado_retiro_ck CHECK ((retirado_en IS NULL) = (retiro_modo IS NULL)),
  CONSTRAINT loto_candado_excepcional_ck CHECK ((retiro_modo = 'EXCEPCIONAL') = (retiro_excepcional_id IS NOT NULL))
);
CREATE UNIQUE INDEX loto_candado_activo_uk ON loto_candado_personal(permiso_loto_id, usuario_id) WHERE retirado_en IS NULL;
CREATE INDEX loto_candado_usuario_idx ON loto_candado_personal(usuario_id) WHERE retirado_en IS NULL;

-- Un candado retirado no vuelve a ponerse ni cambia de dueño o permiso.
CREATE OR REPLACE FUNCTION sigi_loto_candado_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.retirado_en IS NOT NULL OR NEW.usuario_id <> OLD.usuario_id OR NEW.permiso_loto_id <> OLD.permiso_loto_id
     OR NEW.candado <> OLD.candado OR NEW.colocado_en <> OLD.colocado_en THEN
    RAISE EXCEPTION 'El registro del candado personal no se puede modificar' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loto_candado_inmutable BEFORE UPDATE ON loto_candado_personal FOR EACH ROW EXECUTE FUNCTION sigi_loto_candado_inmutable();

-- ---------------------------------------------------------------------------------------------- Retiro excepcional
CREATE TABLE loto_retiro_excepcional (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo                   text NOT NULL UNIQUE,
  candado_id               uuid NOT NULL REFERENCES loto_candado_personal(id) ON DELETE RESTRICT,
  solicitado_por           uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  solicitado_en            timestamptz NOT NULL DEFAULT clock_timestamp(),
  motivo                   text NOT NULL CHECK (length(trim(motivo)) BETWEEN 5 AND 2000),
  intento_ubicacion        text NOT NULL CHECK (length(trim(intento_ubicacion)) BETWEEN 5 AND 2000),
  area_verificada          boolean NOT NULL CHECK (area_verificada),
  estado                   text NOT NULL DEFAULT 'SOLICITADO' CHECK (estado IN ('SOLICITADO', 'APROBADO', 'RECHAZADO', 'EJECUTADO')),
  aprobado_prevencion_por  uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  aprobado_prevencion_en   timestamptz,
  aprobado_supervision_por uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  aprobado_supervision_en  timestamptz,
  rechazado_por            uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  rechazado_en             timestamptz,
  motivo_rechazo           text,
  ejecutado_por            uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  ejecutado_en             timestamptz,
  observaciones_ejecucion  text,
  creado_en                timestamptz NOT NULL DEFAULT now(),
  actualizado_en           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT retiro_aprobadores_distintos_ck CHECK (aprobado_prevencion_por IS NULL OR aprobado_supervision_por IS NULL OR aprobado_prevencion_por <> aprobado_supervision_por),
  CONSTRAINT retiro_aprobado_ck CHECK (estado NOT IN ('APROBADO', 'EJECUTADO') OR (aprobado_prevencion_en IS NOT NULL AND aprobado_supervision_en IS NOT NULL)),
  CONSTRAINT retiro_rechazo_ck CHECK ((estado = 'RECHAZADO') = (rechazado_en IS NOT NULL)),
  CONSTRAINT retiro_ejecutado_ck CHECK ((estado = 'EJECUTADO') = (ejecutado_en IS NOT NULL)),
  CONSTRAINT retiro_ejecutor_ck CHECK (ejecutado_por IS NULL OR ejecutado_por IN (aprobado_prevencion_por, aprobado_supervision_por))
);
CREATE UNIQUE INDEX loto_retiro_abierto_uk ON loto_retiro_excepcional(candado_id) WHERE estado IN ('SOLICITADO', 'APROBADO');
ALTER TABLE loto_candado_personal ADD CONSTRAINT loto_candado_retiro_fk FOREIGN KEY (retiro_excepcional_id) REFERENCES loto_retiro_excepcional(id) ON DELETE RESTRICT;

-- Nadie aprueba el retiro de su propio candado.
CREATE OR REPLACE FUNCTION sigi_loto_retiro_control() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dueno uuid;
BEGIN
  SELECT usuario_id FROM loto_candado_personal WHERE id = NEW.candado_id INTO dueno;
  IF dueno IN (NEW.aprobado_prevencion_por, NEW.aprobado_supervision_por) THEN
    RAISE EXCEPTION 'El dueño del candado no puede aprobar su retiro excepcional' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.estado IN ('RECHAZADO', 'EJECUTADO') THEN
    RAISE EXCEPTION 'El retiro excepcional ya está cerrado' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loto_retiro_control BEFORE INSERT OR UPDATE ON loto_retiro_excepcional FOR EACH ROW EXECUTE FUNCTION sigi_loto_retiro_control();

-- Un candado solo queda retirado en forma excepcional con su retiro ejecutado.
CREATE OR REPLACE FUNCTION sigi_loto_candado_retiro_excepcional() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.retiro_modo = 'EXCEPCIONAL' AND NOT EXISTS (
       SELECT 1 FROM loto_retiro_excepcional r WHERE r.id = NEW.retiro_excepcional_id AND r.candado_id = NEW.id AND r.estado = 'EJECUTADO') THEN
    RAISE EXCEPTION 'El retiro excepcional requiere las dos aprobaciones y el registro del retiro ejecutado' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER loto_candado_retiro_excepcional AFTER UPDATE ON loto_candado_personal DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION sigi_loto_candado_retiro_excepcional();

-- ---------------------------------------------------------------------------------------------- Reglas del permiso
CREATE OR REPLACE FUNCTION sigi_loto_reglas_candados() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Ficha obligatoria: todos los puntos activos bloqueados antes de declarar terminados los bloqueos.
  IF NEW.terminado_en IS NOT NULL AND OLD.terminado_en IS NULL AND EXISTS (
       SELECT 1 FROM maquina_ficha_loto f JOIN punto_aislamiento pa ON pa.maquina_id = f.maquina_id AND pa.activo
        WHERE f.maquina_id = NEW.maquina_id AND f.obligatoria
          AND NOT EXISTS (SELECT 1 FROM loto_punto_bloqueo b WHERE b.permiso_loto_id = NEW.id AND b.punto_id = pa.id)) THEN
    RAISE EXCEPTION 'La ficha de la máquina es obligatoria: registre el bloqueo de todos los puntos de aislamiento' USING ERRCODE = '23514';
  END IF;
  -- Sin candado personal no hay firma.
  IF NEW.firmado_en IS NOT NULL AND OLD.firmado_en IS NULL
     AND NOT EXISTS (SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.id AND c.retirado_en IS NULL) THEN
    RAISE EXCEPTION 'El permiso no se firma sin al menos un candado personal registrado' USING ERRCODE = '23514';
  END IF;
  -- El trabajo no se cierra mientras quede un candado personal puesto.
  IF NEW.retiro_declarado_en IS NOT NULL AND OLD.retiro_declarado_en IS NULL
     AND EXISTS (SELECT 1 FROM loto_candado_personal c WHERE c.permiso_loto_id = NEW.id AND c.retirado_en IS NULL) THEN
    RAISE EXCEPTION 'Quedan candados personales puestos: cada trabajador debe declarar su retiro' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_loto_reglas_candados BEFORE UPDATE ON permiso_loto FOR EACH ROW EXECUTE FUNCTION sigi_loto_reglas_candados();

-- Permisos firmados antes de esta versión: el candado declarado por quien inició los bloqueos queda como su candado personal,
-- para que esos trabajos puedan cerrarse con la regla nueva.
INSERT INTO loto_candado_personal (permiso_loto_id, usuario_id, candado, colocado_en)
SELECT p.id, p.iniciado_por, left(coalesce(nullif(trim(p.candados), ''), 'Declarado antes de 0.5.1'), 100), coalesce(p.terminado_en, p.iniciado_en)
  FROM permiso_loto p WHERE p.retiro_declarado_en IS NULL AND p.terminado_en IS NOT NULL;

-- ---------------------------------------------------------------------------------------------- Avisos y auditoría
ALTER TABLE notificacion DROP CONSTRAINT IF EXISTS notificacion_tipo_check;
ALTER TABLE notificacion ADD CONSTRAINT notificacion_tipo_check CHECK (tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SIN_RESPUESTA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO',
  'TECNICO_EN_INTERVENCION', 'REPARACION_FINALIZADA', 'PRODUCCION_REANUDADA', 'SOLICITUD_APOYO', 'SOLICITUD_DERIVADA',
  'SOLICITUD_BLOQUEO', 'BLOQUEOS_TERMINADOS', 'BLOQUEO_RECHAZADO', 'TRABAJO_AUTORIZADO', 'PENDIENTE_PUESTA_EN_MARCHA', 'LOTO_AUTOVERIFICADO',
  'PREVENTIVO_PROXIMO', 'PREVENTIVO_ATRASADO', 'ORDEN_ASIGNADA', 'ORDEN_EJECUTADA', 'RETIRO_EXCEPCIONAL'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loto_candado_personal', 'loto_retiro_excepcional'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['loto_punto_bloqueo', 'loto_candado_personal', 'loto_retiro_excepcional'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['loto_candado_personal', 'loto_retiro_excepcional'] LOOP
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;
