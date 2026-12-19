-- =====================================================================
-- SIGI · Migración 025 · Fallas recurrentes con aviso al supervisor (v0.14.0)
-- Pedido de Luis (2026-12-19): si una falla eléctrica o mecánica se repite más de 5 veces dentro de
-- 3 días, SIGI avisa directo al supervisor eléctrico o mecánico para que la incluya en la carta Gantt
-- o la revise a fondo. SIGI asocia palabras: "falla de calefactor" y "calefactor dañado" son la
-- misma falla (palabras de falla genéricas se ignoran, plurales y errores de tipeo se reconocen,
-- y los grupos de palabras asociadas los edita el supervisor).
--   · Se cuentan los reportes de la MISMA máquina y la MISMA especialidad dentro de la ventana.
--   · Varios reportes de una misma detención cuentan una sola vez.
--   · Mientras el aviso está abierto (o en revisión, o programado) los reportes nuevos se suman a él;
--     después de cerrado, se vuelve a contar desde cero.
-- La detección no detiene el registro de la falla: corre después de confirmarla.
-- =====================================================================

-- Configuración (una sola fila, editable por quien gestiona el preventivo).
CREATE TABLE configuracion_recurrencia (
  id                      boolean PRIMARY KEY DEFAULT true CHECK (id),
  activo                  boolean NOT NULL DEFAULT true,
  ventana_horas           integer NOT NULL DEFAULT 72 CHECK (ventana_horas BETWEEN 1 AND 720),
  -- Se avisa cuando las repeticiones SUPERAN este número (Luis: "más de 5 veces").
  repeticiones_permitidas integer NOT NULL DEFAULT 5 CHECK (repeticiones_permitidas BETWEEN 1 AND 100),
  -- Palabras que no identifican la falla (además de las que SIGI ya ignora: "falla", "dañado", "no funciona"...).
  palabras_ignoradas      text[] NOT NULL DEFAULT '{}',
  actualizado_por         uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  actualizado_en          timestamptz NOT NULL DEFAULT now()
);
INSERT INTO configuracion_recurrencia DEFAULT VALUES;
CREATE TRIGGER configuracion_recurrencia_auditoria AFTER INSERT OR UPDATE OR DELETE ON configuracion_recurrencia FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- Grupos de palabras asociadas: todas cuentan como la misma pieza o sistema.
CREATE TABLE recurrencia_grupo (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre          text NOT NULL CHECK (length(trim(nombre)) BETWEEN 2 AND 80),
  palabras        text[] NOT NULL CHECK (cardinality(palabras) BETWEEN 1 AND 50),
  activo          boolean NOT NULL DEFAULT true,
  creado_por      uuid REFERENCES usuario(id) ON DELETE RESTRICT,   -- NULL: grupo inicial de SIGI
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX recurrencia_grupo_nombre_uq ON recurrencia_grupo(lower(nombre)) WHERE activo;
CREATE TRIGGER recurrencia_grupo_actualizado BEFORE UPDATE ON recurrencia_grupo FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado();
CREATE TRIGGER recurrencia_grupo_auditoria AFTER INSERT OR UPDATE OR DELETE ON recurrencia_grupo FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER recurrencia_grupo_sin_borrado BEFORE DELETE ON recurrencia_grupo FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado();

-- Grupos iniciales (palabras sin tildes, en minúscula y en singular). El supervisor los corrige o agrega otros.
INSERT INTO recurrencia_grupo (nombre, palabras) VALUES
  ('Calefactor',            '{calefactor,calefactora,calefaccion,resistencia,calentador}'),
  ('Termocupla',            '{termocupla,termopar,pt100,sensor temperatura}'),
  ('Motor',                 '{motor,motorreductor}'),
  ('Variador de frecuencia','{variador,vdf,drive,convertidor}'),
  ('Bomba',                 '{bomba,motobomba}'),
  ('Vacío',                 '{vacio,vacuometro,bomba vacio}'),
  ('Sensor',                '{sensor,fotocelda,fotocelula,inductivo,capacitivo,final carrera}'),
  ('Cilindro neumático',    '{cilindro,piston,actuador}'),
  ('Válvula',               '{valvula,electrovalvula,solenoide}'),
  ('Aire comprimido',       '{aire,neumatico,neumatica,manguera aire}'),
  ('Sistema hidráulico',    '{hidraulico,hidraulica,aceite,unidad hidraulica}'),
  ('Rodamiento',            '{rodamiento,cojinete,descanso}'),
  ('Correa',                '{correa,banda}'),
  ('Cadena',                '{cadena,pinon,catalina}'),
  ('Reductor',              '{reductor,caja reductora,engranaje}'),
  ('Molde',                 '{molde,matriz,malla}'),
  ('Contactor y protecciones','{contactor,rele,guardamotor,termico,disyuntor,fusible}'),
  ('Tablero eléctrico',     '{tablero,gabinete}'),
  ('PLC y HMI',             '{plc,hmi,pantalla,tarjeta,modulo}'),
  ('Encoder',               '{encoder,codificador}'),
  ('Transportador',         '{transportador,cinta,rodillo}');

-- Aviso de falla recurrente.
CREATE TABLE falla_recurrente (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo                  text NOT NULL,
  maquina_id              uuid NOT NULL REFERENCES maquina(id) ON DELETE RESTRICT,
  especialidad_id         uuid REFERENCES especialidad(id) ON DELETE RESTRICT,
  -- Clave con que SIGI agrupó los reportes: "g:<id de grupo>" o la palabra misma.
  termino                 text NOT NULL CHECK (length(termino) BETWEEN 1 AND 120),
  nombre                  text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 120),
  palabras                text[] NOT NULL DEFAULT '{}',
  estado                  text NOT NULL DEFAULT 'ABIERTA' CHECK (estado IN ('ABIERTA', 'EN_REVISION', 'EN_CARTA_GANTT', 'CERRADA', 'DESCARTADA')),
  cantidad                integer NOT NULL CHECK (cantidad >= 1),
  primera_en              timestamptz NOT NULL,
  ultima_en               timestamptz NOT NULL,
  ventana_horas           integer NOT NULL,
  repeticiones_permitidas integer NOT NULL,
  orden_id                uuid REFERENCES orden_trabajo(id) ON DELETE RESTRICT,
  revisada_por            uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  revisada_en             timestamptz,
  nota_revision           text,
  cerrada_por             uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  cerrada_en              timestamptz,
  motivo_cierre           text,
  detectada_en            timestamptz NOT NULL DEFAULT clock_timestamp(),
  actualizado_en          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT falla_recurrente_codigo_uk UNIQUE (codigo),
  CONSTRAINT falla_recurrente_cierre_ck CHECK (estado NOT IN ('CERRADA', 'DESCARTADA')
    OR (cerrada_por IS NOT NULL AND cerrada_en IS NOT NULL AND length(trim(coalesce(motivo_cierre, ''))) >= 3)),
  CONSTRAINT falla_recurrente_revision_ck CHECK (estado <> 'EN_REVISION' OR (revisada_por IS NOT NULL AND revisada_en IS NOT NULL)),
  CONSTRAINT falla_recurrente_gantt_ck CHECK (estado <> 'EN_CARTA_GANTT' OR orden_id IS NOT NULL)
);
-- Un solo aviso vigente por máquina, especialidad y término.
CREATE UNIQUE INDEX falla_recurrente_vigente_uq ON falla_recurrente(maquina_id, coalesce(especialidad_id, '00000000-0000-0000-0000-000000000000'::uuid), termino)
  WHERE estado IN ('ABIERTA', 'EN_REVISION', 'EN_CARTA_GANTT');
CREATE INDEX falla_recurrente_estado_idx ON falla_recurrente(estado, detectada_en DESC);
CREATE TRIGGER falla_recurrente_actualizado BEFORE UPDATE ON falla_recurrente FOR EACH ROW EXECUTE FUNCTION sigi_tocar_actualizado();
CREATE TRIGGER falla_recurrente_auditoria AFTER INSERT OR UPDATE OR DELETE ON falla_recurrente FOR EACH ROW EXECUTE FUNCTION sigi_auditar();
CREATE TRIGGER falla_recurrente_sin_borrado BEFORE DELETE ON falla_recurrente FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado();

-- Reportes de falla que forman el aviso.
CREATE TABLE falla_recurrente_falla (
  falla_recurrente_id uuid NOT NULL REFERENCES falla_recurrente(id) ON DELETE RESTRICT,
  falla_id            uuid NOT NULL REFERENCES falla(id) ON DELETE RESTRICT,
  agregada_en         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (falla_recurrente_id, falla_id)
);
CREATE INDEX falla_recurrente_falla_falla_idx ON falla_recurrente_falla(falla_id);
CREATE TRIGGER falla_recurrente_falla_auditoria AFTER INSERT OR UPDATE OR DELETE ON falla_recurrente_falla FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- Aviso al supervisor ligado a la falla recurrente.
ALTER TABLE notificacion ADD COLUMN falla_recurrente_id uuid REFERENCES falla_recurrente(id) ON DELETE RESTRICT;
ALTER TABLE notificacion DROP CONSTRAINT notificacion_tipo_check;
ALTER TABLE notificacion ADD CONSTRAINT notificacion_tipo_check CHECK (tipo IN ('NUEVA_FALLA', 'FALLA_CRITICA', 'SIN_RESPUESTA', 'TECNICO_ASIGNADO', 'TECNICO_EN_CAMINO',
  'TECNICO_EN_INTERVENCION', 'REPARACION_FINALIZADA', 'PRODUCCION_REANUDADA', 'SOLICITUD_APOYO', 'SOLICITUD_DERIVADA', 'SOLICITUD_BLOQUEO', 'BLOQUEOS_TERMINADOS',
  'BLOQUEO_RECHAZADO', 'TRABAJO_AUTORIZADO', 'PENDIENTE_PUESTA_EN_MARCHA', 'LOTO_AUTOVERIFICADO', 'PREVENTIVO_PROXIMO', 'PREVENTIVO_ATRASADO', 'ORDEN_ASIGNADA',
  'ORDEN_EJECUTADA', 'RETIRO_EXCEPCIONAL', 'PERMISO_TRABAJO', 'CONTRATISTA', 'FALLA_RECURRENTE'));
