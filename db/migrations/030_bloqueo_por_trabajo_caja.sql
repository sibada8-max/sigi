-- 0.17.0 · Un bloqueo por trabajo de la carta Gantt, cada uno con su caja departamental (Luis Sibada, 2026-12-19).
-- Los trabajos de una detención no siempre son en la misma zona de la máquina, así que cada trabajo lleva su propio
-- permiso LOTO: lo que indica su procedimiento (tarea tipo) o, si no hay procedimiento con equipos, lo que decide el
-- técnico de turno. Cada permiso usa su propia caja de bloqueo departamental, que el técnico identifica al bloquear
-- para que ejecutores, supervisor y prevención sepan dónde poner su candado.
-- El bloqueo grupal (un permiso para varios trabajos) ya no se crea; los que existan siguen funcionando hasta cerrarse.
ALTER TABLE permiso_loto ADD COLUMN caja_departamental text
  CHECK (caja_departamental IS NULL OR length(btrim(caja_departamental)) BETWEEN 1 AND 100);
COMMENT ON COLUMN permiso_loto.caja_departamental IS 'Caja de bloqueo departamental donde quedan las llaves y los candados de este trabajo (número o ubicación)';
