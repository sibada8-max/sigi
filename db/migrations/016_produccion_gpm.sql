-- =====================================================================
-- SIGI · Migración 016 · Producción bruta por golpes por minuto (v0.7.0)
-- Pedido de Luis (2026-12-11): en Hartmann 1, 2, 3 y Keyes 2 el operador informa los golpes
-- por minuto (GPM) de la máquina y cada cambio durante el turno. SIGI calcula la producción
-- bruta por tramo: GPM × minutos en marcha (descontando las detenciones registradas).
-- =====================================================================

-- Configuración por máquina (editable en Administración → Máquinas).
-- Producción bruta en golpes y en bandejas: bandejas = golpes × moldes (bandejas por golpe) de la máquina.
ALTER TABLE maquina
  ADD COLUMN produccion_por_gpm boolean NOT NULL DEFAULT false,
  ADD COLUMN piezas_por_golpe   numeric(10,2) NOT NULL DEFAULT 1 CHECK (piezas_por_golpe > 0 AND piezas_por_golpe <= 10000);

-- Las máquinas que Luis indicó quedan activadas (nombre o código, con o sin espacio/guion).
UPDATE maquina SET produccion_por_gpm = true
 WHERE lower(regexp_replace(nombre, '[\s_-]+', '', 'g')) IN ('hartmann1', 'hartmann2', 'hartmann3', 'hartman1', 'hartman2', 'hartman3', 'keyes2')
    OR lower(regexp_replace(codigo, '[\s_-]+', '', 'g')) IN ('hartmann1', 'hartmann2', 'hartmann3', 'keyes2');
-- Moldes por máquina (Luis, 2026-12-11): Hartmann 1 = 3; Hartmann 2 y 3 = 4 (60 GPM = 240 bandejas/min);
-- Keyes 2 varía según el formato de fabricación, que asigna el jefe de turno (ver formato_fabricacion más abajo).
UPDATE maquina SET piezas_por_golpe = 3
 WHERE lower(regexp_replace(nombre, '[\s_-]+', '', 'g')) IN ('hartmann1', 'hartman1')
    OR lower(regexp_replace(codigo, '[\s_-]+', '', 'g')) = 'hartmann1';
UPDATE maquina SET piezas_por_golpe = 4
 WHERE lower(regexp_replace(nombre, '[\s_-]+', '', 'g')) IN ('hartmann2', 'hartmann3', 'hartman2', 'hartman3')
    OR lower(regexp_replace(codigo, '[\s_-]+', '', 'g')) IN ('hartmann2', 'hartmann3');

-- Resultado congelado al cerrar el registro (lo que se informó al cierre del turno).
ALTER TABLE registro_produccion
  ADD COLUMN golpes_brutos  numeric(14,2) CHECK (golpes_brutos >= 0),
  ADD COLUMN produccion_bruta numeric(14,2) CHECK (produccion_bruta >= 0),
  ADD COLUMN segundos_marcha integer CHECK (segundos_marcha >= 0);

-- ---------------------------------------------------------------------
-- Formatos de fabricación (Luis, 2026-12-11): el jefe de turno asigna qué se fabrica en cada máquina,
-- porque a veces cambia el formato. El formato define las bandejas por golpe. Sin formato asignado
-- rigen los moldes configurados en la máquina.
-- ---------------------------------------------------------------------
INSERT INTO permiso (codigo, modulo, descripcion, etapa) VALUES
  ('produccion.formato.asignar', 'Producción', 'Crear formatos de fabricación y asignarlos a las máquinas (jefe de turno)', 2)
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'produccion.formato.asignar' FROM rol WHERE codigo IN ('SUPERVISOR_TURNO', 'ADMIN') AND es_sistema
ON CONFLICT DO NOTHING;

-- Producto que se fabrica (Tapa 20, Ovo 30, MZ calibre X, Bandeja palta...). Las bandejas por golpe son opcionales:
-- vacío = rigen los moldes de la máquina (Hartmann); con valor = rige ese número (Keyes 2, según formato).
-- Los colores posibles (Gris, Verde, Violeta...) se eligen al asignar el formato.
CREATE TABLE formato_fabricacion (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo           text NOT NULL CHECK (codigo ~ '^[A-Z0-9_-]{1,30}$'),
  nombre           text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  piezas_por_golpe numeric(10,2) CHECK (piezas_por_golpe > 0 AND piezas_por_golpe <= 10000),
  colores          text[] NOT NULL DEFAULT '{}',
  descripcion      text,
  activo           boolean NOT NULL DEFAULT true,
  creado_en        timestamptz NOT NULL DEFAULT now(),
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT formato_fabricacion_codigo_uk UNIQUE (codigo)
);

-- Máquinas en que se puede fabricar cada formato (catálogo editable, cualquier máquina con GPM).
CREATE TABLE formato_maquina (
  formato_id uuid NOT NULL REFERENCES formato_fabricacion(id) ON DELETE CASCADE,
  maquina_id uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  PRIMARY KEY (formato_id, maquina_id)
);

-- Historial de asignaciones: la vigente es la más reciente de cada máquina. Solo inserción.
CREATE TABLE maquina_formato (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  maquina_id    uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  formato_id    uuid NOT NULL REFERENCES formato_fabricacion(id) ON DELETE RESTRICT,
  color         text,
  desde         timestamptz NOT NULL DEFAULT now(),   -- hora del servidor
  asignado_por  uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  observaciones text
);
CREATE INDEX maquina_formato_idx ON maquina_formato(maquina_id, desde DESC);

CREATE OR REPLACE FUNCTION sigi_maquina_formato_hora_servidor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.desde := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER maquina_formato_hora_servidor BEFORE INSERT ON maquina_formato FOR EACH ROW EXECUTE FUNCTION sigi_maquina_formato_hora_servidor();
CREATE TRIGGER maquina_formato_inmutable BEFORE UPDATE OR DELETE ON maquina_formato FOR EACH ROW EXECUTE FUNCTION sigi_solo_insercion();
CREATE TRIGGER maquina_formato_auditoria AFTER INSERT OR UPDATE OR DELETE ON maquina_formato FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER formato_fabricacion_actualizado BEFORE UPDATE ON formato_fabricacion FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado();
CREATE TRIGGER formato_fabricacion_auditoria AFTER INSERT OR UPDATE OR DELETE ON formato_fabricacion FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER formato_fabricacion_sin_borrado BEFORE DELETE ON formato_fabricacion FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado();
CREATE TRIGGER formato_maquina_auditoria AFTER INSERT OR UPDATE OR DELETE ON formato_maquina FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- Formatos indicados por Luis (2026-12-11) para Hartmann 1, 2 y 3, en gris, verde y violeta, con los moldes de cada máquina.
-- Los de la Keyes 2 (MZ por calibre, bandeja para palta) se cargan desde SIGI con sus bandejas por golpe.
INSERT INTO formato_fabricacion (codigo, nombre, colores) VALUES
  ('TAPA-20', 'Tapa 20', '{Gris,Verde,Violeta}'), ('TAPA-30', 'Tapa 30', '{Gris,Verde,Violeta}'),
  ('OVO-20', 'Ovo 20', '{Gris,Verde,Violeta}'), ('OVO-30', 'Ovo 30', '{Gris,Verde,Violeta}')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO formato_maquina (formato_id, maquina_id)
SELECT f.id, m.id FROM formato_fabricacion f CROSS JOIN maquina m
 WHERE f.codigo IN ('TAPA-20', 'TAPA-30', 'OVO-20', 'OVO-30')
   AND (lower(regexp_replace(m.nombre, '[\s_-]+', '', 'g')) IN ('hartmann1', 'hartmann2', 'hartmann3', 'hartman1', 'hartman2', 'hartman3')
        OR lower(regexp_replace(m.codigo, '[\s_-]+', '', 'g')) IN ('hartmann1', 'hartmann2', 'hartmann3'))
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- GPM informados: cada fila abre un tramo que dura hasta el siguiente cambio (de GPM o de formato) o el cierre.
-- Solo inserción: un valor mal ingresado se corrige informando un nuevo cambio.
-- ---------------------------------------------------------------------
CREATE TABLE registro_gpm (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registro_produccion_id uuid NOT NULL REFERENCES registro_produccion(id) ON DELETE RESTRICT,
  maquina_id             uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  gpm                    numeric(8,2) NOT NULL CHECK (gpm > 0 AND gpm <= 1000),
  piezas_por_golpe       numeric(10,2) NOT NULL CHECK (piezas_por_golpe > 0 AND piezas_por_golpe <= 10000),  -- bandejas por golpe vigentes
  formato_id             uuid REFERENCES formato_fabricacion(id) ON DELETE RESTRICT,  -- formato vigente al abrir el tramo
  color                  text,
  desde                  timestamptz NOT NULL,   -- desde cuándo rige (declarado, validado con la hora del servidor)
  registrado_en          timestamptz NOT NULL DEFAULT now(),   -- hora del servidor
  informado_por          uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  observaciones          text,
  CONSTRAINT registro_gpm_desde_uk UNIQUE (registro_produccion_id, desde)
);
CREATE INDEX registro_gpm_registro_idx ON registro_gpm(registro_produccion_id, desde);

CREATE OR REPLACE FUNCTION sigi_registro_gpm_hora_servidor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.registrado_en := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER registro_gpm_hora_servidor BEFORE INSERT ON registro_gpm FOR EACH ROW EXECUTE FUNCTION sigi_registro_gpm_hora_servidor();
CREATE TRIGGER registro_gpm_inmutable BEFORE UPDATE OR DELETE ON registro_gpm FOR EACH ROW EXECUTE FUNCTION sigi_solo_insercion();
CREATE TRIGGER registro_gpm_auditoria AFTER INSERT OR UPDATE OR DELETE ON registro_gpm FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- ---------------------------------------------------------------------
-- Tramos de un registro: GPM vigente, duración, tiempo detenido (unión de detenciones, sin doble
-- conteo), minutos en marcha, golpes y bandejas (golpes × moldes). Un registro abierto se calcula hasta ahora.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sigi_tramos_gpm(p_registro uuid)
RETURNS TABLE (gpm_id uuid, desde timestamptz, hasta timestamptz, gpm numeric, piezas_por_golpe numeric, formato_id uuid, color text,
               segundos integer, segundos_detenido integer, golpes numeric, piezas numeric)
LANGUAGE sql STABLE AS $$
  WITH t AS (
    SELECT g.id, g.desde, g.gpm, g.piezas_por_golpe, g.formato_id, g.color, r.maquina_id,
           coalesce(lead(g.desde) OVER (ORDER BY g.desde), r.hora_fin, now()) AS hasta
      FROM registro_gpm g JOIN registro_produccion r ON r.id = g.registro_produccion_id
     WHERE g.registro_produccion_id = p_registro
  ), c AS (
    SELECT t.*, greatest(extract(epoch FROM t.hasta - t.desde), 0) AS seg,
           CASE WHEN t.hasta > t.desde THEN sigi_segundos_detenido(t.maquina_id, t.desde, t.hasta) ELSE 0 END AS det
      FROM t
  )
  SELECT c.id, c.desde, c.hasta, c.gpm, c.piezas_por_golpe, c.formato_id, c.color,
         round(c.seg)::integer, round(c.det)::integer,
         round(c.gpm * greatest(c.seg - c.det, 0) / 60.0, 2),
         round(c.gpm * greatest(c.seg - c.det, 0) / 60.0 * c.piezas_por_golpe, 2)
    FROM c ORDER BY c.desde
$$;

CREATE OR REPLACE FUNCTION sigi_produccion_bruta(p_registro uuid)
RETURNS TABLE (golpes numeric, piezas numeric, segundos_marcha integer)
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(golpes), 0), coalesce(sum(piezas), 0), coalesce(sum(greatest(segundos - segundos_detenido, 0)), 0)::integer
    FROM sigi_tramos_gpm(p_registro)
$$;
