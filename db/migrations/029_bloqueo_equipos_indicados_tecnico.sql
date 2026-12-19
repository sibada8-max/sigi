-- 0.16.1 · Sin procedimiento con equipos, el técnico de turno indica qué bloquea (Luis Sibada, 2026-12-19).
-- La cantidad de candados la define el procedimiento del prevencionista (un candado por bomba, válvula o interruptor).
-- Si aún no hay procedimiento cargado, el técnico de turno indica los equipos que bloqueó, un candado por cada uno, y
-- prevención los revisa en terreno al autorizar el inicio. pide_otra: el técnico indica que la otra especialidad también
-- debe bloquear (los bloqueos no se declaran terminados hasta que registre la suya).
ALTER TABLE loto_bloqueo_especialidad
  ADD COLUMN equipos   jsonb   NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(equipos) = 'array'),
  ADD COLUMN pide_otra boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN loto_bloqueo_especialidad.equipos IS 'Equipos que indicó el técnico cuando el trabajo no tiene procedimiento con equipos: [{equipo, candado}]';
