-- 0.4.1 · Técnicos de horario administrativo (decisión de Luis Sibada, 2026-12-11).
-- Ejecutan mantenimiento preventivo y apoyo en horario administrativo; NO reciben ni responden llamados por fallas,
-- pero ven las fallas, los llamados y los bloqueos LOTO activos.
--
-- Se separa la ejecución de órdenes de trabajo (orden.ejecutar) de la atención de solicitudes (solicitud.atender)
-- y se agrega la consulta de bloqueos activos (loto.ver).
-- En una base nueva los permisos y perfiles los carga `npm run db:seed`; en una base existente los carga esta migración.

INSERT INTO permiso (codigo, modulo, descripcion, etapa) VALUES
  ('orden.ejecutar', 'Mantenimiento', 'Ejecutar órdenes de trabajo preventivas y programadas', 4),
  ('loto.ver', 'LOTO', 'Consultar los bloqueos LOTO activos (solo lectura)', 4)
ON CONFLICT (codigo) DO NOTHING;

-- Quien hoy atiende solicitudes seguía ejecutando órdenes: conserva esa capacidad (incluye perfiles creados por el administrador).
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT rol_id, 'orden.ejecutar' FROM rol_permiso WHERE permiso_codigo = 'solicitud.atender'
ON CONFLICT DO NOTHING;

-- Ver bloqueos activos: técnicos, supervisores de especialidad y prevención.
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT DISTINCT rol_id, 'loto.ver' FROM rol_permiso WHERE permiso_codigo IN ('solicitud.atender', 'loto.autorizar', 'loto.ejecutar')
ON CONFLICT DO NOTHING;

-- Perfiles nuevos, solo en una base que ya tiene sus perfiles cargados (en una base nueva los crea la semilla).
DO $$
DECLARE
  r record;
  permisos text[] := ARRAY['maquinas.ver', 'maquinas.ver_todas', 'solicitud.ver', 'orden.ejecutar', 'loto.ejecutar', 'loto.ver', 'permiso_trabajo.solicitar'];
  nuevo uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rol WHERE es_sistema) THEN
    RETURN;
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('TECNICO_ELECTRICO_ADM', 'Técnico eléctrico (horario administrativo)'),
      ('TECNICO_MECANICO_ADM', 'Técnico mecánico (horario administrativo)')) AS t(codigo, nombre)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM rol WHERE codigo = r.codigo) THEN
      INSERT INTO rol (codigo, nombre, descripcion, es_sistema)
      VALUES (r.codigo, r.nombre, 'Ejecuta mantenimiento preventivo y apoyo en horario administrativo. No recibe llamados por fallas; ve fallas, llamados y bloqueos activos.', true)
      RETURNING id INTO nuevo;
      INSERT INTO rol_permiso (rol_id, permiso_codigo) SELECT nuevo, p FROM unnest(permisos) AS p WHERE EXISTS (SELECT 1 FROM permiso WHERE codigo = p);
    END IF;
  END LOOP;
END $$;

-- El administrador general consulta los bloqueos (igual que en una base nueva); no ejecuta órdenes ni atiende solicitudes.
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'loto.ver' FROM rol WHERE codigo = 'ADMIN' AND es_sistema
ON CONFLICT DO NOTHING;
