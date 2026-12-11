-- =====================================================================
-- SIGI · Migración 002 · Etapa 2: Producción
-- Tipos de detención, registro de producción, fallas, detenciones,
-- solicitudes de mantenimiento, estados de solicitud y archivos.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Códigos legibles únicos por año (FAL-2026-000001, SOL-2026-000001, ...)
-- ---------------------------------------------------------------------
CREATE TABLE contador_codigo (
  prefijo text NOT NULL,
  anio    integer NOT NULL,
  ultimo  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (prefijo, anio)
);

CREATE OR REPLACE FUNCTION sigi_siguiente_codigo(p_prefijo text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_anio integer := extract(year FROM now())::integer;
  v_n    integer;
BEGIN
  INSERT INTO contador_codigo (prefijo, anio, ultimo) VALUES (p_prefijo, v_anio, 1)
  ON CONFLICT (prefijo, anio) DO UPDATE SET ultimo = contador_codigo.ultimo + 1
  RETURNING ultimo INTO v_n;
  RETURN p_prefijo || '-' || v_anio || '-' || lpad(v_n::text, 6, '0');
END $$;

-- ---------------------------------------------------------------------
-- Tipos de detención (configurables). Distinguen falla técnica de detención operacional (5.3).
-- ---------------------------------------------------------------------
CREATE TABLE tipo_detencion (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo          text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,20}$'),
  nombre          text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 80),
  categoria       text NOT NULL CHECK (categoria IN ('TECNICA', 'OPERACIONAL')),
  especialidad_id uuid REFERENCES especialidad(id) ON DELETE RESTRICT,
  -- SIEMPRE: crea solicitud de mantenimiento; NUNCA: no crea; OPCIONAL: decide quien reporta.
  solicitud_modo  text NOT NULL CHECK (solicitud_modo IN ('SIEMPRE', 'NUNCA', 'OPCIONAL')),
  orden           integer NOT NULL DEFAULT 100,
  activo          boolean NOT NULL DEFAULT true,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tipo_detencion_codigo_uk UNIQUE (codigo),
  CONSTRAINT tipo_detencion_tecnica_ck CHECK (categoria = 'OPERACIONAL' OR solicitud_modo <> 'NUNCA')
);

-- ---------------------------------------------------------------------
-- Archivos (fotografías y evidencias). El contenido se guarda fuera de la base, con hash SHA-256.
-- ---------------------------------------------------------------------
CREATE TABLE archivo (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre_original text NOT NULL,
  tipo_mime       text NOT NULL,
  tamano_bytes    integer NOT NULL CHECK (tamano_bytes > 0),
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  ruta            text NOT NULL,
  subido_por      uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  subido_en       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT archivo_ruta_uk UNIQUE (ruta)
);

-- ---------------------------------------------------------------------
-- Registro de producción (5.2)
-- ---------------------------------------------------------------------
CREATE TABLE registro_produccion (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  maquina_id        uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  turno_id          uuid REFERENCES turno(id) ON DELETE RESTRICT,
  fecha_turno       date NOT NULL,
  operador_id       uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  hora_inicio       timestamptz NOT NULL,         -- declarada por el operador (validada contra la hora del servidor)
  hora_fin          timestamptz,                  -- hora del servidor al cerrar
  contador_inicial  numeric(14,2) CHECK (contador_inicial >= 0),
  contador_final    numeric(14,2) CHECK (contador_final >= 0),
  volumen_producido numeric(14,2) CHECK (volumen_producido >= 0),
  unidad            text NOT NULL DEFAULT 'unidades',
  observaciones     text,
  origen_datos      text NOT NULL DEFAULT 'MANUAL' CHECK (origen_datos IN ('MANUAL', 'PLC', 'SCADA')),
  cerrado_por       uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en         timestamptz NOT NULL DEFAULT now(),
  actualizado_en    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT registro_fin_ck CHECK (hora_fin IS NULL OR hora_fin > hora_inicio),
  CONSTRAINT registro_contadores_ck CHECK (contador_final IS NULL OR contador_inicial IS NULL OR contador_final >= contador_inicial),
  CONSTRAINT registro_volumen_ck CHECK (
    contador_final IS NULL OR contador_inicial IS NULL OR volumen_producido IS NULL
    OR volumen_producido = contador_final - contador_inicial),
  CONSTRAINT registro_cierre_ck CHECK (hora_fin IS NULL OR (volumen_producido IS NOT NULL AND cerrado_por IS NOT NULL))
);
-- Un solo registro abierto por máquina.
CREATE UNIQUE INDEX registro_abierto_uk ON registro_produccion(maquina_id) WHERE hora_fin IS NULL;
CREATE INDEX registro_maquina_idx ON registro_produccion(maquina_id, hora_inicio);
CREATE INDEX registro_turno_idx ON registro_produccion(fecha_turno, turno_id);

-- ---------------------------------------------------------------------
-- Detenciones (paradas): periodo en que la máquina estuvo detenida.
-- Una sola detención abierta por máquina: los reportes simultáneos se agregan a la misma,
-- así el tiempo de detención nunca se cuenta dos veces (16.2).
-- ---------------------------------------------------------------------
CREATE TABLE detencion (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo          text NOT NULL,
  maquina_id      uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  -- Categoría con la que se abrió (técnica u operacional). Se conserva como dato histórico.
  categoria       text NOT NULL CHECK (categoria IN ('TECNICA', 'OPERACIONAL')),
  inicio          timestamptz NOT NULL DEFAULT now(),
  fin             timestamptz,
  periodo         tstzrange GENERATED ALWAYS AS (tstzrange(inicio, fin, '[)')) STORED,
  cerrada_por     uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  motivo_cierre   text,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT detencion_codigo_uk UNIQUE (codigo),
  CONSTRAINT detencion_fin_ck CHECK (fin IS NULL OR fin > inicio),
  CONSTRAINT detencion_cierre_ck CHECK (fin IS NULL OR cerrada_por IS NOT NULL)
);
CREATE UNIQUE INDEX detencion_abierta_uk ON detencion(maquina_id) WHERE fin IS NULL;
CREATE INDEX detencion_periodo_idx ON detencion USING gist (maquina_id, periodo);

-- ---------------------------------------------------------------------
-- Fallas / notificaciones de detención (5.3). Cada reporte queda como registro histórico (21.2).
-- ---------------------------------------------------------------------
CREATE TABLE falla (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo                 text NOT NULL,
  maquina_id             uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  tipo_detencion_id      uuid NOT NULL REFERENCES tipo_detencion(id) ON DELETE RESTRICT,
  categoria              text NOT NULL CHECK (categoria IN ('TECNICA', 'OPERACIONAL')),
  descripcion            text NOT NULL CHECK (length(trim(descripcion)) BETWEEN 3 AND 2000),
  prioridad              text NOT NULL CHECK (prioridad IN ('BAJA', 'MEDIA', 'ALTA', 'CRITICA')),
  estado_maquina         text NOT NULL CHECK (estado_maquina IN ('DETENIDA', 'OPERANDO_RESTRINGIDA', 'OPERANDO')),
  observaciones          text,
  requiere_mantenimiento boolean NOT NULL,
  foto_id                uuid REFERENCES archivo(id) ON DELETE RESTRICT,
  detencion_id           uuid REFERENCES detencion(id) ON DELETE RESTRICT,
  registro_produccion_id uuid REFERENCES registro_produccion(id) ON DELETE RESTRICT,
  turno_id               uuid REFERENCES turno(id) ON DELETE RESTRICT,
  reportado_por          uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  reportado_en           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT falla_codigo_uk UNIQUE (codigo),
  CONSTRAINT falla_detenida_ck CHECK ((estado_maquina = 'DETENIDA') = (detencion_id IS NOT NULL))
);
CREATE INDEX falla_maquina_idx ON falla(maquina_id, reportado_en DESC);
CREATE INDEX falla_tipo_idx ON falla(tipo_detencion_id, reportado_en);

-- La hora de reporte es siempre la del servidor.
CREATE OR REPLACE FUNCTION sigi_falla_hora_servidor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.reportado_en := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER falla_hora_servidor BEFORE INSERT ON falla FOR EACH ROW EXECUTE FUNCTION sigi_falla_hora_servidor();

-- Una falla registrada no se modifica: las correcciones se hacen con eventos posteriores.
CREATE TRIGGER falla_inmutable BEFORE UPDATE OR DELETE ON falla FOR EACH ROW EXECUTE FUNCTION sigi_solo_insercion();

-- ---------------------------------------------------------------------
-- Estados de solicitud (16.1), configurables, y transiciones permitidas.
-- ---------------------------------------------------------------------
CREATE TABLE estado_solicitud (
  codigo      text PRIMARY KEY CHECK (codigo ~ '^[A-Z_]{3,40}$'),
  nombre      text NOT NULL,
  orden       integer NOT NULL,
  obligatorio boolean NOT NULL DEFAULT false,
  es_espera   boolean NOT NULL DEFAULT false,   -- pausa: no suma a reparación efectiva
  es_final    boolean NOT NULL DEFAULT false,
  activo      boolean NOT NULL DEFAULT true
);

CREATE TABLE transicion_estado (
  desde text NOT NULL REFERENCES estado_solicitud(codigo) ON DELETE RESTRICT,
  hasta text NOT NULL REFERENCES estado_solicitud(codigo) ON DELETE RESTRICT,
  PRIMARY KEY (desde, hasta),
  CONSTRAINT transicion_distinta_ck CHECK (desde <> hasta)
);

INSERT INTO estado_solicitud (codigo, nombre, orden, obligatorio, es_espera, es_final) VALUES
  ('FALLA_REPORTADA',           'Falla reportada',               1,  true,  false, false),
  ('TECNICO_NOTIFICADO',        'Técnico notificado',            2,  false, false, false),
  ('SOLICITUD_RECONOCIDA',      'Solicitud reconocida',          3,  false, false, false),
  ('TECNICO_ASIGNADO',          'Técnico asignado',              4,  true,  false, false),
  ('TECNICO_EN_CAMINO',         'Técnico en camino',             5,  false, false, false),
  ('TECNICO_EN_LUGAR',          'Técnico en lugar',              6,  true,  false, false),
  ('DIAGNOSTICO',               'Diagnóstico',                   7,  false, false, false),
  ('ESPERA_AUTORIZACION',       'Espera de autorización',        8,  false, true,  false),
  ('ESPERA_REPUESTOS',          'Espera de repuestos',           9,  false, true,  false),
  ('ESPERA_BLOQUEO',            'Espera de bloqueo',             10, false, true,  false),
  ('TRABAJO_EN_EJECUCION',      'Trabajo en ejecución',          11, true,  false, false),
  ('REPARACION_TERMINADA',      'Reparación terminada',          12, true,  false, false),
  ('PENDIENTE_PUESTA_EN_MARCHA','Pendiente de puesta en marcha', 13, false, false, false),
  ('MAQUINA_OPERATIVA',         'Máquina operativa',             14, true,  false, false),
  ('SOLICITUD_CERRADA',         'Solicitud cerrada',             15, true,  false, true);

-- Transiciones base: avance al siguiente estado y saltos permitidos de estados no obligatorios.
-- Se aplican en la etapa 3 (flujo del técnico); quedan configurables desde ya.
INSERT INTO transicion_estado (desde, hasta) VALUES
  ('FALLA_REPORTADA', 'TECNICO_NOTIFICADO'), ('FALLA_REPORTADA', 'TECNICO_ASIGNADO'),
  ('TECNICO_NOTIFICADO', 'SOLICITUD_RECONOCIDA'), ('TECNICO_NOTIFICADO', 'TECNICO_ASIGNADO'),
  ('SOLICITUD_RECONOCIDA', 'TECNICO_ASIGNADO'),
  ('TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO'), ('TECNICO_ASIGNADO', 'TECNICO_EN_LUGAR'),
  ('TECNICO_EN_CAMINO', 'TECNICO_EN_LUGAR'),
  ('TECNICO_EN_LUGAR', 'DIAGNOSTICO'), ('TECNICO_EN_LUGAR', 'TRABAJO_EN_EJECUCION'),
  ('DIAGNOSTICO', 'ESPERA_AUTORIZACION'), ('DIAGNOSTICO', 'ESPERA_REPUESTOS'), ('DIAGNOSTICO', 'ESPERA_BLOQUEO'),
  ('DIAGNOSTICO', 'TRABAJO_EN_EJECUCION'),
  ('ESPERA_AUTORIZACION', 'DIAGNOSTICO'), ('ESPERA_AUTORIZACION', 'TRABAJO_EN_EJECUCION'),
  ('ESPERA_REPUESTOS', 'DIAGNOSTICO'), ('ESPERA_REPUESTOS', 'TRABAJO_EN_EJECUCION'),
  ('ESPERA_BLOQUEO', 'TRABAJO_EN_EJECUCION'),
  ('TRABAJO_EN_EJECUCION', 'ESPERA_AUTORIZACION'), ('TRABAJO_EN_EJECUCION', 'ESPERA_REPUESTOS'),
  ('TRABAJO_EN_EJECUCION', 'ESPERA_BLOQUEO'), ('TRABAJO_EN_EJECUCION', 'REPARACION_TERMINADA'),
  ('REPARACION_TERMINADA', 'PENDIENTE_PUESTA_EN_MARCHA'), ('REPARACION_TERMINADA', 'MAQUINA_OPERATIVA'),
  ('PENDIENTE_PUESTA_EN_MARCHA', 'MAQUINA_OPERATIVA'),
  ('MAQUINA_OPERATIVA', 'SOLICITUD_CERRADA');

-- ---------------------------------------------------------------------
-- Solicitudes de mantenimiento: eje de la trazabilidad de una intervención (sección 1).
-- ---------------------------------------------------------------------
CREATE TABLE solicitud_mantenimiento (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo          text NOT NULL,
  falla_id        uuid NOT NULL REFERENCES falla(id) ON DELETE RESTRICT,
  maquina_id      uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  prioridad       text NOT NULL CHECK (prioridad IN ('BAJA', 'MEDIA', 'ALTA', 'CRITICA')),
  estado          text NOT NULL REFERENCES estado_solicitud(codigo) ON DELETE RESTRICT,
  descripcion     text NOT NULL,
  creada_por      uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creada_en       timestamptz NOT NULL DEFAULT now(),
  cerrada_en      timestamptz,
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solicitud_codigo_uk UNIQUE (codigo),
  CONSTRAINT solicitud_falla_uk UNIQUE (falla_id)
);
CREATE INDEX solicitud_abierta_idx ON solicitud_mantenimiento(maquina_id) WHERE cerrada_en IS NULL;
CREATE INDEX solicitud_estado_idx ON solicitud_mantenimiento(estado, prioridad, creada_en);

-- Una solicitud puede requerir varias especialidades (21.18).
CREATE TABLE solicitud_especialidad (
  solicitud_id    uuid NOT NULL REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT,
  especialidad_id uuid NOT NULL REFERENCES especialidad(id) ON DELETE RESTRICT,
  PRIMARY KEY (solicitud_id, especialidad_id)
);

ALTER TABLE evento ADD CONSTRAINT evento_solicitud_fk
  FOREIGN KEY (solicitud_id) REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT;
CREATE INDEX evento_solicitud_idx ON evento(solicitud_id, ocurrido_en) WHERE solicitud_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- Tiempo detenido de una máquina dentro de una ventana, uniendo periodos superpuestos.
-- Las detenciones abiertas cuentan hasta el momento de la consulta.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sigi_segundos_detenido(p_maquina uuid, p_desde timestamptz, p_hasta timestamptz)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(extract(epoch FROM upper(r) - lower(r))), 0)
    FROM unnest(
      (SELECT range_agg(tstzrange(d.inicio, COALESCE(d.fin, now()), '[)'))
         FROM detencion d
        WHERE d.maquina_id = p_maquina
          AND tstzrange(d.inicio, COALESCE(d.fin, now()), '[)') && tstzrange(p_desde, p_hasta, '[)'))
      * tstzmultirange(tstzrange(p_desde, p_hasta, '[)'))
    ) AS r
$$;

-- ---------------------------------------------------------------------
-- Auditoría, marcas de actualización y prohibición de borrado
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tipo_detencion', 'registro_produccion', 'detencion', 'solicitud_mantenimiento'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tipo_detencion', 'registro_produccion', 'detencion', 'solicitud_mantenimiento',
                           'solicitud_especialidad', 'falla', 'archivo', 'estado_solicitud', 'transicion_estado'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tipo_detencion', 'registro_produccion', 'detencion', 'solicitud_mantenimiento', 'archivo'] LOOP
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;
