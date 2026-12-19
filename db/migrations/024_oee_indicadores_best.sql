-- =====================================================================
-- SIGI · Migración 024 · OEE e indicadores de mantenimiento (v0.13.0)
-- Pedido de Luis (2026-12-19): CHIMOLSA (Biopackaging CMPC) gestiona con el sistema BEST / Plan K2, que usa el OEE
-- y los indicadores de mantenimiento (MTBF, MTTR). SIGI los calcula con lo que ya registra:
--   Disponibilidad = tiempo operativo / tiempo planificado (detenciones registradas)
--   Rendimiento    = golpes reales / golpes a velocidad nominal (GPM informado vs GPM nominal, en tiempo de marcha)
--   Calidad        = bandejas buenas / bandejas brutas (rechazo que registra control de calidad por registro de producción)
--   OEE            = Disponibilidad × Rendimiento × Calidad
--   MTBF = tiempo operativo / fallas técnicas · MTTR = tiempo detenido por fallas técnicas / fallas técnicas
-- =====================================================================

-- Velocidad nominal (golpes por minuto estándar) por máquina; un formato puede tener la suya propia.
-- Vacío = sin velocidad nominal: el rendimiento (y el OEE) de esa máquina queda sin calcular hasta configurarla.
ALTER TABLE maquina ADD COLUMN gpm_nominal numeric(8,2) CHECK (gpm_nominal > 0 AND gpm_nominal <= 1000);
ALTER TABLE formato_fabricacion ADD COLUMN gpm_nominal numeric(8,2) CHECK (gpm_nominal > 0 AND gpm_nominal <= 1000);

-- Detenciones planificadas (no restan disponibilidad: salen del tiempo planificado). Solo tipos operacionales:
-- una falla técnica nunca es planificada. Cada planta marca los suyos en Administración → Tipos de detención.
ALTER TABLE tipo_detencion ADD COLUMN planificada boolean NOT NULL DEFAULT false;
ALTER TABLE tipo_detencion ADD CONSTRAINT tipo_detencion_planificada_ck CHECK (NOT planificada OR categoria = 'OPERACIONAL');

-- Rechazo de cada registro de producción (bandejas o unidades no conformes). Lo registra SOLO control de calidad
-- (decisión de Luis, 2026-12-19), no el operador. Se puede corregir: cada cambio queda en el evento y en la auditoría.
ALTER TABLE registro_produccion
  ADD COLUMN piezas_rechazadas numeric(14,2) CHECK (piezas_rechazadas >= 0),
  ADD COLUMN causa_rechazo text CHECK (causa_rechazo IS NULL OR length(trim(causa_rechazo)) BETWEEN 1 AND 300),
  ADD COLUMN rechazo_registrado_por uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  ADD COLUMN rechazo_registrado_en timestamptz,
  ADD CONSTRAINT registro_rechazo_ck CHECK (piezas_rechazadas IS NULL OR (rechazo_registrado_por IS NOT NULL AND rechazo_registrado_en IS NOT NULL));

-- Control de calidad: permiso, perfil y departamento (en una base nueva los carga la semilla).
INSERT INTO permiso (codigo, modulo, descripcion, etapa) VALUES
  ('calidad.rechazo.registrar', 'Calidad', 'Registrar el rechazo de producción por máquina y turno (control de calidad)', 2)
ON CONFLICT (codigo) DO NOTHING;
DO $$
DECLARE nuevo uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM rol WHERE es_sistema) AND NOT EXISTS (SELECT 1 FROM rol WHERE codigo = 'CONTROL_CALIDAD') THEN
    INSERT INTO rol (codigo, nombre, descripcion, es_sistema)
    VALUES ('CONTROL_CALIDAD', 'Control de calidad', 'Registra el rechazo de producción por máquina y turno: da la calidad del OEE. Solo calidad registra el rechazo.', true)
    RETURNING id INTO nuevo;
    INSERT INTO rol_permiso (rol_id, permiso_codigo)
    SELECT nuevo, p FROM unnest(ARRAY['maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'calidad.rechazo.registrar', 'indicadores.ver']) AS p
     WHERE EXISTS (SELECT 1 FROM permiso WHERE codigo = p);
  END IF;
END $$;
-- Perfiles de los cargos del organigrama de CHIMOLSA (Luis, 2026-12-19), solo en una base que ya tiene perfiles
-- (en una base nueva los crea la semilla). Jefe de turno = Supervisor de turno; ingeniero de prevención = Prevencionista.
DO $$
DECLARE r record; nuevo uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rol WHERE es_sistema) THEN RETURN; END IF;
  FOR r IN SELECT * FROM (VALUES
      ('SUBGERENTE_PLANTA', 'Subgerente de planta', 'Dirige la planta: consulta todo el estado de planta, indicadores (OEE, MTBF, MTTR), reportes y auditoría. Sin escritura operacional.', ARRAY['maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'solicitud.ver', 'loto.ver', 'supervision.panel', 'indicadores.ver', 'reportes.exportar', 'auditoria.ver']),
      ('JEFE_MANTENIMIENTO', 'Jefe de mantenimiento y servicios industriales', 'Dirige mantenimiento: asigna y prioriza, programa el preventivo y la carta Gantt, aprueba retiros excepcionales como supervisión, programa contratistas y exporta reportes. No atiende llamados ni ejecuta órdenes.', ARRAY['maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver', 'supervision.panel', 'indicadores.ver', 'solicitud.asignar', 'preventivo.gestionar', 'loto.ver', 'permiso_trabajo.solicitar', 'reportes.exportar', 'repuestos.gestionar', 'loto.retiro.aprobar_supervision', 'contratistas.trabajos.programar', 'permiso_trabajo.firmar_supervisor', 'auditoria.ver']),
      ('JEFE_PRODUCCION', 'Jefe de producción', 'Dirige producción: panel de planta, formatos de fabricación, puesta en marcha, indicadores y reportes.', ARRAY['maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver', 'puesta_marcha.confirmar', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar', 'reportes.exportar', 'auditoria.ver']),
      ('JEFE_LINEA', 'Jefe de línea', 'Supervisa su línea de producción: panel de planta, fallas, puesta en marcha, formatos e indicadores.', ARRAY['maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver', 'puesta_marcha.confirmar', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar']),
      ('JEFE_PROCESOS', 'Jefe de procesos', 'Sigue el proceso productivo: producción, formatos e indicadores (OEE, calidad) y reportes.', ARRAY['maquinas.ver', 'maquinas.ver_todas', 'produccion.ver', 'solicitud.ver', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar', 'reportes.exportar']),
      ('SUPERVISOR_MATRICERIA', 'Supervisor de matricería', 'Supervisión de turno más gestión de matricería (moldes): asigna, programa preventivo, LOTO como supervisor y contratistas.', ARRAY['maquinas.ver', 'maquinas.ver_todas', 'falla.registrar', 'produccion.ver', 'solicitud.ver', 'puesta_marcha.confirmar', 'supervision.panel', 'indicadores.ver', 'produccion.formato.asignar', 'solicitud.asignar', 'solicitud.atender', 'orden.ejecutar', 'preventivo.gestionar', 'loto.ver', 'loto.ejecutar', 'permiso_trabajo.solicitar', 'reportes.exportar', 'repuestos.gestionar', 'loto.retiro.aprobar_supervision', 'loto.candado_supervisor', 'contratistas.trabajos.programar', 'permiso_trabajo.firmar_supervisor']),
      ('PLANIFICADOR_MANTENIMIENTO', 'Planificador programador de mantenimiento', 'Programa el mantenimiento: planes preventivos, carta Gantt, órdenes, repuestos, trabajos de contratistas y reportes (también para SAP). No ejecuta trabajos.', ARRAY['maquinas.ver', 'maquinas.ver_todas', 'solicitud.ver', 'loto.ver', 'preventivo.gestionar', 'supervision.panel', 'indicadores.ver', 'reportes.exportar', 'repuestos.gestionar', 'contratistas.trabajos.programar']),
      ('PREPARADOR_PASTA', 'Preparador de pasta', 'Prepara la pasta (depende del jefe de turno): notifica fallas y detenciones de sus equipos, confirma la puesta en marcha y consulta la producción.', ARRAY['maquinas.ver', 'falla.registrar', 'puesta_marcha.confirmar', 'produccion.ver'])
    ) AS t(codigo, nombre, descripcion, permisos)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM rol WHERE codigo = r.codigo) THEN
      INSERT INTO rol (codigo, nombre, descripcion, es_sistema) VALUES (r.codigo, r.nombre, r.descripcion, true) RETURNING id INTO nuevo;
      INSERT INTO rol_permiso (rol_id, permiso_codigo) SELECT nuevo, p FROM unnest(r.permisos) AS p WHERE EXISTS (SELECT 1 FROM permiso WHERE codigo = p);
    END IF;
  END LOOP;
END $$;

INSERT INTO departamento (planta_id, nombre)
SELECT p.id, 'Control de calidad' FROM planta p
 WHERE EXISTS (SELECT 1 FROM departamento d WHERE d.planta_id = p.id)
   AND NOT EXISTS (SELECT 1 FROM departamento d WHERE d.planta_id = p.id AND lower(d.nombre) IN ('control de calidad', 'calidad'));

-- Base del tiempo planificado (configurable por planta):
--   CALENDARIO = 24 h del día menos detenciones planificadas.
--   REGISTRO   = solo el tiempo con registro de producción abierto, menos detenciones planificadas.
ALTER TABLE planta ADD COLUMN oee_base text NOT NULL DEFAULT 'CALENDARIO' CHECK (oee_base IN ('CALENDARIO', 'REGISTRO'));

-- Una detención es planificada si todas las fallas que la componen son de un tipo planificado
-- (si se suma una falla no planificada, toda la detención pasa a restar disponibilidad).
CREATE OR REPLACE FUNCTION sigi_detencion_planificada(p_detencion uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(bool_and(t.planificada), false)
    FROM falla f JOIN tipo_detencion t ON t.id = f.tipo_detencion_id
   WHERE f.detencion_id = p_detencion
$$;

CREATE OR REPLACE FUNCTION sigi_segundos_multirango(p tstzmultirange) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(sum(extract(epoch FROM upper(r) - lower(r))), 0) FROM unnest(coalesce(p, '{}'::tstzmultirange)) r
$$;

-- Componentes del OEE de una máquina en un intervalo (hora del servidor; un intervalo que llega al futuro se corta en ahora).
-- Devuelve segundos y cantidades; las razones se calculan al agregar (suma de componentes, nunca promedio de porcentajes).
CREATE OR REPLACE FUNCTION sigi_oee_componentes(p_maquina uuid, p_desde timestamptz, p_hasta timestamptz)
RETURNS TABLE (
  seg_calendario numeric,      -- duración del intervalo (hasta ahora)
  seg_base numeric,            -- tiempo base: calendario o con registro de producción, según la planta
  seg_planificadas numeric,    -- detenciones planificadas dentro de la base
  seg_no_planificadas numeric, -- detenciones no planificadas dentro de la base (pérdida de disponibilidad)
  seg_tecnicas numeric,        -- detenciones por falla técnica dentro del intervalo
  fallas_tecnicas integer,     -- detenciones técnicas que comenzaron en el intervalo
  seg_sin_registro numeric,    -- tiempo operativo sin registro de producción abierto
  seg_marcha_gpm numeric,      -- tiempo en marcha con GPM informado
  seg_marcha_nominal numeric,  -- tiempo en marcha con GPM informado y velocidad nominal configurada
  golpes numeric,              -- golpes reales (GPM informado × marcha)
  golpes_con_nominal numeric,  -- golpes reales donde hay velocidad nominal
  golpes_nominales numeric,    -- golpes a velocidad nominal en el mismo tiempo de marcha
  piezas numeric,              -- bandejas brutas
  piezas_rechazadas numeric    -- rechazo prorrateado según la parte del registro que cae en el intervalo
)
LANGUAGE sql STABLE AS $$
  WITH par AS (
    SELECT p_desde AS d, greatest(p_desde, least(p_hasta, now())) AS h,
           (SELECT pl.oee_base FROM maquina m JOIN area a ON a.id = m.area_id JOIN nave n ON n.id = a.nave_id JOIN planta pl ON pl.id = n.planta_id
             WHERE m.id = p_maquina) AS base
  ), ventana AS (
    SELECT tstzmultirange(tstzrange(par.d, par.h, '[)')) AS v FROM par
  ), det AS (
    SELECT tstzrange(x.inicio, coalesce(x.fin, now()), '[)') AS r, x.categoria, sigi_detencion_planificada(x.id) AS plan, x.inicio
      FROM detencion x, par
     WHERE x.maquina_id = p_maquina AND tstzrange(x.inicio, coalesce(x.fin, now()), '[)') && tstzrange(par.d, par.h, '[)')
  ), reg AS (
    SELECT coalesce(range_agg(tstzrange(r.hora_inicio, coalesce(r.hora_fin, now()), '[)')), '{}'::tstzmultirange) * (SELECT v FROM ventana) AS m
      FROM registro_produccion r, par
     WHERE r.maquina_id = p_maquina AND tstzrange(r.hora_inicio, coalesce(r.hora_fin, now()), '[)') && tstzrange(par.d, par.h, '[)')
  ), mr AS (
    SELECT (SELECT v FROM ventana) AS cal,
           coalesce((SELECT range_agg(r) FROM det), '{}'::tstzmultirange) * (SELECT v FROM ventana) AS todas,
           coalesce((SELECT range_agg(r) FROM det WHERE plan), '{}'::tstzmultirange) * (SELECT v FROM ventana) AS plan,
           coalesce((SELECT range_agg(r) FROM det WHERE categoria = 'TECNICA'), '{}'::tstzmultirange) * (SELECT v FROM ventana) AS tec,
           (SELECT m FROM reg) AS reg
  ), b AS (
    SELECT mr.*, CASE WHEN par.base = 'REGISTRO' THEN mr.reg ELSE mr.cal END AS base FROM mr, par
  ), tramos AS (
    SELECT g.gpm, g.piezas_por_golpe, coalesce(f.gpm_nominal, m.gpm_nominal) AS nominal, r.id AS registro_id, r.produccion_bruta, r.piezas_rechazadas,
           tstzrange(g.desde, coalesce(lead(g.desde) OVER (PARTITION BY g.registro_produccion_id ORDER BY g.desde), r.hora_fin, now()), '[)') AS rango
      FROM registro_gpm g JOIN registro_produccion r ON r.id = g.registro_produccion_id JOIN maquina m ON m.id = g.maquina_id
      LEFT JOIN formato_fabricacion f ON f.id = g.formato_id, par
     WHERE g.maquina_id = p_maquina AND tstzrange(r.hora_inicio, coalesce(r.hora_fin, now()), '[)') && tstzrange(par.d, par.h, '[)')
  ), marcha AS (
    SELECT t.*, sigi_segundos_multirango((tstzmultirange(t.rango) * (SELECT cal FROM b)) - (SELECT todas FROM b)) AS seg
      FROM tramos t WHERE NOT isempty(t.rango)
  ), prod AS (
    SELECT coalesce(sum(seg), 0) AS seg_gpm,
           coalesce(sum(seg) FILTER (WHERE nominal IS NOT NULL), 0) AS seg_nom,
           coalesce(sum(gpm * seg / 60.0), 0) AS golpes,
           coalesce(sum(gpm * seg / 60.0) FILTER (WHERE nominal IS NOT NULL), 0) AS golpes_nom_real,
           coalesce(sum(nominal * seg / 60.0) FILTER (WHERE nominal IS NOT NULL), 0) AS golpes_nominales,
           coalesce(sum(gpm * seg / 60.0 * piezas_por_golpe), 0) AS piezas,
           coalesce(sum(CASE WHEN piezas_rechazadas IS NOT NULL AND produccion_bruta > 0
                             THEN gpm * seg / 60.0 * piezas_por_golpe * least(piezas_rechazadas / produccion_bruta, 1) ELSE 0 END), 0) AS rechazo
      FROM marcha
  )
  SELECT sigi_segundos_multirango(b.cal),
         sigi_segundos_multirango(b.base),
         sigi_segundos_multirango(b.base * b.plan),
         sigi_segundos_multirango((b.base * b.todas) - b.plan),
         sigi_segundos_multirango(b.tec),
         (SELECT count(*)::int FROM det, par WHERE det.categoria = 'TECNICA' AND det.inicio >= par.d AND det.inicio < par.h),
         sigi_segundos_multirango(((b.base - b.todas) - b.reg)),
         prod.seg_gpm, prod.seg_nom, prod.golpes, prod.golpes_nom_real, prod.golpes_nominales, prod.piezas, prod.rechazo
    FROM b, prod
$$;
