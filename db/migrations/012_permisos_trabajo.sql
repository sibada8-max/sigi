-- 0.5.3 · Etapa 5 parte 4: permisos de trabajo por tipo (documento maestro 9.3; decisión 4 aprobada por Luis Sibada, 2026-12-11).
--
-- * Los tipos son configurables por prevención: nombre, si exige LOTO, requisitos que el solicitante confirma,
--   documentos exigidos y vigencia máxima.
-- * Solo un prevencionista (permiso permiso_trabajo.aprobar) autoriza, rechaza o pide correcciones, identificándose.
--   Nunca se autoriza un permiso propio ni uno de un trabajo en el que se participa.
-- * Si el trabajo (falla u orden) tiene un permiso de trabajo vigente que no está autorizado, el trabajo no pasa a ejecución.
-- * Un tipo que exige LOTO solo se autoriza con el permiso LOTO del mismo trabajo ya en curso; su orden queda con LOTO obligatorio.

CREATE TABLE tipo_permiso_trabajo (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo            text NOT NULL UNIQUE CHECK (codigo ~ '^[A-Z0-9_]{2,30}$'),
  nombre            text NOT NULL CHECK (length(trim(nombre)) BETWEEN 3 AND 120),
  descripcion       text CHECK (descripcion IS NULL OR length(descripcion) <= 2000),
  exige_loto        boolean NOT NULL DEFAULT false,
  requisitos        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(requisitos) <= 40),
  documentos        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(documentos) <= 20),
  vigencia_horas    integer NOT NULL DEFAULT 12 CHECK (vigencia_horas BETWEEN 1 AND 168),
  activo            boolean NOT NULL DEFAULT true,
  creado_por        uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en         timestamptz NOT NULL DEFAULT now(),
  actualizado_en    timestamptz NOT NULL DEFAULT now()
);

INSERT INTO tipo_permiso_trabajo (codigo, nombre, exige_loto, requisitos, vigencia_horas) VALUES
  ('ELECTRICO', 'Trabajo eléctrico', true, ARRAY['Personal calificado y autorizado para trabajo eléctrico', 'EPP dieléctrico en buen estado', 'Herramientas aisladas revisadas', 'Área señalizada'], 12),
  ('MECANICO', 'Trabajo mecánico', true, ARRAY['Energías mecánica, neumática e hidráulica aisladas', 'Partes móviles detenidas y aseguradas', 'EPP según matriz de riesgo', 'Área señalizada'], 12),
  ('CALIENTE', 'Trabajo en caliente', false, ARRAY['Área libre de materiales combustibles en 10 m', 'Extintor disponible en el lugar', 'Vigía de fuego designado', 'Revisión del área 30 minutos después de terminar'], 8),
  ('ALTURA', 'Trabajo en altura', false, ARRAY['Arnés y línea de vida revisados', 'Punto de anclaje certificado', 'Andamio o plataforma inspeccionado', 'Área inferior delimitada'], 8),
  ('CONFINADO', 'Espacio confinado', false, ARRAY['Medición de atmósfera (O2, gases inflamables y tóxicos) registrada', 'Ventilación disponible', 'Vigía permanente en el acceso', 'Plan de rescate y comunicación definidos'], 8),
  ('EXCAVACION', 'Excavación', false, ARRAY['Interferencias subterráneas verificadas', 'Taludes o entibación según profundidad', 'Accesos y salidas habilitados', 'Área delimitada'], 12),
  ('OTRO', 'Otros', false, ARRAY['Riesgos evaluados con la matriz correspondiente', 'EPP según matriz de riesgo'], 12);

CREATE TABLE permiso_trabajo (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo              text NOT NULL UNIQUE,
  tipo_id             uuid NOT NULL REFERENCES tipo_permiso_trabajo(id) ON DELETE RESTRICT,
  maquina_id          uuid REFERENCES maquina(id) ON DELETE RESTRICT,
  solicitud_id        uuid REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT,
  orden_id            uuid REFERENCES orden_trabajo(id) ON DELETE RESTRICT,
  descripcion         text NOT NULL CHECK (length(trim(descripcion)) BETWEEN 3 AND 2000),
  ubicacion           text CHECK (ubicacion IS NULL OR length(ubicacion) <= 300),
  inicio_previsto     timestamptz NOT NULL,
  fin_previsto        timestamptz NOT NULL,
  -- Requisitos del tipo, copiados al solicitar, con la confirmación del solicitante: [{"requisito": "...", "cumple": true}]
  requisitos          jsonb NOT NULL DEFAULT '[]',
  estado              text NOT NULL DEFAULT 'SOLICITADO' CHECK (estado IN ('SOLICITADO', 'CORRECCION', 'AUTORIZADO', 'RECHAZADO', 'CERRADO', 'ANULADO')),
  solicitado_por      uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  solicitado_en       timestamptz NOT NULL DEFAULT clock_timestamp(),
  correccion_motivo   text,
  correccion_por      uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  correccion_en       timestamptz,
  autorizado_por      uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  autorizado_en       timestamptz,
  autorizado_hasta    timestamptz,
  observaciones_prevencion text,
  rechazado_por       uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  rechazado_en        timestamptz,
  motivo_rechazo      text,
  cerrado_por         uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  cerrado_en          timestamptz,
  observaciones_cierre text,
  creado_en           timestamptz NOT NULL DEFAULT now(),
  actualizado_en      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permiso_trabajo_trabajo_ck CHECK (solicitud_id IS NULL OR orden_id IS NULL),
  CONSTRAINT permiso_trabajo_fechas_ck CHECK (fin_previsto > inicio_previsto),
  CONSTRAINT permiso_trabajo_autorizado_ck CHECK ((estado = 'AUTORIZADO') <= (autorizado_por IS NOT NULL AND autorizado_hasta IS NOT NULL)),
  CONSTRAINT permiso_trabajo_rechazo_ck CHECK ((estado = 'RECHAZADO') = (rechazado_por IS NOT NULL)),
  CONSTRAINT permiso_trabajo_cierre_ck CHECK ((estado IN ('CERRADO', 'ANULADO')) = (cerrado_por IS NOT NULL))
);
CREATE INDEX permiso_trabajo_solicitud_idx ON permiso_trabajo(solicitud_id) WHERE solicitud_id IS NOT NULL;
CREATE INDEX permiso_trabajo_orden_idx ON permiso_trabajo(orden_id) WHERE orden_id IS NOT NULL;
CREATE INDEX permiso_trabajo_estado_idx ON permiso_trabajo(estado, solicitado_en);

CREATE TABLE permiso_trabajo_archivo (
  permiso_trabajo_id uuid NOT NULL REFERENCES permiso_trabajo(id) ON DELETE RESTRICT,
  archivo_id         uuid NOT NULL REFERENCES archivo(id) ON DELETE RESTRICT,
  descripcion        text NOT NULL CHECK (length(trim(descripcion)) BETWEEN 1 AND 200),
  agregado_por       uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  agregado_en        timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (permiso_trabajo_id, archivo_id)
);

CREATE TABLE permiso_trabajo_trabajador (
  permiso_trabajo_id uuid NOT NULL REFERENCES permiso_trabajo(id) ON DELETE RESTRICT,
  usuario_id         uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  PRIMARY KEY (permiso_trabajo_id, usuario_id)
);

-- Reglas del permiso en la base de datos (la API las aplica antes y explica; esto es la red de seguridad).
CREATE OR REPLACE FUNCTION sigi_permiso_trabajo_control() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t record;
BEGIN
  SELECT * FROM tipo_permiso_trabajo WHERE id = NEW.tipo_id INTO t;
  IF TG_OP = 'INSERT' THEN
    IF NEW.estado <> 'SOLICITADO' THEN RAISE EXCEPTION 'Un permiso de trabajo nace solicitado' USING ERRCODE = '23514'; END IF;
    IF NOT t.activo THEN RAISE EXCEPTION 'El tipo de permiso está inactivo' USING ERRCODE = '23514'; END IF;
    IF t.exige_loto AND NEW.solicitud_id IS NULL AND NEW.orden_id IS NULL THEN
      RAISE EXCEPTION 'Este tipo de permiso exige LOTO: asócielo a una falla o a una orden de trabajo' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.estado IN ('RECHAZADO', 'CERRADO', 'ANULADO') THEN
    RAISE EXCEPTION 'Un permiso de trabajo rechazado, cerrado o anulado no se modifica' USING ERRCODE = '23514';
  END IF;
  IF NEW.tipo_id <> OLD.tipo_id OR NEW.solicitado_por <> OLD.solicitado_por OR NEW.solicitado_en <> OLD.solicitado_en OR NEW.codigo <> OLD.codigo
     OR NEW.solicitud_id IS DISTINCT FROM OLD.solicitud_id OR NEW.orden_id IS DISTINCT FROM OLD.orden_id THEN
    RAISE EXCEPTION 'El tipo, el solicitante y el trabajo del permiso no se cambian' USING ERRCODE = '23514';
  END IF;
  IF OLD.estado = 'AUTORIZADO' AND NEW.estado = 'AUTORIZADO' AND (NEW.descripcion <> OLD.descripcion OR NEW.requisitos <> OLD.requisitos
     OR NEW.inicio_previsto <> OLD.inicio_previsto OR NEW.fin_previsto <> OLD.fin_previsto OR NEW.autorizado_por <> OLD.autorizado_por
     OR NEW.autorizado_en <> OLD.autorizado_en OR NEW.autorizado_hasta <> OLD.autorizado_hasta) THEN
    RAISE EXCEPTION 'Un permiso autorizado no se altera: ciérrelo y solicite uno nuevo' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado = 'AUTORIZADO' AND OLD.estado <> 'AUTORIZADO' THEN
    IF OLD.estado <> 'SOLICITADO' THEN RAISE EXCEPTION 'Solo se autoriza un permiso solicitado (corregido)' USING ERRCODE = '23514'; END IF;
    IF NOT sigi_tiene_permiso(NEW.autorizado_por, 'permiso_trabajo.aprobar') THEN
      RAISE EXCEPTION 'Solo prevención autoriza permisos de trabajo' USING ERRCODE = '42501';
    END IF;
    IF NEW.autorizado_por = NEW.solicitado_por OR EXISTS (SELECT 1 FROM permiso_trabajo_trabajador w WHERE w.permiso_trabajo_id = NEW.id AND w.usuario_id = NEW.autorizado_por) THEN
      RAISE EXCEPTION 'Quien solicita o trabaja bajo el permiso no lo autoriza' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.requisitos) r WHERE NOT coalesce((r->>'cumple')::boolean, false)) THEN
      RAISE EXCEPTION 'Hay requisitos del permiso sin confirmar' USING ERRCODE = '23514';
    END IF;
    IF t.exige_loto AND NOT EXISTS (SELECT 1 FROM permiso_loto p WHERE p.retiro_declarado_en IS NULL
         AND ((NEW.solicitud_id IS NOT NULL AND p.solicitud_id = NEW.solicitud_id) OR (NEW.orden_id IS NOT NULL AND p.id = sigi_permiso_activo_orden(NEW.orden_id)))) THEN
      RAISE EXCEPTION 'Este tipo de permiso exige LOTO: el trabajo debe tener su permiso LOTO en curso antes de autorizar' USING ERRCODE = '23514';
    END IF;
    IF NEW.autorizado_hasta > NEW.autorizado_en + make_interval(hours => t.vigencia_horas) THEN
      RAISE EXCEPTION 'La vigencia supera el máximo del tipo de permiso (% h)', t.vigencia_horas USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.estado IN ('CORRECCION', 'RECHAZADO') AND OLD.estado <> NEW.estado AND OLD.estado <> 'SOLICITADO' THEN
    RAISE EXCEPTION 'Solo se rechaza o devuelve un permiso solicitado' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado IN ('CORRECCION', 'RECHAZADO') AND OLD.estado <> NEW.estado
     AND NOT sigi_tiene_permiso(coalesce(NEW.rechazado_por, NEW.correccion_por), 'permiso_trabajo.aprobar') THEN
    RAISE EXCEPTION 'Solo prevención rechaza o pide corregir permisos de trabajo' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_trabajo_control BEFORE INSERT OR UPDATE ON permiso_trabajo FOR EACH ROW EXECUTE FUNCTION sigi_permiso_trabajo_control();

-- Un trabajo no pasa a ejecución si tiene un permiso de trabajo abierto que no está autorizado y vigente.
CREATE OR REPLACE FUNCTION sigi_permiso_trabajo_pendiente(p_solicitud uuid, p_orden uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT pt.codigo FROM permiso_trabajo pt
   WHERE ((p_solicitud IS NOT NULL AND pt.solicitud_id = p_solicitud) OR (p_orden IS NOT NULL AND pt.orden_id = p_orden))
     AND pt.estado IN ('SOLICITADO', 'CORRECCION', 'AUTORIZADO')
     AND NOT (pt.estado = 'AUTORIZADO' AND pt.autorizado_hasta > clock_timestamp())
   ORDER BY pt.solicitado_en LIMIT 1
$$;

CREATE OR REPLACE FUNCTION sigi_exigir_permiso_trabajo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c text;
BEGIN
  IF TG_TABLE_NAME = 'solicitud_mantenimiento' THEN
    IF NEW.estado = 'TRABAJO_EN_EJECUCION' AND OLD.estado IS DISTINCT FROM NEW.estado THEN c := sigi_permiso_trabajo_pendiente(NEW.id, NULL); END IF;
  ELSIF NEW.estado = 'EN_EJECUCION' AND OLD.estado IS DISTINCT FROM NEW.estado THEN
    c := sigi_permiso_trabajo_pendiente(NULL, NEW.id);
  END IF;
  IF c IS NOT NULL THEN
    RAISE EXCEPTION 'El trabajo no puede iniciar: el permiso de trabajo % no está autorizado por prevención o venció', c USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER solicitud_exigir_permiso_trabajo BEFORE UPDATE OF estado ON solicitud_mantenimiento FOR EACH ROW EXECUTE FUNCTION sigi_exigir_permiso_trabajo();
CREATE TRIGGER orden_exigir_permiso_trabajo BEFORE UPDATE OF estado ON orden_trabajo FOR EACH ROW EXECUTE FUNCTION sigi_exigir_permiso_trabajo();

-- Avisos.
ALTER TABLE notificacion ADD COLUMN permiso_trabajo_id uuid REFERENCES permiso_trabajo(id) ON DELETE RESTRICT;
ALTER TABLE notificacion DROP CONSTRAINT IF EXISTS notificacion_tipo_check;
ALTER TABLE notificacion ADD CONSTRAINT notificacion_tipo_check CHECK (tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SIN_RESPUESTA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO',
  'TECNICO_EN_INTERVENCION', 'REPARACION_FINALIZADA', 'PRODUCCION_REANUDADA', 'SOLICITUD_APOYO', 'SOLICITUD_DERIVADA',
  'SOLICITUD_BLOQUEO', 'BLOQUEOS_TERMINADOS', 'BLOQUEO_RECHAZADO', 'TRABAJO_AUTORIZADO', 'PENDIENTE_PUESTA_EN_MARCHA', 'LOTO_AUTOVERIFICADO',
  'PREVENTIVO_PROXIMO', 'PREVENTIVO_ATRASADO', 'ORDEN_ASIGNADA', 'ORDEN_EJECUTADA', 'RETIRO_EXCEPCIONAL', 'PERMISO_TRABAJO'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tipo_permiso_trabajo', 'permiso_trabajo'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tipo_permiso_trabajo', 'permiso_trabajo', 'permiso_trabajo_archivo', 'permiso_trabajo_trabajador'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;

-- Decisión de Luis Sibada (2026-12-11, "Solo prevencionistas"): el permiso LOTO lo firman solo los prevencionistas.
-- Los supervisores eléctrico y mecánico dejan de tener loto.autorizar; conservan su candado de supervisor y la
-- aprobación de retiros excepcionales. Las fallas sin prevencionista en planta siguen con la autoverificación.
DELETE FROM rol_permiso WHERE permiso_codigo = 'loto.autorizar'
   AND rol_id IN (SELECT id FROM rol WHERE codigo IN ('SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO') AND es_sistema);
