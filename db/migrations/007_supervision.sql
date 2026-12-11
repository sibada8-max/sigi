-- =====================================================================
-- SIGI · Migración 007 · Etapa 4: Supervisión
-- Asignación de técnicos por supervisión y cambio de prioridad con trazabilidad.
-- =====================================================================

-- Quién asignó la intervención (NULL: el técnico la aceptó o la tomó por su cuenta).
ALTER TABLE intervencion ADD COLUMN asignada_por uuid REFERENCES usuario(id) ON DELETE RESTRICT;

-- Decisión de planta (Luis Sibada, 2026-12-11): el Administrador General no acepta solicitudes de reparación.
-- Se quita el permiso del perfil inicial ADMIN; puede verlas, asignarlas (solicitud.asignar) y supervisarlas.
DELETE FROM rol_permiso WHERE permiso_codigo = 'solicitud.atender' AND rol_id IN (SELECT id FROM rol WHERE codigo = 'ADMIN' AND es_sistema);

-- =====================================================================
-- Mantenimiento preventivo y planificado (sección 13)
-- =====================================================================

-- Lecturas de horómetro y contador de ciclos por máquina (frecuencias por horas de funcionamiento o ciclos).
-- Mientras no exista integración con PLC (etapa 8) se registran manualmente; nunca disminuyen.
CREATE TABLE maquina_lectura (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  maquina_id    uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  tipo          text NOT NULL CHECK (tipo IN ('HORAS', 'CICLOS')),
  valor         numeric(14,2) NOT NULL CHECK (valor >= 0),
  origen        text NOT NULL DEFAULT 'MANUAL' CHECK (origen IN ('MANUAL', 'PLC', 'SCADA')),
  observaciones text,
  registrada_por uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  registrada_en timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX maquina_lectura_idx ON maquina_lectura(maquina_id, tipo, registrada_en DESC);

CREATE OR REPLACE FUNCTION sigi_lectura_creciente() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_ultimo numeric;
BEGIN
  NEW.registrada_en := clock_timestamp();
  SELECT valor INTO v_ultimo FROM maquina_lectura WHERE maquina_id = NEW.maquina_id AND tipo = NEW.tipo ORDER BY registrada_en DESC LIMIT 1;
  IF v_ultimo IS NOT NULL AND NEW.valor < v_ultimo THEN
    RAISE EXCEPTION 'La lectura (%) no puede ser menor que la anterior (%)', NEW.valor, v_ultimo USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER maquina_lectura_creciente BEFORE INSERT ON maquina_lectura FOR EACH ROW EXECUTE FUNCTION sigi_lectura_creciente();

-- Plan preventivo: tarea recurrente sobre una máquina.
CREATE TABLE plan_preventivo (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo             text NOT NULL,
  maquina_id         uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  titulo             text NOT NULL CHECK (length(trim(titulo)) BETWEEN 3 AND 200),
  descripcion        text,
  especialidad_id    uuid REFERENCES especialidad(id) ON DELETE RESTRICT,
  responsable_id     uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  frecuencia         text NOT NULL CHECK (frecuencia IN ('DIARIA', 'SEMANAL', 'MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL', 'HORAS', 'CICLOS')),
  intervalo          integer NOT NULL DEFAULT 1 CHECK (intervalo BETWEEN 1 AND 1000000),  -- cada N periodos, horas o ciclos
  duracion_estimada_min integer NOT NULL CHECK (duracion_estimada_min BETWEEN 1 AND 10080),
  requiere_loto      boolean NOT NULL DEFAULT true,
  proxima_fecha      date,              -- frecuencias de calendario
  contador_base      numeric(14,2),     -- horas o ciclos: lectura de la última ejecución
  aviso_dias         integer NOT NULL DEFAULT 3 CHECK (aviso_dias BETWEEN 0 AND 60),
  procedimiento_id   uuid REFERENCES archivo(id) ON DELETE RESTRICT,
  activo             boolean NOT NULL DEFAULT true,
  creado_por         uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en          timestamptz NOT NULL DEFAULT now(),
  actualizado_en     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_preventivo_codigo_uk UNIQUE (codigo),
  CONSTRAINT plan_preventivo_programa_ck CHECK (
    (frecuencia IN ('HORAS', 'CICLOS') AND contador_base IS NOT NULL) OR (frecuencia NOT IN ('HORAS', 'CICLOS') AND proxima_fecha IS NOT NULL))
);
CREATE INDEX plan_preventivo_maquina_idx ON plan_preventivo(maquina_id) WHERE activo;

-- Orden de trabajo generada desde un plan (o creada manualmente). Su ejecución queda registrada con hora del servidor.
CREATE TABLE orden_trabajo (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo             text NOT NULL,
  plan_id            uuid REFERENCES plan_preventivo(id) ON DELETE RESTRICT,
  maquina_id         uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  tipo               text NOT NULL DEFAULT 'PREVENTIVA' CHECK (tipo IN ('PREVENTIVA', 'PROGRAMADA')),
  titulo             text NOT NULL,
  descripcion        text,
  especialidad_id    uuid REFERENCES especialidad(id) ON DELETE RESTRICT,
  responsable_id     uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  fecha_programada   date NOT NULL,
  duracion_estimada_min integer NOT NULL CHECK (duracion_estimada_min BETWEEN 1 AND 10080),
  requiere_loto      boolean NOT NULL,
  estado             text NOT NULL DEFAULT 'PROGRAMADA' CHECK (estado IN ('PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION', 'EJECUTADA', 'INCUMPLIDA', 'ANULADA')),
  iniciada_por       uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  iniciada_en        timestamptz,
  ejecutada_por      uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  ejecutada_en       timestamptz,
  trabajo_realizado  text,
  observaciones      text,
  contador_valor     numeric(14,2),
  motivo_cierre      text,              -- incumplimiento o anulación
  cerrada_por        uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  reprogramada_desde uuid REFERENCES orden_trabajo(id) ON DELETE RESTRICT,
  aviso_proximo_en   timestamptz,
  aviso_atraso_en    timestamptz,
  creada_por         uuid REFERENCES usuario(id) ON DELETE RESTRICT,   -- NULL: generada por SIGI desde el plan
  creada_en          timestamptz NOT NULL DEFAULT now(),
  actualizado_en     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orden_trabajo_codigo_uk UNIQUE (codigo),
  CONSTRAINT orden_inicio_ck CHECK ((iniciada_en IS NULL) = (iniciada_por IS NULL)),
  CONSTRAINT orden_ejecucion_ck CHECK (estado <> 'EJECUTADA' OR (ejecutada_en IS NOT NULL AND ejecutada_por IS NOT NULL AND iniciada_en IS NOT NULL
                                        AND length(trim(coalesce(trabajo_realizado, ''))) >= 3)),
  CONSTRAINT orden_cierre_ck CHECK (estado NOT IN ('INCUMPLIDA', 'ANULADA') OR (cerrada_por IS NOT NULL AND length(trim(coalesce(motivo_cierre, ''))) >= 3))
);
-- Una sola orden abierta por plan: la siguiente se genera al cerrar la anterior.
CREATE UNIQUE INDEX orden_trabajo_plan_abierta_uk ON orden_trabajo(plan_id) WHERE estado IN ('PROGRAMADA', 'ESPERA_BLOQUEO', 'EN_EJECUCION');
CREATE INDEX orden_trabajo_fecha_idx ON orden_trabajo(fecha_programada, estado);
CREATE INDEX orden_trabajo_responsable_idx ON orden_trabajo(responsable_id, fecha_programada);

-- Las órdenes y sus repuestos.
CREATE TABLE orden_repuesto (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  orden_id      uuid NOT NULL REFERENCES orden_trabajo(id) ON DELETE RESTRICT,
  repuesto_id   uuid REFERENCES repuesto(id) ON DELETE RESTRICT,
  descripcion   text NOT NULL,
  cantidad      numeric(12,3) NOT NULL CHECK (cantidad > 0),
  unidad        text NOT NULL,
  registrado_en timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- El permiso LOTO por trabajo cubre también órdenes de trabajo (decisión de Luis Sibada: el preventivo exige el
-- procedimiento LOTO completo con firma de prevención; no se admite la autoverificación).
ALTER TABLE permiso_loto ALTER COLUMN solicitud_id DROP NOT NULL;
ALTER TABLE permiso_loto ADD COLUMN orden_id uuid REFERENCES orden_trabajo(id) ON DELETE RESTRICT;
ALTER TABLE permiso_loto ADD CONSTRAINT permiso_loto_trabajo_ck CHECK (num_nonnulls(solicitud_id, orden_id) = 1);
ALTER TABLE permiso_loto ADD CONSTRAINT permiso_loto_orden_prevencion_ck CHECK (orden_id IS NULL OR modo = 'PREVENCION');
CREATE UNIQUE INDEX permiso_loto_orden_activo_uk ON permiso_loto(orden_id) WHERE retiro_declarado_en IS NULL AND orden_id IS NOT NULL;

-- Una orden que requiere LOTO no pasa a ejecución sin permiso firmado y vigente.
CREATE OR REPLACE FUNCTION sigi_orden_exigir_loto() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.estado = 'EN_EJECUCION' AND OLD.estado IS DISTINCT FROM NEW.estado AND (NEW.requiere_loto OR EXISTS (
       SELECT 1 FROM permiso_loto p WHERE p.orden_id = NEW.id AND p.retiro_declarado_en IS NULL)) AND NOT EXISTS (
       SELECT 1 FROM permiso_loto p WHERE p.orden_id = NEW.id AND p.firmado_en IS NOT NULL AND p.retiro_declarado_en IS NULL) THEN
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
CREATE TRIGGER orden_trabajo_exigir_loto BEFORE UPDATE ON orden_trabajo FOR EACH ROW EXECUTE FUNCTION sigi_orden_exigir_loto();

-- Notificaciones de órdenes de trabajo y de preventivo próximo o atrasado (sección 14).
ALTER TABLE notificacion ADD COLUMN orden_id uuid REFERENCES orden_trabajo(id) ON DELETE RESTRICT;
CREATE INDEX notificacion_orden_idx ON notificacion(orden_id, creada_en) WHERE orden_id IS NOT NULL;
ALTER TABLE notificacion DROP CONSTRAINT IF EXISTS notificacion_tipo_check;
ALTER TABLE notificacion ADD CONSTRAINT notificacion_tipo_check CHECK (tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SIN_RESPUESTA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO',
  'TECNICO_EN_INTERVENCION', 'REPARACION_FINALIZADA', 'PRODUCCION_REANUDADA', 'SOLICITUD_APOYO', 'SOLICITUD_DERIVADA',
  'SOLICITUD_BLOQUEO', 'BLOQUEOS_TERMINADOS', 'BLOQUEO_RECHAZADO', 'TRABAJO_AUTORIZADO', 'PENDIENTE_PUESTA_EN_MARCHA', 'LOTO_AUTOVERIFICADO',
  'PREVENTIVO_PROXIMO', 'PREVENTIVO_ATRASADO', 'ORDEN_ASIGNADA', 'ORDEN_EJECUTADA'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plan_preventivo', 'orden_trabajo'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['plan_preventivo', 'orden_trabajo', 'orden_repuesto', 'maquina_lectura'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;

-- Fecha local de la planta de una máquina (las órdenes se programan por día de planta).
CREATE OR REPLACE FUNCTION sigi_hoy_maquina(p_maquina uuid) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE pl.zona_horaria)::date FROM maquina m JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id
    JOIN planta pl ON pl.id = nv.planta_id WHERE m.id = p_maquina
$$;

-- Siguiente fecha de un plan de calendario.
CREATE OR REPLACE FUNCTION sigi_avanzar_fecha(p_fecha date, p_frecuencia text, p_intervalo integer) RETURNS date LANGUAGE sql IMMUTABLE AS $$
  SELECT (p_fecha + CASE p_frecuencia
    WHEN 'DIARIA' THEN make_interval(days => p_intervalo)
    WHEN 'SEMANAL' THEN make_interval(weeks => p_intervalo)
    WHEN 'MENSUAL' THEN make_interval(months => p_intervalo)
    WHEN 'TRIMESTRAL' THEN make_interval(months => 3 * p_intervalo)
    WHEN 'SEMESTRAL' THEN make_interval(months => 6 * p_intervalo)
    WHEN 'ANUAL' THEN make_interval(years => p_intervalo) END)::date
$$;

-- Programa de mantención (carta Gantt de una detención programada): agrupa órdenes de trabajo de un día con su
-- franja horaria, ejecutores y los requisitos que se piden a producción. La importación desde el Excel se agrega
-- cuando la planta entregue el archivo original; mientras tanto se registra en SIGI.
CREATE TABLE programa_mantencion (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo           text NOT NULL,
  titulo           text NOT NULL CHECK (length(trim(titulo)) BETWEEN 3 AND 200),
  fecha            date NOT NULL,
  descripcion      text,
  requisitos_produccion text[] NOT NULL DEFAULT '{}',
  archivo_id       uuid REFERENCES archivo(id) ON DELETE RESTRICT,   -- carta Gantt original
  creado_por       uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en        timestamptz NOT NULL DEFAULT now(),
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT programa_mantencion_codigo_uk UNIQUE (codigo)
);
ALTER TABLE orden_trabajo
  ADD COLUMN programa_id uuid REFERENCES programa_mantencion(id) ON DELETE RESTRICT,
  ADD COLUMN equipo      text,            -- componente o subsistema (p. ej. "Stacker H2")
  ADD COLUMN ejecutores  text,            -- ejecutores declarados en el programa (pueden ser externos)
  ADD COLUMN hora_inicio time,
  ADD COLUMN hora_fin    time,
  ADD CONSTRAINT orden_horario_ck CHECK (hora_inicio IS NULL OR hora_fin IS NULL OR hora_fin > hora_inicio);
CREATE INDEX orden_trabajo_programa_idx ON orden_trabajo(programa_id) WHERE programa_id IS NOT NULL;
CREATE TRIGGER programa_mantencion_actualizado BEFORE UPDATE ON programa_mantencion FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado();
CREATE TRIGGER programa_mantencion_auditoria AFTER INSERT OR UPDATE OR DELETE ON programa_mantencion FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER programa_mantencion_sin_borrado BEFORE DELETE ON programa_mantencion FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado();

-- Zona horaria de la planta de una máquina.
CREATE OR REPLACE FUNCTION sigi_zona_maquina(p_maquina uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT pl.zona_horaria FROM maquina m JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id JOIN planta pl ON pl.id = nv.planta_id WHERE m.id = p_maquina
$$;
