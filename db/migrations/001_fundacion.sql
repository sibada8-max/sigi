-- =====================================================================
-- SIGI · Migración 001 · Etapa 1: Fundación
-- Identidad y acceso, organización, máquinas, eventos y auditoría.
-- Regla: las migraciones aplicadas nunca se editan; los cambios van en una nueva.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------
-- Utilidades
-- ---------------------------------------------------------------------

-- Usuario de la sesión actual (lo fija la API con SET LOCAL sigi.usuario_id en cada transacción).
CREATE OR REPLACE FUNCTION sigi_usuario_actual() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('sigi.usuario_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION sigi_tocar_actualizado() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.actualizado_en := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------
-- Organización
-- ---------------------------------------------------------------------

CREATE TABLE planta (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo        text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,20}$'),
  nombre        text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  direccion     text,
  zona_horaria  text NOT NULL DEFAULT 'America/Santiago',
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT planta_codigo_uk UNIQUE (codigo)
);

CREATE OR REPLACE FUNCTION sigi_zona_horaria_valida() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.zona_horaria) THEN
    RAISE EXCEPTION 'Zona horaria desconocida: %', NEW.zona_horaria USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER planta_zona_horaria BEFORE INSERT OR UPDATE OF zona_horaria ON planta
  FOR EACH ROW EXECUTE FUNCTION sigi_zona_horaria_valida();

CREATE TABLE nave (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planta_id     uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  codigo        text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,20}$'),
  nombre        text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nave_codigo_uk UNIQUE (planta_id, codigo),
  CONSTRAINT nave_id_planta_uk UNIQUE (id, planta_id)
);

CREATE TABLE area (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nave_id       uuid NOT NULL REFERENCES nave(id) ON DELETE RESTRICT,
  codigo        text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,20}$'),
  nombre        text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT area_codigo_uk UNIQUE (nave_id, codigo)
);

CREATE TABLE departamento (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planta_id     uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  nombre        text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT departamento_nombre_uk UNIQUE (planta_id, nombre)
);

CREATE TABLE puesto_trabajo (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  departamento_id uuid NOT NULL REFERENCES departamento(id) ON DELETE RESTRICT,
  nombre          text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  descripcion     text,
  activo          boolean NOT NULL DEFAULT true,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT puesto_nombre_uk UNIQUE (departamento_id, nombre)
);

CREATE TABLE especialidad (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo        text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,20}$'),
  nombre        text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 80),
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT especialidad_codigo_uk UNIQUE (codigo)
);

CREATE TABLE turno (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planta_id     uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  codigo        text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,20}$'),
  nombre        text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 80),
  hora_inicio   time NOT NULL,
  hora_fin      time NOT NULL,
  cruza_medianoche boolean GENERATED ALWAYS AS (hora_fin <= hora_inicio) STORED,
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT turno_codigo_uk UNIQUE (planta_id, codigo),
  CONSTRAINT turno_horas_ck CHECK (hora_inicio <> hora_fin)
);

-- ---------------------------------------------------------------------
-- Activos: máquinas (identidad única, regla de negocio 21.1)
-- ---------------------------------------------------------------------

CREATE TABLE maquina (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  area_id           uuid NOT NULL REFERENCES area(id) ON DELETE RESTRICT,
  codigo            text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,30}$'),
  nombre            text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  ubicacion         text,
  fabricante        text,
  modelo            text,
  numero_serie      text,
  fecha_instalacion date,
  descripcion       text,
  activo            boolean NOT NULL DEFAULT true,
  creado_en         timestamptz NOT NULL DEFAULT now(),
  actualizado_en    timestamptz NOT NULL DEFAULT now()
);
-- El código de máquina es único dentro de la planta (se valida con trigger, ya que la planta se deriva del área).
CREATE INDEX maquina_area_idx ON maquina(area_id);

CREATE OR REPLACE FUNCTION sigi_maquina_codigo_unico() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_planta uuid;
BEGIN
  SELECT n.planta_id INTO v_planta FROM area a JOIN nave n ON n.id = a.nave_id WHERE a.id = NEW.area_id;
  PERFORM pg_advisory_xact_lock(hashtext('maquina:' || v_planta::text || ':' || NEW.codigo));
  IF EXISTS (
    SELECT 1 FROM maquina m
      JOIN area a ON a.id = m.area_id
      JOIN nave n ON n.id = a.nave_id
     WHERE n.planta_id = v_planta AND m.codigo = NEW.codigo AND m.id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'Ya existe una máquina con el código % en esta planta', NEW.codigo
      USING ERRCODE = '23505', CONSTRAINT = 'maquina_codigo_planta_uk';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER maquina_codigo_unico BEFORE INSERT OR UPDATE OF codigo, area_id ON maquina
  FOR EACH ROW EXECUTE FUNCTION sigi_maquina_codigo_unico();

-- ---------------------------------------------------------------------
-- Identidad y acceso
-- ---------------------------------------------------------------------

CREATE TABLE permiso (
  codigo      text PRIMARY KEY CHECK (codigo ~ '^[a-z_]+(\.[a-z_]+)+$'),
  modulo      text NOT NULL,
  descripcion text NOT NULL,
  etapa       smallint NOT NULL CHECK (etapa BETWEEN 1 AND 8)
);

CREATE TABLE rol (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo        text NOT NULL CHECK (codigo ~ '^[A-Z0-9_]{2,40}$'),
  nombre        text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 80),
  descripcion   text,
  es_sistema    boolean NOT NULL DEFAULT false,
  activo        boolean NOT NULL DEFAULT true,
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rol_codigo_uk UNIQUE (codigo)
);

CREATE TABLE rol_permiso (
  rol_id          uuid NOT NULL REFERENCES rol(id) ON DELETE CASCADE,
  permiso_codigo  text NOT NULL REFERENCES permiso(codigo) ON DELETE RESTRICT,
  PRIMARY KEY (rol_id, permiso_codigo)
);

CREATE TABLE usuario (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username              text NOT NULL CHECK (username ~ '^[a-z0-9._-]{3,40}$'),
  nombres               text NOT NULL CHECK (length(trim(nombres)) BETWEEN 1 AND 80),
  apellidos             text NOT NULL CHECK (length(trim(apellidos)) BETWEEN 1 AND 80),
  identificacion        text,
  email                 text CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  telefono              text,
  password_hash         text NOT NULL,
  debe_cambiar_password boolean NOT NULL DEFAULT true,
  password_cambiada_en  timestamptz,
  intentos_fallidos     integer NOT NULL DEFAULT 0 CHECK (intentos_fallidos >= 0),
  bloqueado_hasta       timestamptz,
  departamento_id       uuid REFERENCES departamento(id) ON DELETE RESTRICT,
  puesto_trabajo_id     uuid REFERENCES puesto_trabajo(id) ON DELETE RESTRICT,
  especialidad_id       uuid REFERENCES especialidad(id) ON DELETE RESTRICT,
  activo                boolean NOT NULL DEFAULT true,
  ultimo_acceso_en      timestamptz,
  creado_en             timestamptz NOT NULL DEFAULT now(),
  actualizado_en        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT usuario_username_uk UNIQUE (username)
);
CREATE UNIQUE INDEX usuario_identificacion_uk ON usuario (upper(identificacion)) WHERE identificacion IS NOT NULL;
CREATE UNIQUE INDEX usuario_email_uk ON usuario (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE usuario_rol (
  usuario_id  uuid NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  rol_id      uuid NOT NULL REFERENCES rol(id) ON DELETE RESTRICT,
  PRIMARY KEY (usuario_id, rol_id)
);

-- Permisos individuales: concedido = false es una denegación explícita que prevalece sobre el rol.
CREATE TABLE usuario_permiso (
  usuario_id      uuid NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  permiso_codigo  text NOT NULL REFERENCES permiso(codigo) ON DELETE RESTRICT,
  concedido       boolean NOT NULL,
  PRIMARY KEY (usuario_id, permiso_codigo)
);

-- Alcance: qué parte de la planta ve y opera cada usuario.
-- Un registro con solo planta_id = toda la planta; con nave_id = toda la nave; con area_id = esa área.
-- turno_id restringe además al turno indicado (NULL = todos los turnos).
CREATE TABLE usuario_alcance (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id  uuid NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  planta_id   uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  nave_id     uuid REFERENCES nave(id) ON DELETE RESTRICT,
  area_id     uuid REFERENCES area(id) ON DELETE RESTRICT,
  turno_id    uuid REFERENCES turno(id) ON DELETE RESTRICT,
  creado_en   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alcance_area_requiere_nave CHECK (area_id IS NULL OR nave_id IS NOT NULL)
);
CREATE INDEX usuario_alcance_usuario_idx ON usuario_alcance(usuario_id);
CREATE UNIQUE INDEX usuario_alcance_uk ON usuario_alcance (
  usuario_id, planta_id,
  COALESCE(nave_id, '00000000-0000-0000-0000-000000000000'),
  COALESCE(area_id, '00000000-0000-0000-0000-000000000000'),
  COALESCE(turno_id, '00000000-0000-0000-0000-000000000000'));

-- Coherencia jerárquica del alcance (la nave pertenece a la planta y el área a la nave).
CREATE OR REPLACE FUNCTION sigi_alcance_coherente() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.nave_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM nave WHERE id = NEW.nave_id AND planta_id = NEW.planta_id) THEN
    RAISE EXCEPTION 'La nave no pertenece a la planta indicada' USING ERRCODE = '23514';
  END IF;
  IF NEW.area_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM area WHERE id = NEW.area_id AND nave_id = NEW.nave_id) THEN
    RAISE EXCEPTION 'El área no pertenece a la nave indicada' USING ERRCODE = '23514';
  END IF;
  IF NEW.turno_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turno WHERE id = NEW.turno_id AND planta_id = NEW.planta_id) THEN
    RAISE EXCEPTION 'El turno no pertenece a la planta indicada' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER usuario_alcance_coherente BEFORE INSERT OR UPDATE ON usuario_alcance
  FOR EACH ROW EXECUTE FUNCTION sigi_alcance_coherente();

-- Responsabilidades: quién supervisa, atiende o responde por cada parte de la planta.
-- Se usa para asignar supervisores y técnicos y, desde la etapa 3, para dirigir notificaciones.
CREATE TABLE responsabilidad (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id      uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  tipo            text NOT NULL CHECK (tipo IN (
                    'SUPERVISOR_TURNO', 'SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO',
                    'TECNICO_ELECTRICO', 'TECNICO_MECANICO', 'PREVENCIONISTA', 'RESPONSABLE_AREA')),
  planta_id       uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  nave_id         uuid REFERENCES nave(id) ON DELETE RESTRICT,
  area_id         uuid REFERENCES area(id) ON DELETE RESTRICT,
  maquina_id      uuid REFERENCES maquina(id) ON DELETE RESTRICT,
  turno_id        uuid REFERENCES turno(id) ON DELETE RESTRICT,
  especialidad_id uuid REFERENCES especialidad(id) ON DELETE RESTRICT,
  descripcion     text,
  activo          boolean NOT NULL DEFAULT true,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX responsabilidad_usuario_idx ON responsabilidad(usuario_id);
CREATE INDEX responsabilidad_ambito_idx ON responsabilidad(planta_id, nave_id, area_id, maquina_id) WHERE activo;

-- Sesiones en servidor (se guarda solo el hash del token).
CREATE TABLE sesion (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id        uuid NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  token_hash        text NOT NULL,
  creada_en         timestamptz NOT NULL DEFAULT now(),
  ultima_actividad  timestamptz NOT NULL DEFAULT now(),
  expira_en         timestamptz NOT NULL,
  ip                text,
  user_agent        text,
  revocada_en       timestamptz,
  motivo_revocacion text,
  CONSTRAINT sesion_token_uk UNIQUE (token_hash)
);
CREATE INDEX sesion_usuario_idx ON sesion(usuario_id) WHERE revocada_en IS NULL;

-- ---------------------------------------------------------------------
-- Trazabilidad: eventos (solo inserción, hora del servidor)
-- ---------------------------------------------------------------------

CREATE TABLE evento (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ocurrido_en     timestamptz NOT NULL DEFAULT clock_timestamp(),
  tipo            text NOT NULL CHECK (tipo ~ '^[A-Z0-9_]{3,60}$'),
  usuario_id      uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  entidad         text NOT NULL,
  entidad_id      text,
  maquina_id      uuid REFERENCES maquina(id) ON DELETE RESTRICT,
  solicitud_id    uuid,             -- FK a solicitud_mantenimiento se agrega en la etapa 2
  estado_anterior text,
  estado_nuevo    text,
  observaciones   text,
  datos           jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip              text
);
CREATE INDEX evento_maquina_idx ON evento(maquina_id, ocurrido_en) WHERE maquina_id IS NOT NULL;
CREATE INDEX evento_entidad_idx ON evento(entidad, entidad_id, ocurrido_en);
CREATE INDEX evento_tipo_idx ON evento(tipo, ocurrido_en);
CREATE INDEX evento_usuario_idx ON evento(usuario_id, ocurrido_en);

-- La hora la pone siempre el servidor: se ignora cualquier valor enviado.
CREATE OR REPLACE FUNCTION sigi_evento_hora_servidor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.ocurrido_en := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER evento_hora_servidor BEFORE INSERT ON evento
  FOR EACH ROW EXECUTE FUNCTION sigi_evento_hora_servidor();

CREATE OR REPLACE FUNCTION sigi_solo_insercion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La tabla % es de solo inserción: los registros históricos no se modifican ni se eliminan', TG_TABLE_NAME
    USING ERRCODE = '42501';
END $$;
CREATE TRIGGER evento_inmutable BEFORE UPDATE OR DELETE ON evento
  FOR EACH ROW EXECUTE FUNCTION sigi_solo_insercion();
CREATE TRIGGER evento_no_truncate BEFORE TRUNCATE ON evento
  FOR EACH STATEMENT EXECUTE FUNCTION sigi_solo_insercion();

-- ---------------------------------------------------------------------
-- Auditoría de cambios (antes / después) por disparadores
-- ---------------------------------------------------------------------

CREATE TABLE auditoria (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ocurrido_en  timestamptz NOT NULL DEFAULT clock_timestamp(),
  usuario_id   uuid,
  tabla        text NOT NULL,
  registro_id  text NOT NULL,
  operacion    text NOT NULL CHECK (operacion IN ('INSERT', 'UPDATE', 'DELETE')),
  antes        jsonb,
  despues      jsonb,
  cambios      text[]
);
CREATE INDEX auditoria_registro_idx ON auditoria(tabla, registro_id, ocurrido_en);
CREATE INDEX auditoria_fecha_idx ON auditoria(ocurrido_en);

CREATE TRIGGER auditoria_inmutable BEFORE UPDATE OR DELETE ON auditoria
  FOR EACH ROW EXECUTE FUNCTION sigi_solo_insercion();
CREATE TRIGGER auditoria_no_truncate BEFORE TRUNCATE ON auditoria
  FOR EACH STATEMENT EXECUTE FUNCTION sigi_solo_insercion();

CREATE OR REPLACE FUNCTION sigi_auditar() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_antes   jsonb;
  v_despues jsonb;
  v_id      text;
  v_cambios text[];
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_antes := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_despues := to_jsonb(NEW); END IF;

  -- Nunca guardar secretos en la auditoría.
  v_antes   := v_antes   - 'password_hash' - 'token_hash' - 'pin_hash';
  v_despues := v_despues - 'password_hash' - 'token_hash' - 'pin_hash';

  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(k ORDER BY k) INTO v_cambios
      FROM jsonb_object_keys(to_jsonb(NEW)) k
     WHERE k NOT IN ('actualizado_en', 'ultimo_acceso_en', 'intentos_fallidos') AND  -- accesos se trazan como eventos
           (to_jsonb(NEW) -> k) IS DISTINCT FROM (to_jsonb(OLD) -> k);
    IF v_cambios IS NULL THEN RETURN NEW; END IF;  -- nada cambió realmente
  END IF;

  v_id := COALESCE(v_despues ->> 'id', v_antes ->> 'id',
                   COALESCE(v_despues, v_antes)::text);

  INSERT INTO auditoria (usuario_id, tabla, registro_id, operacion, antes, despues, cambios)
  VALUES (sigi_usuario_actual(), TG_TABLE_NAME, v_id, TG_OP, v_antes, v_despues, v_cambios);

  RETURN COALESCE(NEW, OLD);
END $$;

-- Tablas maestras auditadas y con marca de actualización.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['planta','nave','area','departamento','puesto_trabajo','especialidad','turno',
                           'maquina','rol','usuario','responsabilidad']
  LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['rol_permiso','usuario_rol','usuario_permiso','usuario_alcance']
  LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
  END LOOP;
END $$;

-- Los registros maestros no se borran físicamente: se desactivan (activo = false).
CREATE OR REPLACE FUNCTION sigi_prohibir_borrado() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'No se permite eliminar registros de %: desactívelos en su lugar', TG_TABLE_NAME
    USING ERRCODE = '42501';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['planta','nave','area','departamento','puesto_trabajo','especialidad','turno',
                           'maquina','rol','usuario','responsabilidad']
  LOOP
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;
