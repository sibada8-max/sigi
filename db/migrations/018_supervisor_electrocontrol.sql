-- =====================================================================
-- SIGI · Migración 018 · "Supervisor eléctrico" pasa a llamarse "Supervisor de electrocontrol" (v0.8.1)
-- Pedido de Luis (2026-12-11). Solo cambia el nombre visible: el código SUPERVISOR_ELECTRICO, los permisos,
-- las responsabilidades y los usuarios no cambian. Si el administrador ya le había puesto otro nombre, se respeta.
-- =====================================================================
UPDATE rol SET nombre = 'Supervisor de electrocontrol',
               descripcion = CASE WHEN descripcion = 'Supervisión de turno más gestión del área eléctrica.'
                                  THEN 'Supervisión de turno más gestión del área de electrocontrol (eléctrica).' ELSE descripcion END
 WHERE codigo = 'SUPERVISOR_ELECTRICO' AND nombre = 'Supervisor eléctrico';
UPDATE puesto_trabajo SET nombre = 'Supervisor de electrocontrol' WHERE nombre = 'Supervisor eléctrico';
