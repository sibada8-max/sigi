-- =====================================================================
-- SIGI · Migración 004 · Turnos rotativos (calendario de la planta)
-- Pedido de Luis Sibada (2026-12-11): los turnos A, B, C y D rotan entre horarios según un calendario fijo
-- que se repite. Un "turno" pasa a ser el grupo de personas (A, B, C, D); el "horario" es la franja de trabajo.
-- Si una planta no tiene rotación configurada, se sigue usando el horario fijo del turno (etapa 1).
-- =====================================================================

-- El turno rotativo no tiene horario fijo.
ALTER TABLE turno ALTER COLUMN hora_inicio DROP NOT NULL, ALTER COLUMN hora_fin DROP NOT NULL;
ALTER TABLE turno ADD COLUMN rotativo boolean NOT NULL DEFAULT false;
ALTER TABLE turno ADD CONSTRAINT turno_horario_ck CHECK (rotativo OR (hora_inicio IS NOT NULL AND hora_fin IS NOT NULL));

-- Franjas de trabajo, en minutos desde las 00:00 del día al que pertenecen en el calendario.
-- Un inicio negativo empieza el día anterior (23:00 → -60): así se anota la noche en el día en que termina.
CREATE TABLE horario_turno (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planta_id      uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  codigo         text NOT NULL CHECK (codigo ~ '^[A-Z0-9_]{1,10}$'),
  nombre         text NOT NULL,
  inicio_min     integer NOT NULL CHECK (inicio_min BETWEEN -720 AND 1439),
  fin_min        integer NOT NULL CHECK (fin_min BETWEEN 1 AND 2160),
  orden          integer NOT NULL DEFAULT 0,
  activo         boolean NOT NULL DEFAULT true,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT horario_turno_codigo_uk UNIQUE (planta_id, codigo),
  CONSTRAINT horario_turno_duracion_ck CHECK (fin_min > inicio_min AND fin_min - inicio_min <= 960)
);

-- Ciclo de rotación: qué turno trabaja en cada horario, para cada día del ciclo.
CREATE TABLE rotacion_turno (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planta_id      uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  nombre         text NOT NULL,
  fecha_ancla    date NOT NULL,                       -- día 0 del ciclo
  largo_dias     integer NOT NULL CHECK (largo_dias BETWEEN 1 AND 366),
  activo         boolean NOT NULL DEFAULT true,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rotacion_turno_activa_uk ON rotacion_turno(planta_id) WHERE activo;

CREATE TABLE rotacion_dia (
  rotacion_id    uuid NOT NULL REFERENCES rotacion_turno(id) ON DELETE RESTRICT,
  dia            integer NOT NULL CHECK (dia >= 0),
  horario_id     uuid NOT NULL REFERENCES horario_turno(id) ON DELETE RESTRICT,
  turno_id       uuid NOT NULL REFERENCES turno(id) ON DELETE RESTRICT,
  PRIMARY KEY (rotacion_id, dia, horario_id),
  CONSTRAINT rotacion_dia_turno_uk UNIQUE (rotacion_id, dia, turno_id)
);

-- Cambios puntuales al calendario (feriados, cambios de turno acordados), con motivo y responsable.
CREATE TABLE calendario_cambio (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planta_id      uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  fecha          date NOT NULL,
  horario_id     uuid NOT NULL REFERENCES horario_turno(id) ON DELETE RESTRICT,
  turno_id       uuid REFERENCES turno(id) ON DELETE RESTRICT,   -- null = nadie trabaja en ese horario ese día
  motivo         text NOT NULL CHECK (length(trim(motivo)) >= 3),
  creado_por     uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendario_cambio_uk UNIQUE (planta_id, fecha, horario_id)
);

-- Calendario efectivo de una planta en un rango de fechas: ciclo de rotación + cambios puntuales.
CREATE OR REPLACE FUNCTION sigi_calendario(p_planta uuid, p_desde date, p_hasta date)
RETURNS TABLE (fecha date, horario_id uuid, turno_id uuid, inicio timestamp, fin timestamp, cambio boolean)
LANGUAGE sql STABLE AS $$
  WITH dias AS (SELECT g::date AS fecha FROM generate_series(p_desde, p_hasta, interval '1 day') g),
  rot AS (SELECT * FROM rotacion_turno WHERE planta_id = p_planta AND activo LIMIT 1),
  base AS (
    SELECT d.fecha, rd.horario_id, rd.turno_id
      FROM dias d CROSS JOIN rot r
      JOIN rotacion_dia rd ON rd.rotacion_id = r.id AND rd.dia = (((d.fecha - r.fecha_ancla) % r.largo_dias) + r.largo_dias) % r.largo_dias
  ),
  combinado AS (
    SELECT b.fecha, b.horario_id, coalesce(c.turno_id, CASE WHEN c.id IS NULL THEN b.turno_id END) AS turno_id, c.id IS NOT NULL AS cambio
      FROM base b LEFT JOIN calendario_cambio c ON c.planta_id = p_planta AND c.fecha = b.fecha AND c.horario_id = b.horario_id
    UNION ALL
    SELECT c.fecha, c.horario_id, c.turno_id, true FROM calendario_cambio c
     WHERE c.planta_id = p_planta AND c.fecha BETWEEN p_desde AND p_hasta
       AND NOT EXISTS (SELECT 1 FROM base b WHERE b.fecha = c.fecha AND b.horario_id = c.horario_id)
  )
  SELECT x.fecha, x.horario_id, x.turno_id,
         x.fecha::timestamp + make_interval(mins => h.inicio_min), x.fecha::timestamp + make_interval(mins => h.fin_min), x.cambio
    FROM combinado x JOIN horario_turno h ON h.id = x.horario_id
   WHERE x.turno_id IS NOT NULL
$$;

-- Turno que trabaja ahora en la planta (hora local de la planta), con su horario y la fecha del calendario.
CREATE OR REPLACE FUNCTION sigi_turno_actual(p_planta uuid)
RETURNS TABLE (turno_id uuid, horario_id uuid, fecha date, inicio timestamp, fin timestamp)
LANGUAGE sql STABLE AS $$
  WITH ahora AS (SELECT (now() AT TIME ZONE p.zona_horaria) AS local FROM planta p WHERE p.id = p_planta)
  SELECT c.turno_id, c.horario_id, c.fecha, c.inicio, c.fin
    FROM ahora a, sigi_calendario(p_planta, (a.local::date - 1), (a.local::date + 1)) c
   WHERE a.local >= c.inicio AND a.local < c.fin
  UNION ALL
  -- Sin rotación configurada: turno de horario fijo (etapa 1).
  SELECT t.id, NULL::uuid,
         CASE WHEN t.cruza_medianoche AND a.local::time < t.hora_fin THEN a.local::date - 1 ELSE a.local::date END, NULL::timestamp, NULL::timestamp
    FROM ahora a JOIN turno t ON t.planta_id = p_planta AND t.activo AND NOT t.rotativo
   WHERE NOT EXISTS (SELECT 1 FROM rotacion_turno r WHERE r.planta_id = p_planta AND r.activo)
     AND CASE WHEN t.cruza_medianoche THEN a.local::time >= t.hora_inicio OR a.local::time < t.hora_fin
              ELSE a.local::time >= t.hora_inicio AND a.local::time < t.hora_fin END
  ORDER BY 4 NULLS LAST
  LIMIT 1
$$;

-- El turno vigente que usan alcances, responsabilidades y notificaciones pasa a considerar la rotación.
CREATE OR REPLACE FUNCTION sigi_turno_vigente(p_planta uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT turno_id FROM sigi_turno_actual(p_planta)
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['horario_turno', 'rotacion_turno', 'calendario_cambio'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['horario_turno', 'rotacion_turno', 'rotacion_dia', 'calendario_cambio'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['horario_turno', 'rotacion_turno'] LOOP
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;
