-- 0.5.0 · Etapa 5 (parte 1): matrices de riesgo y procedimientos de trabajo con versiones, ficha de energías
-- peligrosas y puntos de aislamiento por máquina (secciones 9.1, 9.2 y 10 del documento maestro).
--
-- Documentos versionados: cada versión es una fila. Solo el BORRADOR se edita; al publicarlo pasa a VIGENTE y la
-- versión vigente anterior queda OBSOLETA. Una versión vigente u obsoleta no se modifica nunca (disparador),
-- de modo que siempre se puede saber qué versión estaba vigente cuando se ejecutó un trabajo.

CREATE TABLE matriz_riesgo (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  familia_id     uuid NOT NULL,
  version        integer NOT NULL CHECK (version >= 1),
  codigo         text NOT NULL,
  titulo         text NOT NULL CHECK (length(trim(titulo)) BETWEEN 3 AND 200),
  actividad      text CHECK (actividad IS NULL OR length(actividad) <= 300),
  descripcion    text CHECK (descripcion IS NULL OR length(descripcion) <= 4000),
  estado         text NOT NULL DEFAULT 'BORRADOR' CHECK (estado IN ('BORRADOR', 'VIGENTE', 'OBSOLETA')),
  motivo_cambio  text CHECK (motivo_cambio IS NULL OR length(motivo_cambio) <= 1000),
  creada_por     uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creada_en      timestamptz NOT NULL DEFAULT now(),
  aprobada_por   uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  aprobada_en    timestamptz,
  obsoleta_en    timestamptz,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT matriz_version_uk UNIQUE (familia_id, version),
  CONSTRAINT matriz_aprobacion_ck CHECK ((estado = 'BORRADOR') = (aprobada_en IS NULL) AND (aprobada_en IS NULL) = (aprobada_por IS NULL)),
  CONSTRAINT matriz_obsoleta_ck CHECK ((estado = 'OBSOLETA') = (obsoleta_en IS NOT NULL))
);
CREATE UNIQUE INDEX matriz_vigente_uk ON matriz_riesgo(familia_id) WHERE estado = 'VIGENTE';
CREATE UNIQUE INDEX matriz_borrador_uk ON matriz_riesgo(familia_id) WHERE estado = 'BORRADOR';

CREATE TABLE matriz_peligro (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  matriz_id           uuid NOT NULL REFERENCES matriz_riesgo(id) ON DELETE RESTRICT,
  orden               integer NOT NULL CHECK (orden >= 1),
  peligro             text NOT NULL CHECK (length(trim(peligro)) BETWEEN 2 AND 500),
  riesgo              text NOT NULL CHECK (length(trim(riesgo)) BETWEEN 2 AND 500),
  probabilidad        smallint NOT NULL CHECK (probabilidad BETWEEN 1 AND 5),
  consecuencia        smallint NOT NULL CHECK (consecuencia BETWEEN 1 AND 5),
  nivel               smallint GENERATED ALWAYS AS (probabilidad * consecuencia) STORED,
  controles           text NOT NULL CHECK (length(trim(controles)) BETWEEN 2 AND 2000),
  medidas_preventivas text CHECK (medidas_preventivas IS NULL OR length(medidas_preventivas) <= 2000),
  responsable         text CHECK (responsable IS NULL OR length(responsable) <= 200),
  CONSTRAINT matriz_peligro_orden_uk UNIQUE (matriz_id, orden)
);

CREATE TABLE matriz_maquina (
  matriz_id  uuid NOT NULL REFERENCES matriz_riesgo(id) ON DELETE RESTRICT,
  maquina_id uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  PRIMARY KEY (matriz_id, maquina_id)
);
CREATE INDEX matriz_maquina_maquina_idx ON matriz_maquina(maquina_id);

CREATE TABLE procedimiento_trabajo (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  familia_id            uuid NOT NULL,
  version               integer NOT NULL CHECK (version >= 1),
  codigo                text NOT NULL,
  nombre_actividad      text NOT NULL CHECK (length(trim(nombre_actividad)) BETWEEN 3 AND 200),
  descripcion           text CHECK (descripcion IS NULL OR length(descripcion) <= 4000),
  equipos               text CHECK (equipos IS NULL OR length(equipos) <= 2000),
  herramientas          text CHECK (herramientas IS NULL OR length(herramientas) <= 2000),
  riesgos               text CHECK (riesgos IS NULL OR length(riesgos) <= 4000),
  epp                   text CHECK (epp IS NULL OR length(epp) <= 2000),
  secuencia             text[] NOT NULL DEFAULT '{}' CHECK (cardinality(secuencia) <= 100),
  medidas_preventivas   text CHECK (medidas_preventivas IS NULL OR length(medidas_preventivas) <= 4000),
  condiciones_seguridad text CHECK (condiciones_seguridad IS NULL OR length(condiciones_seguridad) <= 4000),
  responsables          text CHECK (responsables IS NULL OR length(responsables) <= 1000),
  archivo_id            uuid REFERENCES archivo(id) ON DELETE RESTRICT,
  matriz_familia_id     uuid,
  estado                text NOT NULL DEFAULT 'BORRADOR' CHECK (estado IN ('BORRADOR', 'VIGENTE', 'OBSOLETA')),
  motivo_cambio         text CHECK (motivo_cambio IS NULL OR length(motivo_cambio) <= 1000),
  creada_por            uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creada_en             timestamptz NOT NULL DEFAULT now(),
  aprobada_por          uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  aprobada_en           timestamptz,
  obsoleta_en           timestamptz,
  actualizado_en        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT procedimiento_version_uk UNIQUE (familia_id, version),
  CONSTRAINT procedimiento_aprobacion_ck CHECK ((estado = 'BORRADOR') = (aprobada_en IS NULL) AND (aprobada_en IS NULL) = (aprobada_por IS NULL)),
  CONSTRAINT procedimiento_obsoleto_ck CHECK ((estado = 'OBSOLETA') = (obsoleta_en IS NOT NULL)),
  -- Un procedimiento vigente debe tener contenido: secuencia de trabajo o PDF aprobado adjunto.
  CONSTRAINT procedimiento_contenido_ck CHECK (estado = 'BORRADOR' OR cardinality(secuencia) > 0 OR archivo_id IS NOT NULL)
);
CREATE UNIQUE INDEX procedimiento_vigente_uk ON procedimiento_trabajo(familia_id) WHERE estado = 'VIGENTE';
CREATE UNIQUE INDEX procedimiento_borrador_uk ON procedimiento_trabajo(familia_id) WHERE estado = 'BORRADOR';

CREATE TABLE procedimiento_maquina (
  procedimiento_id uuid NOT NULL REFERENCES procedimiento_trabajo(id) ON DELETE RESTRICT,
  maquina_id       uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  PRIMARY KEY (procedimiento_id, maquina_id)
);
CREATE INDEX procedimiento_maquina_maquina_idx ON procedimiento_maquina(maquina_id);

-- Inmutabilidad de versiones publicadas: solo se permite VIGENTE → OBSOLETA (al publicar la versión siguiente).
CREATE OR REPLACE FUNCTION sigi_documento_versionado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los documentos de seguridad no se eliminan; publique una nueva versión' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.estado = 'BORRADOR' THEN
    IF NEW.familia_id <> OLD.familia_id OR NEW.version <> OLD.version OR NEW.codigo <> OLD.codigo THEN
      RAISE EXCEPTION 'No se cambia la identidad de un documento versionado' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.estado = 'VIGENTE' AND NEW.estado = 'OBSOLETA'
     AND (to_jsonb(NEW) - ARRAY['estado', 'obsoleta_en', 'actualizado_en']) = (to_jsonb(OLD) - ARRAY['estado', 'obsoleta_en', 'actualizado_en']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Una versión % no se modifica; cree una nueva versión', lower(OLD.estado) USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER matriz_riesgo_versionado BEFORE UPDATE OR DELETE ON matriz_riesgo FOR EACH ROW EXECUTE FUNCTION sigi_documento_versionado();
CREATE TRIGGER procedimiento_trabajo_versionado BEFORE UPDATE OR DELETE ON procedimiento_trabajo FOR EACH ROW EXECUTE FUNCTION sigi_documento_versionado();

-- Las filas hijas (peligros, máquinas asociadas) solo cambian mientras su documento está en borrador.
CREATE OR REPLACE FUNCTION sigi_hija_de_borrador() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_padre uuid := CASE WHEN TG_OP = 'DELETE' THEN (to_jsonb(OLD) ->> TG_ARGV[1])::uuid ELSE (to_jsonb(NEW) ->> TG_ARGV[1])::uuid END;
  v_estado text;
BEGIN
  EXECUTE format('SELECT estado FROM %I WHERE id = $1', TG_ARGV[0]) INTO v_estado USING v_padre;
  IF v_estado IS DISTINCT FROM 'BORRADOR' THEN
    RAISE EXCEPTION 'Solo se modifica el borrador; esta versión está %', lower(coalesce(v_estado, 'inexistente')) USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD) ->> TG_ARGV[1]) <> (to_jsonb(NEW) ->> TG_ARGV[1]) THEN
    RAISE EXCEPTION 'No se mueve una fila a otro documento' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE TRIGGER matriz_peligro_borrador BEFORE INSERT OR UPDATE OR DELETE ON matriz_peligro FOR EACH ROW EXECUTE FUNCTION sigi_hija_de_borrador('matriz_riesgo', 'matriz_id');
CREATE TRIGGER matriz_maquina_borrador BEFORE INSERT OR UPDATE OR DELETE ON matriz_maquina FOR EACH ROW EXECUTE FUNCTION sigi_hija_de_borrador('matriz_riesgo', 'matriz_id');
CREATE TRIGGER procedimiento_maquina_borrador BEFORE INSERT OR UPDATE OR DELETE ON procedimiento_maquina FOR EACH ROW EXECUTE FUNCTION sigi_hija_de_borrador('procedimiento_trabajo', 'procedimiento_id');

-- ---------------------------------------------------------------------
-- Ficha de energías peligrosas y puntos de aislamiento (sección 10)
-- ---------------------------------------------------------------------
CREATE TABLE maquina_ficha_loto (
  maquina_id     uuid PRIMARY KEY REFERENCES maquina(id) ON DELETE RESTRICT,
  energias       text[] NOT NULL DEFAULT '{}'
                 CHECK (energias <@ ARRAY['ELECTRICA', 'NEUMATICA', 'HIDRAULICA', 'MECANICA', 'TERMICA', 'ALMACENADA', 'QUIMICA', 'GRAVITACIONAL', 'OTRA']),
  otras_energias text CHECK (otras_energias IS NULL OR length(otras_energias) <= 500),
  observaciones  text CHECK (observaciones IS NULL OR length(observaciones) <= 4000),
  -- Cuando prevención la marca obligatoria, el LOTO de la máquina se registra por punto de aislamiento (etapa 5, parte 2).
  obligatoria    boolean NOT NULL DEFAULT false,
  actualizada_por uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  revisada_por   uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  revisada_en    timestamptz,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ficha_revision_ck CHECK ((revisada_por IS NULL) = (revisada_en IS NULL))
);

CREATE TABLE punto_aislamiento (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  maquina_id          uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  codigo              text NOT NULL CHECK (codigo ~ '^[A-Za-z0-9._/-]{1,40}$'),
  orden               integer NOT NULL DEFAULT 1 CHECK (orden >= 1),
  ubicacion           text NOT NULL CHECK (length(trim(ubicacion)) BETWEEN 2 AND 300),
  descripcion         text NOT NULL CHECK (length(trim(descripcion)) BETWEEN 2 AND 1000),
  tipo_energia        text NOT NULL CHECK (tipo_energia IN ('ELECTRICA', 'NEUMATICA', 'HIDRAULICA', 'MECANICA', 'TERMICA', 'ALMACENADA', 'QUIMICA', 'GRAVITACIONAL', 'OTRA')),
  dispositivo         text NOT NULL CHECK (length(trim(dispositivo)) BETWEEN 2 AND 300),
  foto_id             uuid REFERENCES archivo(id) ON DELETE RESTRICT,
  instrucciones       text NOT NULL CHECK (length(trim(instrucciones)) BETWEEN 3 AND 4000),
  metodo_verificacion text NOT NULL CHECK (length(trim(metodo_verificacion)) BETWEEN 3 AND 2000),
  activo              boolean NOT NULL DEFAULT true,
  creado_por          uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en           timestamptz NOT NULL DEFAULT now(),
  actualizado_en      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX punto_aislamiento_codigo_uk ON punto_aislamiento(maquina_id, lower(codigo)) WHERE activo;
CREATE INDEX punto_aislamiento_maquina_idx ON punto_aislamiento(maquina_id, orden);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['matriz_riesgo', 'procedimiento_trabajo', 'maquina_ficha_loto', 'punto_aislamiento'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['matriz_riesgo', 'matriz_peligro', 'matriz_maquina', 'procedimiento_trabajo', 'procedimiento_maquina', 'maquina_ficha_loto', 'punto_aislamiento'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['maquina_ficha_loto', 'punto_aislamiento'] LOOP
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- Ejecutores de una orden y su matriz y procedimiento (pedido de Luis Sibada: quienes figuran en la carta Gantt
-- ven sus trabajos, reciben el aviso y ven la matriz de riesgo y el procedimiento de prevención).
-- ---------------------------------------------------------------------
CREATE TABLE orden_ejecutor (
  orden_id     uuid NOT NULL REFERENCES orden_trabajo(id) ON DELETE RESTRICT,
  usuario_id   uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  asignado_por uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  asignado_en  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (orden_id, usuario_id)
);
CREATE INDEX orden_ejecutor_usuario_idx ON orden_ejecutor(usuario_id);
CREATE TRIGGER orden_ejecutor_auditoria AFTER INSERT OR UPDATE OR DELETE ON orden_ejecutor FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- Se asocia la "familia" del documento (siempre se muestra la versión vigente); al iniciar el trabajo se guarda
-- qué versión exacta estaba vigente, para la trazabilidad.
ALTER TABLE orden_trabajo
  ADD COLUMN matriz_familia_id uuid,
  ADD COLUMN procedimiento_familia_id uuid,
  ADD COLUMN matriz_aplicada_id uuid REFERENCES matriz_riesgo(id) ON DELETE RESTRICT,
  ADD COLUMN procedimiento_aplicado_id uuid REFERENCES procedimiento_trabajo(id) ON DELETE RESTRICT;
ALTER TABLE plan_preventivo
  ADD COLUMN matriz_familia_id uuid,
  ADD COLUMN procedimiento_familia_id uuid;
