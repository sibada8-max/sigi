-- =====================================================================
-- SIGI · Migración 017 · Lectura completa de la carta Gantt (v0.8.0)
-- Pedido de Luis (2026-12-11): al subir la carta Gantt de mantención programada, SIGI debe leerla
-- completa y saber en qué máquina va cada trabajo, sin que el supervisor reescriba la carta.
-- La carta dice casi todo (siglas H2/H3, equipos, sección "MAQUINA ..."); lo que no dice, el
-- supervisor lo elige UNA vez al confirmar y SIGI lo recuerda para las cartas siguientes.
--   TAREA   : (equipo | descripción) → máquina, en cartas de las mismas máquinas (contexto).
--   EQUIPO  : equipo sin siglas (p. ej. "PREPARACION PASTA") → máquina, en cartas de las mismas máquinas.
--             Se usa como sugerencia y la fila igual queda marcada para revisión.
--   PERSONA : nombre como aparece en la carta ("R.COLLIO") → usuario de SIGI.
-- Nada se borra: "Olvidar" desactiva la entrada (queda en auditoría quién y cuándo).
-- =====================================================================
CREATE TABLE carta_conocimiento (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planta_id      uuid NOT NULL REFERENCES planta(id) ON DELETE RESTRICT,
  tipo           text NOT NULL CHECK (tipo IN ('TAREA', 'EQUIPO', 'PERSONA')),
  -- Máquinas que nombra la carta en su título/encabezado (ids ordenados, separados por coma; vacío si no nombra).
  contexto       text NOT NULL DEFAULT '',
  clave          text NOT NULL CHECK (length(clave) BETWEEN 1 AND 500),
  maquina_id     uuid REFERENCES maquina(id) ON DELETE RESTRICT,
  usuario_id     uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  veces          integer NOT NULL DEFAULT 1 CHECK (veces >= 1),
  activo         boolean NOT NULL DEFAULT true,
  aprendido_por  uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  aprendido_en   timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  olvidado_por   uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  olvidado_en    timestamptz,
  ultimo_programa_id uuid REFERENCES programa_mantencion(id) ON DELETE RESTRICT,
  CHECK ((tipo = 'PERSONA') = (usuario_id IS NOT NULL)),
  CHECK ((tipo = 'PERSONA') = (maquina_id IS NULL)),
  CHECK (tipo <> 'PERSONA' OR contexto = ''),
  CHECK (activo OR olvidado_en IS NOT NULL)
);
CREATE UNIQUE INDEX carta_conocimiento_clave_uq ON carta_conocimiento(planta_id, tipo, contexto, clave) WHERE activo;
CREATE INDEX carta_conocimiento_planta_idx ON carta_conocimiento(planta_id) WHERE activo;
CREATE TRIGGER carta_conocimiento_auditoria AFTER INSERT OR UPDATE OR DELETE ON carta_conocimiento FOR EACH ROW EXECUTE FUNCTION sigi_auditar();

-- La carta indica en qué fila está cada trabajo; se guarda en la orden para la trazabilidad (fila de origen en el PDF).
ALTER TABLE orden_trabajo ADD COLUMN carta_fila integer CHECK (carta_fila IS NULL OR carta_fila BETWEEN 1 AND 10000);
