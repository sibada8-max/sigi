-- =====================================================================
-- SIGI · Migración 003 · Etapa 3: Mantenimiento, intervenciones y notificaciones
-- Secciones del documento maestro: 6 (mantenimiento), 14 (notificaciones), 16 (trazabilidad de tiempos).
-- =====================================================================

-- ---------------------------------------------------------------------
-- PIN individual para identificarse en la máquina (6.4 y 6.5).
-- ---------------------------------------------------------------------
ALTER TABLE usuario ADD COLUMN pin_hash text, ADD COLUMN pin_actualizado_en timestamptz;

-- ---------------------------------------------------------------------
-- Fase de tiempo de cada estado (16.2): agrupa los tramos para calcular tiempos por separado.
-- Configurable como los estados.
-- ---------------------------------------------------------------------
ALTER TABLE estado_solicitud ADD COLUMN fase text CHECK (fase IN (
  'NOTIFICACION', 'RECONOCIMIENTO', 'ASIGNACION', 'LLEGADA', 'DIAGNOSTICO', 'REPARACION', 'ESPERA', 'PUESTA_EN_MARCHA'));
UPDATE estado_solicitud SET fase = CASE codigo
  WHEN 'FALLA_REPORTADA' THEN 'NOTIFICACION'
  WHEN 'TECNICO_NOTIFICADO' THEN 'RECONOCIMIENTO'
  WHEN 'SOLICITUD_RECONOCIDA' THEN 'ASIGNACION'
  WHEN 'TECNICO_ASIGNADO' THEN 'LLEGADA'
  WHEN 'TECNICO_EN_CAMINO' THEN 'LLEGADA'
  WHEN 'TECNICO_EN_LUGAR' THEN 'DIAGNOSTICO'
  WHEN 'DIAGNOSTICO' THEN 'DIAGNOSTICO'
  WHEN 'ESPERA_AUTORIZACION' THEN 'ESPERA'
  WHEN 'ESPERA_REPUESTOS' THEN 'ESPERA'
  WHEN 'ESPERA_BLOQUEO' THEN 'ESPERA'
  WHEN 'TRABAJO_EN_EJECUCION' THEN 'REPARACION'
  WHEN 'REPARACION_TERMINADA' THEN 'PUESTA_EN_MARCHA'
  WHEN 'PENDIENTE_PUESTA_EN_MARCHA' THEN 'PUESTA_EN_MARCHA'
  ELSE NULL END;
ALTER TABLE estado_solicitud ADD CONSTRAINT estado_espera_fase_ck CHECK (NOT es_espera OR fase = 'ESPERA');

-- Transiciones adicionales del flujo del técnico:
--  * Una solicitud reconocida o notificada puede volver a "Falla reportada" si se deriva a otra especialidad.
--  * Desde "Técnico en lugar" se puede pasar a espera de bloqueo (aislamiento de energías antes del trabajo).
INSERT INTO transicion_estado (desde, hasta) VALUES
  ('TECNICO_NOTIFICADO', 'FALLA_REPORTADA'), ('SOLICITUD_RECONOCIDA', 'FALLA_REPORTADA'),
  ('TECNICO_EN_LUGAR', 'ESPERA_BLOQUEO'), ('DIAGNOSTICO', 'REPARACION_TERMINADA'),
  ('ESPERA_REPUESTOS', 'ESPERA_BLOQUEO'), ('ESPERA_AUTORIZACION', 'ESPERA_BLOQUEO')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- Tramos de estado: un intervalo por cada estado que atravesó la solicitud, con hora del servidor.
-- Los mantiene un disparador sobre solicitud_mantenimiento; nadie los escribe a mano.
-- ---------------------------------------------------------------------
CREATE TABLE solicitud_tramo (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  solicitud_id  uuid NOT NULL REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT,
  maquina_id    uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  estado        text NOT NULL REFERENCES estado_solicitud(codigo) ON DELETE RESTRICT,
  inicio        timestamptz NOT NULL,
  fin           timestamptz,
  periodo       tstzrange GENERATED ALWAYS AS (tstzrange(inicio, fin, '[)')) STORED,
  motivo        text,
  usuario_id    uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  CONSTRAINT tramo_fin_ck CHECK (fin IS NULL OR fin >= inicio)
);
CREATE UNIQUE INDEX tramo_abierto_uk ON solicitud_tramo(solicitud_id) WHERE fin IS NULL;
CREATE INDEX tramo_solicitud_idx ON solicitud_tramo(solicitud_id, inicio);
CREATE INDEX tramo_maquina_periodo_idx ON solicitud_tramo USING gist (maquina_id, periodo);

-- Valida la transición, exige motivo en estados de espera y mantiene los tramos.
-- El motivo y el usuario llegan por SET LOCAL sigi.motivo / sigi.usuario_id dentro de la transacción.
CREATE OR REPLACE FUNCTION sigi_solicitud_estado() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_ahora   timestamptz := clock_timestamp();
  v_motivo  text := nullif(trim(current_setting('sigi.motivo', true)), '');
  v_usuario uuid := nullif(current_setting('sigi.usuario_id', true), '')::uuid;
  v_espera  boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.estado = OLD.estado THEN RETURN NEW; END IF;
    IF OLD.cerrada_en IS NOT NULL THEN
      RAISE EXCEPTION 'La solicitud % está cerrada', OLD.codigo USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM transicion_estado WHERE desde = OLD.estado AND hasta = NEW.estado) THEN
      RAISE EXCEPTION 'Transición no permitida: % → %', OLD.estado, NEW.estado USING ERRCODE = '23514';
    END IF;
    UPDATE solicitud_tramo SET fin = v_ahora WHERE solicitud_id = NEW.id AND fin IS NULL;
  END IF;
  SELECT es_espera INTO v_espera FROM estado_solicitud WHERE codigo = NEW.estado;
  IF v_espera AND v_motivo IS NULL THEN
    RAISE EXCEPTION 'Una espera requiere motivo' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM estado_solicitud WHERE codigo = NEW.estado AND es_final) THEN
    NEW.cerrada_en := v_ahora;
  ELSE
    INSERT INTO solicitud_tramo (solicitud_id, maquina_id, estado, inicio, motivo, usuario_id)
    VALUES (NEW.id, NEW.maquina_id, NEW.estado, v_ahora, v_motivo, v_usuario);
  END IF;
  RETURN NEW;
END $$;

-- Los tramos se insertan después de que exista la fila (AFTER INSERT), las validaciones van antes (BEFORE UPDATE).
CREATE OR REPLACE FUNCTION sigi_solicitud_tramo_inicial() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO solicitud_tramo (solicitud_id, maquina_id, estado, inicio, usuario_id)
  VALUES (NEW.id, NEW.maquina_id, NEW.estado, NEW.creada_en, NEW.creada_por);
  RETURN NULL;
END $$;
CREATE TRIGGER solicitud_tramo_inicial AFTER INSERT ON solicitud_mantenimiento FOR EACH ROW EXECUTE FUNCTION sigi_solicitud_tramo_inicial();
CREATE TRIGGER solicitud_estado BEFORE UPDATE OF estado ON solicitud_mantenimiento FOR EACH ROW EXECUTE FUNCTION sigi_solicitud_estado();

-- La hora de creación de la solicitud la pone el servidor.
CREATE OR REPLACE FUNCTION sigi_solicitud_hora_servidor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.creada_en := clock_timestamp(); NEW.cerrada_en := NULL; RETURN NEW; END $$;
CREATE TRIGGER solicitud_hora_servidor BEFORE INSERT ON solicitud_mantenimiento FOR EACH ROW EXECUTE FUNCTION sigi_solicitud_hora_servidor();

-- Tramos iniciales de las solicitudes existentes (creadas en la etapa 2).
INSERT INTO solicitud_tramo (solicitud_id, maquina_id, estado, inicio, usuario_id)
SELECT s.id, s.maquina_id, s.estado, s.creada_en, s.creada_por FROM solicitud_mantenimiento s
 WHERE s.cerrada_en IS NULL AND NOT EXISTS (SELECT 1 FROM solicitud_tramo t WHERE t.solicitud_id = s.id);

-- Tramos: solo se cierra el abierto (fin) y nunca se borran.
CREATE OR REPLACE FUNCTION sigi_tramo_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.fin IS NOT NULL OR NEW.solicitud_id <> OLD.solicitud_id OR NEW.estado <> OLD.estado
     OR NEW.inicio <> OLD.inicio OR NEW.motivo IS DISTINCT FROM OLD.motivo OR NEW.usuario_id IS DISTINCT FROM OLD.usuario_id THEN
    RAISE EXCEPTION 'Los tramos de estado son históricos y no se modifican' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tramo_control BEFORE UPDATE OR DELETE ON solicitud_tramo FOR EACH ROW EXECUTE FUNCTION sigi_tramo_control();

-- Segundos por fase de una máquina en una ventana, uniendo tramos superpuestos de varias solicitudes
-- (16.2: sin doble conteo con intervenciones simultáneas sobre la misma máquina).
CREATE OR REPLACE FUNCTION sigi_segundos_fase_maquina(p_maquina uuid, p_fase text, p_desde timestamptz, p_hasta timestamptz)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(extract(epoch FROM upper(r) - lower(r))), 0)
    FROM unnest(
      (SELECT range_agg(tstzrange(t.inicio, COALESCE(t.fin, now()), '[)'))
         FROM solicitud_tramo t JOIN estado_solicitud e ON e.codigo = t.estado
        WHERE t.maquina_id = p_maquina AND e.fase = p_fase
          AND tstzrange(t.inicio, COALESCE(t.fin, now()), '[)') && tstzrange(p_desde, p_hasta, '[)'))
      * tstzmultirange(tstzrange(p_desde, p_hasta, '[)'))
    ) AS r
$$;

-- ---------------------------------------------------------------------
-- Intervenciones: participación de cada técnico en una solicitud (principal o apoyo).
-- ---------------------------------------------------------------------
CREATE TABLE intervencion (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  solicitud_id       uuid NOT NULL REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT,
  tecnico_id         uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  rol                text NOT NULL CHECK (rol IN ('PRINCIPAL', 'APOYO')),
  aceptada_en        timestamptz NOT NULL DEFAULT now(),
  llegada_en         timestamptz,
  finalizada_en      timestamptz,
  diagnostico        text,
  causa              text,
  trabajo_realizado  text,
  observaciones      text,
  estado_final       text CHECK (estado_final IN ('REPARADA', 'PROVISORIA')),
  creado_en          timestamptz NOT NULL DEFAULT now(),
  actualizado_en     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT intervencion_tecnico_uk UNIQUE (solicitud_id, tecnico_id),
  CONSTRAINT intervencion_cierre_ck CHECK (finalizada_en IS NULL OR (diagnostico IS NOT NULL AND causa IS NOT NULL AND trabajo_realizado IS NOT NULL AND estado_final IS NOT NULL))
);
CREATE UNIQUE INDEX intervencion_principal_uk ON intervencion(solicitud_id) WHERE rol = 'PRINCIPAL';
CREATE INDEX intervencion_tecnico_idx ON intervencion(tecnico_id) WHERE finalizada_en IS NULL;

-- Acciones del técnico que no cambian el estado (6.3): rechazo con motivo, apoyo solicitado, derivación.
CREATE TABLE solicitud_accion (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  solicitud_id  uuid NOT NULL REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT,
  tipo          text NOT NULL CHECK (tipo IN ('RECHAZO', 'APOYO', 'DERIVACION')),
  usuario_id    uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  especialidad_id uuid REFERENCES especialidad(id) ON DELETE RESTRICT,
  motivo        text NOT NULL CHECK (length(trim(motivo)) >= 3),
  ocurrido_en   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX solicitud_accion_idx ON solicitud_accion(solicitud_id, tipo);
CREATE TRIGGER solicitud_accion_inmutable BEFORE UPDATE OR DELETE ON solicitud_accion FOR EACH ROW EXECUTE FUNCTION sigi_solo_insercion();

-- Fotografías de evidencia de la intervención (6.5).
CREATE TABLE intervencion_archivo (
  intervencion_id uuid NOT NULL REFERENCES intervencion(id) ON DELETE RESTRICT,
  archivo_id      uuid NOT NULL REFERENCES archivo(id) ON DELETE RESTRICT,
  PRIMARY KEY (intervencion_id, archivo_id)
);

-- ---------------------------------------------------------------------
-- Repuestos: catálogo y consumo por intervención (6.5).
-- El control de existencias (stock, bodegas, movimientos) queda para una etapa posterior.
-- ---------------------------------------------------------------------
CREATE TABLE repuesto (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo         text NOT NULL CHECK (codigo ~ '^[A-Za-z0-9._-]{1,40}$'),
  nombre         text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  unidad         text NOT NULL DEFAULT 'unidad',
  descripcion    text,
  activo         boolean NOT NULL DEFAULT true,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX repuesto_codigo_uk ON repuesto(upper(codigo));

CREATE TABLE repuesto_usado (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intervencion_id uuid NOT NULL REFERENCES intervencion(id) ON DELETE RESTRICT,
  repuesto_id     uuid REFERENCES repuesto(id) ON DELETE RESTRICT,
  descripcion     text NOT NULL CHECK (length(trim(descripcion)) >= 1),  -- copia del nombre o texto libre si no está en catálogo
  cantidad        numeric(12,3) NOT NULL CHECK (cantidad > 0),
  unidad          text NOT NULL,
  registrado_en   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX repuesto_usado_intervencion_idx ON repuesto_usado(intervencion_id);
CREATE TRIGGER repuesto_usado_inmutable BEFORE UPDATE OR DELETE ON repuesto_usado FOR EACH ROW EXECUTE FUNCTION sigi_solo_insercion();

-- ---------------------------------------------------------------------
-- Permiso LOTO por trabajo (flujo definido por Luis Sibada, 2026-12-11):
--  1. El técnico eléctrico o mecánico inicia los bloqueos: en ese momento se notifica a prevención,
--     para que el prevencionista vaya en camino mientras se bloquea.
--  2. El técnico termina los bloqueos: identifica sus candados y declara que dejó las llaves en la caja de bloqueo departamental.
--  3. El prevencionista revisa en terreno que estén los bloqueos correspondientes y firma en SIGI (con su contraseña o PIN).
--  4. La firma da inicio al trabajo y se notifica a los ejecutores.
-- SIGI no considera bloqueada la máquina por una casilla: registra quién bloqueó, quién revisó y firmó, y cuándo.
-- La etapa 5 agrega fichas de energías, puntos de aislamiento, verificación de energía cero y retiro con procedimiento.
-- ---------------------------------------------------------------------
CREATE TABLE permiso_loto (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo                text NOT NULL,
  solicitud_id          uuid NOT NULL REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT,
  maquina_id            uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  iniciado_por          uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  iniciado_en           timestamptz NOT NULL DEFAULT clock_timestamp(),
  terminado_en          timestamptz,
  candados              text,                    -- identificación de los candados colocados
  llaves_en_caja        boolean NOT NULL DEFAULT false,
  observaciones_tecnico text,
  en_camino_por         uuid REFERENCES usuario(id) ON DELETE RESTRICT,   -- prevencionista que tomó el aviso
  en_camino_en          timestamptz,
  firmado_por           uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  firmado_en            timestamptz,
  observaciones_prevencion text,
  rechazado_en          timestamptz,             -- el prevencionista pide corregir los bloqueos
  motivo_rechazo        text,
  retiro_declarado_por  uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  retiro_declarado_en   timestamptz,
  creado_en             timestamptz NOT NULL DEFAULT now(),
  actualizado_en        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permiso_loto_codigo_uk UNIQUE (codigo),
  CONSTRAINT permiso_loto_termino_ck CHECK (terminado_en IS NULL OR (llaves_en_caja AND length(trim(coalesce(candados, ''))) >= 1)),
  CONSTRAINT permiso_loto_firma_ck CHECK ((firmado_por IS NULL) = (firmado_en IS NULL) AND (firmado_en IS NULL OR terminado_en IS NOT NULL)),
  CONSTRAINT permiso_loto_firma_distinta_ck CHECK (firmado_por IS NULL OR firmado_por <> iniciado_por),
  CONSTRAINT permiso_loto_retiro_ck CHECK (retiro_declarado_en IS NULL OR firmado_en IS NOT NULL)
);
CREATE UNIQUE INDEX permiso_loto_activo_uk ON permiso_loto(solicitud_id) WHERE retiro_declarado_en IS NULL;

-- El permiso LOTO es obligatorio para todo trabajo (decisión de planta): ninguna solicitud pasa a
-- "trabajo en ejecución" sin un permiso firmado por prevención y vigente (sin retiro declarado).
CREATE OR REPLACE FUNCTION sigi_exigir_firma_loto() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.estado = 'TRABAJO_EN_EJECUCION' AND OLD.estado IS DISTINCT FROM NEW.estado AND NOT EXISTS (
       SELECT 1 FROM permiso_loto p WHERE p.solicitud_id = NEW.id AND p.firmado_en IS NOT NULL AND p.retiro_declarado_en IS NULL) THEN
    RAISE EXCEPTION 'El trabajo no puede iniciar: falta la firma del permiso LOTO por prevención' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER solicitud_exigir_firma_loto BEFORE UPDATE OF estado ON solicitud_mantenimiento FOR EACH ROW EXECUTE FUNCTION sigi_exigir_firma_loto();

-- Una vez firmado, el permiso no se altera salvo para declarar el retiro.
CREATE OR REPLACE FUNCTION sigi_permiso_loto_control() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.firmado_en IS NOT NULL AND (NEW.firmado_en IS DISTINCT FROM OLD.firmado_en OR NEW.firmado_por IS DISTINCT FROM OLD.firmado_por
     OR NEW.candados IS DISTINCT FROM OLD.candados OR NEW.terminado_en IS DISTINCT FROM OLD.terminado_en OR NEW.iniciado_en <> OLD.iniciado_en) THEN
    RAISE EXCEPTION 'El permiso LOTO firmado no se modifica' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_loto_control BEFORE UPDATE ON permiso_loto FOR EACH ROW EXECUTE FUNCTION sigi_permiso_loto_control();

-- ---------------------------------------------------------------------
-- Notificaciones (sección 14) con historial de destinatarios, envío y reconocimiento.
-- ---------------------------------------------------------------------
CREATE TABLE politica_alerta (
  prioridad        text PRIMARY KEY CHECK (prioridad IN ('BAJA', 'MEDIA', 'ALTA', 'CRITICA')),
  repetir_seg      integer NOT NULL CHECK (repetir_seg BETWEEN 10 AND 3600),    -- repetición de la alerta hasta que se reconozca
  escalar_seg      integer NOT NULL CHECK (escalar_seg BETWEEN 30 AND 86400),   -- sin reconocimiento: escalar al supervisor
  max_repeticiones integer NOT NULL DEFAULT 20 CHECK (max_repeticiones BETWEEN 1 AND 200),
  actualizado_en   timestamptz NOT NULL DEFAULT now()
);
-- Propuesta inicial (pendiente de confirmar por Luis): repetir cada 60 s; escalar a los 5 min (críticas: 30 s y 2 min).
INSERT INTO politica_alerta (prioridad, repetir_seg, escalar_seg) VALUES
  ('CRITICA', 30, 120), ('ALTA', 60, 300), ('MEDIA', 60, 600), ('BAJA', 120, 1800);

CREATE TABLE notificacion (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo          text NOT NULL CHECK (tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SIN_RESPUESTA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO',
                  'TECNICO_EN_INTERVENCION', 'REPARACION_FINALIZADA', 'PRODUCCION_REANUDADA', 'SOLICITUD_APOYO', 'SOLICITUD_DERIVADA',
                  'SOLICITUD_BLOQUEO', 'BLOQUEOS_TERMINADOS', 'BLOQUEO_RECHAZADO', 'TRABAJO_AUTORIZADO', 'PENDIENTE_PUESTA_EN_MARCHA')),
  solicitud_id  uuid REFERENCES solicitud_mantenimiento(id) ON DELETE RESTRICT,
  maquina_id    uuid REFERENCES maquina(id) ON DELETE RESTRICT,
  prioridad     text NOT NULL CHECK (prioridad IN ('BAJA', 'MEDIA', 'ALTA', 'CRITICA')),
  titulo        text NOT NULL,
  cuerpo        text NOT NULL,
  requiere_reconocimiento boolean NOT NULL DEFAULT false,
  creada_en     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX notificacion_solicitud_idx ON notificacion(solicitud_id, creada_en);

CREATE TABLE notificacion_destinatario (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notificacion_id uuid NOT NULL REFERENCES notificacion(id) ON DELETE RESTRICT,
  usuario_id      uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  motivo          text NOT NULL CHECK (motivo IN ('ESPECIALIDAD', 'RESPONSABLE', 'ESCALAMIENTO', 'PARTICIPANTE', 'SOLICITANTE', 'PREVENCION')),
  enviada_en      timestamptz NOT NULL DEFAULT clock_timestamp(),
  push_enviado_en timestamptz,
  push_error      text,
  repeticiones    integer NOT NULL DEFAULT 0,
  ultima_repeticion_en timestamptz,
  vista_en        timestamptz,
  reconocida_en   timestamptz,
  escalada_en     timestamptz,
  CONSTRAINT notificacion_destinatario_uk UNIQUE (notificacion_id, usuario_id)
);
CREATE INDEX notif_dest_usuario_idx ON notificacion_destinatario(usuario_id, enviada_en DESC);
CREATE INDEX notif_dest_pendiente_idx ON notificacion_destinatario(notificacion_id) WHERE reconocida_en IS NULL;

-- Suscripciones Web Push por dispositivo.
CREATE TABLE suscripcion_push (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id  uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  endpoint    text NOT NULL,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  agente      text,
  creada_en   timestamptz NOT NULL DEFAULT now(),
  revocada_en timestamptz,
  ultimo_error text
);
CREATE UNIQUE INDEX suscripcion_push_endpoint_uk ON suscripcion_push(endpoint) WHERE revocada_en IS NULL;

-- ---------------------------------------------------------------------
-- Auditoría, marcas de actualización y prohibición de borrado
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['intervencion', 'repuesto', 'permiso_loto', 'politica_alerta'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['intervencion', 'repuesto', 'repuesto_usado', 'permiso_loto', 'politica_alerta', 'intervencion_archivo'
                          ] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['intervencion', 'repuesto', 'permiso_loto', 'notificacion', 'notificacion_destinatario', 'suscripcion_push'] LOOP
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- Funciones de apoyo para dirigir notificaciones (sección 14: perfil, especialidad, área, turno, responsabilidades).
-- ---------------------------------------------------------------------
-- Permiso efectivo de un usuario (perfiles activos + concedidos − denegados).
CREATE OR REPLACE FUNCTION sigi_tiene_permiso(p_usuario uuid, p_codigo text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (EXISTS (SELECT 1 FROM usuario_rol ur JOIN rol r ON r.id = ur.rol_id AND r.activo
                    JOIN rol_permiso rp ON rp.rol_id = r.id AND rp.permiso_codigo = p_codigo WHERE ur.usuario_id = p_usuario)
          OR EXISTS (SELECT 1 FROM usuario_permiso WHERE usuario_id = p_usuario AND permiso_codigo = p_codigo AND concedido))
     AND NOT EXISTS (SELECT 1 FROM usuario_permiso WHERE usuario_id = p_usuario AND permiso_codigo = p_codigo AND NOT concedido)
$$;

-- Turno vigente de una planta según su zona horaria.
CREATE OR REPLACE FUNCTION sigi_turno_vigente(p_planta uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT t.id FROM turno t JOIN planta p ON p.id = t.planta_id
   WHERE t.planta_id = p_planta AND t.activo
     AND CASE WHEN t.cruza_medianoche
              THEN (now() AT TIME ZONE p.zona_horaria)::time >= t.hora_inicio OR (now() AT TIME ZONE p.zona_horaria)::time < t.hora_fin
              ELSE (now() AT TIME ZONE p.zona_horaria)::time >= t.hora_inicio AND (now() AT TIME ZONE p.zona_horaria)::time < t.hora_fin END
   ORDER BY t.hora_inicio LIMIT 1
$$;

-- El alcance del usuario cubre la máquina en este momento (planta/nave/área y, si lo tiene, su turno).
CREATE OR REPLACE FUNCTION sigi_alcance_vigente(p_usuario uuid, p_maquina uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM maquina m JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id
      JOIN usuario_alcance ua ON ua.usuario_id = p_usuario AND ua.planta_id = nv.planta_id
     WHERE m.id = p_maquina
       AND (ua.nave_id IS NULL OR ua.nave_id = nv.id) AND (ua.area_id IS NULL OR ua.area_id = ar.id)
       AND (ua.turno_id IS NULL OR ua.turno_id = sigi_turno_vigente(nv.planta_id)))
$$;

-- Responsabilidades vigentes sobre una máquina (ámbito y turno), opcionalmente por especialidad.
CREATE OR REPLACE FUNCTION sigi_responsables(p_maquina uuid, p_tipos text[], p_especialidades uuid[])
RETURNS TABLE (usuario_id uuid, tipo text) LANGUAGE sql STABLE AS $$
  SELECT DISTINCT r.usuario_id, r.tipo
    FROM responsabilidad r
    JOIN usuario u ON u.id = r.usuario_id AND u.activo
    JOIN maquina m ON m.id = p_maquina JOIN area ar ON ar.id = m.area_id JOIN nave nv ON nv.id = ar.nave_id
   WHERE r.activo AND r.tipo = ANY(p_tipos) AND r.planta_id = nv.planta_id
     AND (r.nave_id IS NULL OR r.nave_id = nv.id) AND (r.area_id IS NULL OR r.area_id = ar.id) AND (r.maquina_id IS NULL OR r.maquina_id = m.id)
     AND (r.turno_id IS NULL OR r.turno_id = sigi_turno_vigente(nv.planta_id))
     AND (r.especialidad_id IS NULL OR cardinality(p_especialidades) = 0 OR r.especialidad_id = ANY(p_especialidades))
$$;
