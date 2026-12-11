-- 0.6.0 · Etapa 6 parte 1: registro de empresas contratistas y de su personal (documento maestro 11 y panel de administrador).
--
-- El contratista no tiene cuenta interna permanente, pero la empresa y cada trabajador quedan identificados (RUT)
-- y trazados. La planta (administración o prevención) registra, aprueba o suspende empresas y su personal, con sus
-- documentos (seguros, inducciones) y vencimientos.

-- Autorizar trabajos de contratistas es una función de seguridad: deja de ser parte del perfil administrador.
DELETE FROM rol_permiso WHERE permiso_codigo = 'contratistas.revisar'
   AND rol_id IN (SELECT id FROM rol WHERE codigo = 'ADMIN' AND es_sistema);
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'admin.contratistas.gestionar' FROM rol WHERE codigo = 'PREVENCIONISTA' AND es_sistema
ON CONFLICT DO NOTHING;

-- RUT chileno: cuerpo sin puntos, guion y dígito verificador (módulo 11).
CREATE OR REPLACE FUNCTION sigi_rut_valido(p text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE cuerpo text; dv text; s integer := 0; m integer := 2; i integer; r integer; esperado text;
BEGIN
  IF p IS NULL OR p !~ '^[0-9]{1,8}-[0-9K]$' THEN RETURN false; END IF;
  cuerpo := split_part(p, '-', 1); dv := split_part(p, '-', 2);
  FOR i IN REVERSE length(cuerpo)..1 LOOP
    s := s + substr(cuerpo, i, 1)::integer * m;
    m := CASE WHEN m = 7 THEN 2 ELSE m + 1 END;
  END LOOP;
  r := 11 - (s % 11);
  esperado := CASE r WHEN 11 THEN '0' WHEN 10 THEN 'K' ELSE r::text END;
  RETURN esperado = dv;
END $$;

CREATE TABLE empresa_contratista (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rut                text NOT NULL UNIQUE CHECK (sigi_rut_valido(rut)),
  razon_social       text NOT NULL CHECK (length(trim(razon_social)) BETWEEN 2 AND 200),
  nombre_fantasia    text CHECK (nombre_fantasia IS NULL OR length(nombre_fantasia) <= 200),
  giro               text CHECK (giro IS NULL OR length(giro) <= 200),
  contacto_nombre    text NOT NULL CHECK (length(trim(contacto_nombre)) BETWEEN 2 AND 200),
  contacto_telefono  text CHECK (contacto_telefono IS NULL OR length(contacto_telefono) <= 40),
  contacto_correo    text CHECK (contacto_correo IS NULL OR contacto_correo ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  estado             text NOT NULL DEFAULT 'ACTIVA' CHECK (estado IN ('PENDIENTE', 'ACTIVA', 'SUSPENDIDA')),
  motivo_estado      text,
  observaciones      text CHECK (observaciones IS NULL OR length(observaciones) <= 2000),
  creada_por         uuid REFERENCES usuario(id) ON DELETE RESTRICT,   -- nulo si la pidió la propia empresa desde el portal
  aprobada_por       uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  aprobada_en        timestamptz,
  creado_en          timestamptz NOT NULL DEFAULT now(),
  actualizado_en     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT empresa_contratista_aprobada_ck CHECK (estado = 'PENDIENTE' OR aprobada_por IS NOT NULL OR creada_por IS NOT NULL)
);

CREATE TABLE trabajador_contratista (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id             uuid NOT NULL REFERENCES empresa_contratista(id) ON DELETE RESTRICT,
  rut                    text NOT NULL CHECK (sigi_rut_valido(rut)),
  nombres                text NOT NULL CHECK (length(trim(nombres)) BETWEEN 1 AND 120),
  apellidos              text NOT NULL CHECK (length(trim(apellidos)) BETWEEN 1 AND 120),
  cargo                  text CHECK (cargo IS NULL OR length(cargo) <= 120),
  telefono               text CHECK (telefono IS NULL OR length(telefono) <= 40),
  induccion_vigente_hasta date,
  activo                 boolean NOT NULL DEFAULT true,
  observaciones          text CHECK (observaciones IS NULL OR length(observaciones) <= 1000),
  creado_por             uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  creado_en              timestamptz NOT NULL DEFAULT now(),
  actualizado_en         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trabajador_contratista_uk UNIQUE (empresa_id, rut)
);
-- Una persona trabaja activa para una sola empresa a la vez.
CREATE UNIQUE INDEX trabajador_contratista_activo_uk ON trabajador_contratista(rut) WHERE activo;

CREATE TABLE empresa_contratista_documento (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id      uuid NOT NULL REFERENCES empresa_contratista(id) ON DELETE RESTRICT,
  trabajador_id   uuid REFERENCES trabajador_contratista(id) ON DELETE RESTRICT,
  archivo_id      uuid NOT NULL REFERENCES archivo(id) ON DELETE RESTRICT,
  descripcion     text NOT NULL CHECK (length(trim(descripcion)) BETWEEN 2 AND 200),
  vence_en        date,
  agregado_por    uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  agregado_en     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX empresa_contratista_documento_idx ON empresa_contratista_documento(empresa_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['empresa_contratista', 'trabajador_contratista'] LOOP
    EXECUTE format('CREATE TRIGGER %I_actualizado BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['empresa_contratista', 'trabajador_contratista', 'empresa_contratista_documento'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;
