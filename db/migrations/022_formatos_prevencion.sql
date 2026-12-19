-- 0.11.0 · Permisos de trabajo y verificador LOTO según los formatos en papel de prevención de riesgos de CHIMOLSA
-- ("Permisos y verificadores 3.xlsx" y "Verificador Operacional - LOTO.pdf", V 0.2). Decisión de Luis Sibada, 2026-12-19:
-- "Sí, todo como en el papel"; prevención sigue firmando siempre (ningún control existente se quita).
--
-- Permisos de trabajo:
--   * Cada tipo guarda su formato: preguntas reales (SÍ / N/A), examen por trabajador, declaración, mediciones de atmósfera,
--     vigilancia contra incendio, firmas de autorización además de prevención y preguntas de la verificación final.
--   * Cada trabajador firma el permiso desde su usuario (nombre y firma del papel) antes de la autorización.
--   * Firmas de autorización por rol: SOLICITANTE (quien pide el servicio), SUPERVISOR (supervisor CHIMOLSA a cargo) y
--     ENCARGADO_AREA (toma conocimiento del encargado del área). Prevención autoriza después y no firma otro rol.
--   * Datos del encabezado: N° APTS/ATS, departamento solicitante, personal propio o contratista.
-- Verificador LOTO:
--   * Encabezado: área solicitante y empresa (planta o EE.CC.).
--   * III. Metodología de bloqueo (6 preguntas SÍ/NO/N/A con observación), obligatoria al declarar los bloqueos terminados.
--   * V. Firmas del supervisor de trabajo y del solicitante del servicio (prevención ya firma: firmado_por).
--   * VI. Cierre del verificador con sus preguntas, responsable, fecha, hora y firma.
--   * Energías gas y vapor.

-- ---------------------------------------------------------------------------------------------- Energías gas y vapor
ALTER TABLE punto_aislamiento DROP CONSTRAINT IF EXISTS punto_aislamiento_tipo_energia_check;
ALTER TABLE punto_aislamiento ADD CONSTRAINT punto_aislamiento_tipo_energia_check
  CHECK (tipo_energia IN ('ELECTRICA', 'NEUMATICA', 'HIDRAULICA', 'MECANICA', 'TERMICA', 'ALMACENADA', 'QUIMICA', 'GRAVITACIONAL', 'GAS', 'VAPOR', 'OTRA'));
ALTER TABLE maquina_ficha_loto DROP CONSTRAINT IF EXISTS maquina_ficha_loto_energias_check;
ALTER TABLE maquina_ficha_loto ADD CONSTRAINT maquina_ficha_loto_energias_check
  CHECK (energias <@ ARRAY['ELECTRICA', 'NEUMATICA', 'HIDRAULICA', 'MECANICA', 'TERMICA', 'ALMACENADA', 'QUIMICA', 'GRAVITACIONAL', 'GAS', 'VAPOR', 'OTRA']);
ALTER TABLE procedimiento_trabajo DROP CONSTRAINT IF EXISTS procedimiento_trabajo_energias_check;
ALTER TABLE procedimiento_trabajo ADD CONSTRAINT procedimiento_trabajo_energias_check
  CHECK (energias <@ ARRAY['ELECTRICA', 'NEUMATICA', 'HIDRAULICA', 'MECANICA', 'TERMICA', 'ALMACENADA', 'QUIMICA', 'GRAVITACIONAL', 'GAS', 'VAPOR', 'OTRA']);

-- ---------------------------------------------------------------------------------------------- Permiso nuevo
INSERT INTO permiso (codigo, modulo, descripcion, etapa) VALUES
  ('permiso_trabajo.firmar_supervisor', 'Prevención', 'Firmar como supervisor CHIMOLSA a cargo en los permisos de trabajo y el verificador LOTO', 5)
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO rol_permiso (rol_id, permiso_codigo)
SELECT id, 'permiso_trabajo.firmar_supervisor' FROM rol WHERE codigo IN ('SUPERVISOR_ELECTRICO', 'SUPERVISOR_MECANICO') AND es_sistema
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------------------- Formato por tipo de permiso
ALTER TABLE tipo_permiso_trabajo
  ADD COLUMN formato                text CHECK (formato IS NULL OR length(formato) <= 200),
  ADD COLUMN nota                   text CHECK (nota IS NULL OR length(nota) <= 1000),
  ADD COLUMN examen_trabajador      text CHECK (examen_trabajador IS NULL OR length(examen_trabajador) BETWEEN 3 AND 120),
  ADD COLUMN declaracion_trabajador text CHECK (declaracion_trabajador IS NULL OR length(declaracion_trabajador) BETWEEN 3 AND 1000),
  ADD COLUMN mediciones_atmosfera   boolean NOT NULL DEFAULT false,
  ADD COLUMN vigilancia_minutos     integer CHECK (vigilancia_minutos IS NULL OR vigilancia_minutos BETWEEN 1 AND 480),
  -- Firmas de autorización además de prevención: [{"rol": "SOLICITANTE" | "SUPERVISOR" | "ENCARGADO_AREA", "etiqueta": "..."}]
  ADD COLUMN firmas                 jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(firmas) = 'array'),
  ADD COLUMN cierre_preguntas       text[] NOT NULL DEFAULT ARRAY['La faena finalizó sin incidentes'] CHECK (cardinality(cierre_preguntas) <= 10);

ALTER TABLE permiso_trabajo
  ADD COLUMN n_apts                   text CHECK (n_apts IS NULL OR length(n_apts) <= 60),
  ADD COLUMN departamento_solicitante text CHECK (departamento_solicitante IS NULL OR length(departamento_solicitante) <= 120),
  ADD COLUMN personal                 text NOT NULL DEFAULT 'PROPIO' CHECK (personal IN ('PROPIO', 'CONTRATISTA')),
  ADD COLUMN empresa_contratista      text CHECK (empresa_contratista IS NULL OR length(empresa_contratista) <= 200),
  ADD COLUMN otra_medida              text CHECK (otra_medida IS NULL OR length(otra_medida) <= 500),
  ADD COLUMN termino_faena            timestamptz,
  ADD COLUMN vigilancia_inicio        timestamptz,
  ADD COLUMN vigilancia_termino       timestamptz,
  -- Verificación final: [{"pregunta": "...", "respuesta": "SI" | "NO" | "NA"}]
  ADD COLUMN cierre_respuestas        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(cierre_respuestas) = 'array'),
  ADD CONSTRAINT permiso_trabajo_vigilancia_ck CHECK (vigilancia_termino IS NULL OR (vigilancia_inicio IS NOT NULL AND vigilancia_termino > vigilancia_inicio));

-- Firma de cada trabajador ("Personas que realizarán el trabajo, nombre y firma") con su examen y la declaración del tipo.
ALTER TABLE permiso_trabajo_trabajador
  ADD COLUMN examen               boolean,
  ADD COLUMN firmado_en           timestamptz,
  ADD COLUMN firma_metodo         text CHECK (firma_metodo IN ('password', 'pin')),
  ADD COLUMN declaracion_aceptada boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT permiso_trabajo_trabajador_firma_ck CHECK ((firmado_en IS NULL) = (firma_metodo IS NULL));

CREATE TABLE permiso_trabajo_firma (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permiso_trabajo_id uuid NOT NULL REFERENCES permiso_trabajo(id) ON DELETE RESTRICT,
  rol                text NOT NULL CHECK (rol IN ('SOLICITANTE', 'SUPERVISOR', 'ENCARGADO_AREA')),
  usuario_id         uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  firmado_en         timestamptz NOT NULL DEFAULT clock_timestamp(),
  metodo             text NOT NULL CHECK (metodo IN ('password', 'pin')),
  observaciones      text CHECK (observaciones IS NULL OR length(observaciones) <= 1000),
  -- Una corrección del solicitante deja sin efecto las firmas previas (se firma lo que se corrigió).
  anulada_en         timestamptz,
  anulada_motivo     text
);
CREATE UNIQUE INDEX permiso_trabajo_firma_vigente_uk ON permiso_trabajo_firma(permiso_trabajo_id, rol) WHERE anulada_en IS NULL;

CREATE TABLE permiso_trabajo_medicion (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permiso_trabajo_id uuid NOT NULL REFERENCES permiso_trabajo(id) ON DELETE RESTRICT,
  medido_en          timestamptz NOT NULL,
  o2                 numeric(5,2) NOT NULL CHECK (o2 BETWEEN 0 AND 100),
  lie                numeric(6,2) NOT NULL CHECK (lie BETWEEN 0 AND 100),
  co                 numeric(8,2) NOT NULL CHECK (co >= 0),
  h2s                numeric(8,2) NOT NULL CHECK (h2s >= 0),
  otro               text CHECK (otro IS NULL OR length(otro) <= 200),
  -- Límites del formato: O2 18,5 a 23,5 %; gases inflamables 0 % LIE; CO 0 ppm; H2S 0 ppm.
  dentro_limites     boolean GENERATED ALWAYS AS (o2 BETWEEN 18.5 AND 23.5 AND lie = 0 AND co = 0 AND h2s = 0) STORED,
  registrado_por     uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  registrado_en      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX permiso_trabajo_medicion_idx ON permiso_trabajo_medicion(permiso_trabajo_id, medido_en);

-- Red de seguridad para la autorización (la API lo explica antes): trabajadores firmados, firmas del formato y atmósfera.
CREATE OR REPLACE FUNCTION sigi_permiso_trabajo_formato() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t record; f jsonb; ult record;
BEGIN
  IF NEW.estado = 'AUTORIZADO' AND OLD.estado <> 'AUTORIZADO' THEN
    SELECT * FROM tipo_permiso_trabajo WHERE id = NEW.tipo_id INTO t;
    IF EXISTS (SELECT 1 FROM permiso_trabajo_trabajador w WHERE w.permiso_trabajo_id = NEW.id AND w.firmado_en IS NULL) THEN
      RAISE EXCEPTION 'Faltan firmas de trabajadores que realizarán el trabajo' USING ERRCODE = '23514';
    END IF;
    FOR f IN SELECT * FROM jsonb_array_elements(t.firmas) LOOP
      IF NOT EXISTS (SELECT 1 FROM permiso_trabajo_firma x WHERE x.permiso_trabajo_id = NEW.id AND x.rol = f->>'rol' AND x.anulada_en IS NULL) THEN
        RAISE EXCEPTION 'Falta la firma: %', coalesce(f->>'etiqueta', f->>'rol') USING ERRCODE = '23514';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM permiso_trabajo_firma x WHERE x.permiso_trabajo_id = NEW.id AND x.anulada_en IS NULL AND x.usuario_id = NEW.autorizado_por) THEN
      RAISE EXCEPTION 'Quien firma otro rol del permiso no lo autoriza como prevención' USING ERRCODE = '23514';
    END IF;
    IF t.mediciones_atmosfera THEN
      SELECT * FROM permiso_trabajo_medicion m WHERE m.permiso_trabajo_id = NEW.id ORDER BY m.medido_en DESC, m.registrado_en DESC LIMIT 1 INTO ult;
      IF ult IS NULL OR NOT ult.dentro_limites THEN
        RAISE EXCEPTION 'La última medición de atmósfera no existe o está fuera de los límites' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_trabajo_formato BEFORE UPDATE ON permiso_trabajo FOR EACH ROW EXECUTE FUNCTION sigi_permiso_trabajo_formato();

-- ---------------------------------------------------------------------------------------------- Verificador LOTO
ALTER TABLE permiso_loto
  ADD COLUMN area_solicitante     text CHECK (area_solicitante IS NULL OR length(area_solicitante) <= 120),
  ADD COLUMN empresa              text CHECK (empresa IN ('PLANTA', 'EECC')),
  -- III. Metodología: [{"n": 1..6, "respuesta": "SI" | "NO" | "NA", "observacion": "..."}]
  ADD COLUMN metodologia          jsonb CHECK (metodologia IS NULL OR jsonb_typeof(metodologia) = 'array'),
  -- VI. Cierre: [{"n": 1..3, "respuesta": "SI" | "NO" | "NA", "informacion": "..."}]
  ADD COLUMN cierre_respuestas    jsonb CHECK (cierre_respuestas IS NULL OR jsonb_typeof(cierre_respuestas) = 'array'),
  ADD COLUMN cierre_por           uuid REFERENCES usuario(id) ON DELETE RESTRICT,
  ADD COLUMN cierre_en            timestamptz,
  ADD COLUMN cierre_metodo        text CHECK (cierre_metodo IN ('password', 'pin')),
  ADD COLUMN cierre_observaciones text CHECK (cierre_observaciones IS NULL OR length(cierre_observaciones) <= 2000),
  ADD CONSTRAINT permiso_loto_cierre_verificador_ck CHECK ((cierre_en IS NULL) = (cierre_por IS NULL) AND (cierre_en IS NULL OR (retiro_declarado_en IS NOT NULL AND cierre_respuestas IS NOT NULL)));

-- Desde esta versión no se declaran bloqueos terminados sin la metodología (los permisos anteriores quedan como están).
CREATE OR REPLACE FUNCTION sigi_loto_metodologia() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.terminado_en IS NOT NULL AND OLD.terminado_en IS NULL AND (NEW.metodologia IS NULL OR jsonb_array_length(NEW.metodologia) <> 6
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.metodologia) x WHERE x->>'respuesta' = 'NO' OR x->>'respuesta' IS NULL)) THEN
    RAISE EXCEPTION 'Complete la metodología de bloqueo (6 preguntas, ninguna en NO) antes de declarar los bloqueos terminados' USING ERRCODE = '23514';
  END IF;
  IF OLD.cierre_en IS NOT NULL AND (NEW.cierre_en IS DISTINCT FROM OLD.cierre_en OR NEW.cierre_respuestas IS DISTINCT FROM OLD.cierre_respuestas OR NEW.cierre_por IS DISTINCT FROM OLD.cierre_por) THEN
    RAISE EXCEPTION 'El cierre del verificador LOTO no se modifica' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER permiso_loto_metodologia BEFORE UPDATE ON permiso_loto FOR EACH ROW EXECUTE FUNCTION sigi_loto_metodologia();

CREATE TABLE loto_firma (
  permiso_loto_id uuid NOT NULL REFERENCES permiso_loto(id) ON DELETE RESTRICT,
  rol             text NOT NULL CHECK (rol IN ('SUPERVISOR_TRABAJO', 'SOLICITANTE_SERVICIO')),
  usuario_id      uuid NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
  firmado_en      timestamptz NOT NULL DEFAULT clock_timestamp(),
  metodo          text NOT NULL CHECK (metodo IN ('password', 'pin')),
  observaciones   text CHECK (observaciones IS NULL OR length(observaciones) <= 1000),
  PRIMARY KEY (permiso_loto_id, rol)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['permiso_trabajo_firma', 'permiso_trabajo_medicion', 'loto_firma'] LOOP
    EXECUTE format('CREATE TRIGGER %I_auditoria AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_auditar()', t, t);
    EXECUTE format('CREATE TRIGGER %I_sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sigi_prohibir_borrado()', t, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------- Formatos de prevención
-- Se actualizan solo los tipos que conservan los requisitos genéricos de la versión 0.5.3 (si prevención ya los editó, no se tocan).
UPDATE tipo_permiso_trabajo SET
  formato = 'Permiso de trabajo · Riesgo de caída de altura (V3)',
  nota = 'En condición de proximidad a tendido de media tensión revisar y aplicar lo indicado en el "Instructivo de seguridad eléctrica" (CHIMOMAEL001.I).',
  examen_trabajador = 'Examen altura física',
  firmas = '[{"rol": "SOLICITANTE", "etiqueta": "Supervisor solicitante"}]',
  requisitos = ARRAY[
    '¿Superficie de trabajo en altura está nivelada y es estable?',
    '¿Cuenta con elementos anti caídas de herramientas?',
    '¿Trabajador utiliza arnés de seguridad con 2 cabos de vida?',
    '¿El arnés y cabos se encuentran en óptimas condiciones de uso?',
    '¿Arnés cuenta con argolla metálica al pecho? (Uso de línea vertical)',
    '¿Cuenta con puntos de anclaje estructurales para enganchar su arnés?',
    '¿De ser necesario el uso de casco, éste cuenta con barbiquejo?',
    '¿La faena será realizada a lo menos por dos trabajadores?',
    '¿El área se encuentra segregada con cinta de peligro u otro dispositivo?',
    '¿Existe distancia de seguridad del tendido eléctrico?',
    '¿Cuenta con escalas para acceder de un nivel a otro?',
    '¿Para trabajo con llama viva, se usan estrobos acerados?',
    '¿Existe iluminación adecuada?',
    '¿Los factores externos permiten trabajo seguro (lluvia, viento, nocturno, etc.)?',
    '¿La escala de acceso a superficie en altura es exclusiva para este fin?',
    '¿Análisis de trabajo seguro disponible?',
    '¿Verificó todas las condiciones de los SPDC?']
WHERE codigo = 'ALTURA' AND requisitos = ARRAY['Arnés y línea de vida revisados', 'Punto de anclaje certificado', 'Andamio o plataforma inspeccionado', 'Área inferior delimitada'];

UPDATE tipo_permiso_trabajo SET
  formato = 'Permiso de trabajo · Espacios confinados (V3)',
  examen_trabajador = 'Examen espacio confinado',
  declaracion_trabajador = 'Declaro haber sido informado sobre los riesgos que entraña la faena (Art. 21 del DS 40).',
  mediciones_atmosfera = true,
  firmas = '[{"rol": "SUPERVISOR", "etiqueta": "Autorización supervisor Chimolsa SpA"}]',
  requisitos = ARRAY[
    '¿Se requiere medición de atmósfera?',
    '¿Se requiere ventilación forzada? Caso: llama viva, polución, calor.',
    '¿Se requiere vigilante afuera con cuerda para auxiliar?',
    '¿Se debe usar arnés de seguridad al interior?',
    '¿Requiere uso de equipo medidor de atmósferas permanente?',
    '¿Se bloquearon las energías asociadas al trabajo? (evidencia en el permiso LOTO)',
    '¿La faena será realizada a lo menos por dos trabajadores?',
    '¿El área se encuentra segregada con cinta de peligro u otro dispositivo?',
    '¿Es necesario el uso de escalas de acceso? ¿Están amarradas al nivel superior?',
    '¿Existe iluminación adecuada?',
    '¿Los factores externos permiten trabajo seguro (lluvia, viento, nocturno, etc.)?',
    '¿Análisis de trabajo seguro disponible?',
    '¿Es necesario dejar el equipo para monitoreo durante el trabajo?']
WHERE codigo = 'CONFINADO' AND requisitos = ARRAY['Medición de atmósfera (O2, gases inflamables y tóxicos) registrada', 'Ventilación disponible', 'Vigía permanente en el acceso', 'Plan de rescate y comunicación definidos'];

UPDATE tipo_permiso_trabajo SET
  nombre = 'Riesgo de incendio (trabajo en caliente)',
  formato = 'Permiso de trabajo · Riesgo de incendio (V4)',
  nota = 'El tiempo mínimo de vigilancia posterior al trabajo es de una hora. Durante la ejecución del trabajo con riesgo de incendio la vigilancia debe ser permanente, inclusive durante la colación. El vigilante tendrá solo esta función.',
  vigilancia_minutos = 60,
  firmas = '[{"rol": "SOLICITANTE", "etiqueta": "Solicitante del servicio"}]',
  cierre_preguntas = ARRAY['La faena finalizó sin incidentes', 'Se verificó el tiempo de vigilancia'],
  requisitos = ARRAY[
    'Quienes ejecutarán, ¿conocen los riesgos y medidas de control de la actividad?',
    '¿Red contra incendio operativa y disponible?',
    '¿El extintor portátil está operativo y disponible? (NO aplican los de planta)',
    '¿Las herramientas y equipos están en buenas condiciones para el uso?',
    'Cilindros de gas comprimido, ¿se encuentran en carro o sujeción antivuelco?',
    '¿Cuenta con mantas y/o biombos ignífugos en buenas condiciones?',
    '¿El lugar de trabajo se encuentra limpio y ordenado?',
    '¿Es necesario y posible humectar el área? (No hacerlo si hay fuente eléctrica)',
    '¿La faena será realizada a lo menos por dos trabajadores?',
    '¿Se retiraron productos inflamables del lugar? (bidones, residuos, guaipes, etc.)',
    '¿Áreas/equipos adyacentes se encuentran protegidos?',
    '¿El acceso al lugar de trabajo se encuentra restringido?',
    '¿Es necesario contar con un segundo vigilante? (otro recinto o nivel afecto)',
    'En recinto cerrado, ¿es necesario forzar ventilación?',
    '¿Se eliminó la presencia de posibles gases o residuos del interior de equipos?',
    'Quien ejecuta el trabajo, ¿cuenta con los EPP específicos y adecuados?',
    'Los ayudantes directos, ¿cuentan con los EPP específicos y adecuados?',
    '¿ATS disponible?']
WHERE codigo = 'CALIENTE' AND requisitos = ARRAY['Área libre de materiales combustibles en 10 m', 'Extintor disponible en el lugar', 'Vigía de fuego designado', 'Revisión del área 30 minutos después de terminar'];

UPDATE tipo_permiso_trabajo SET
  nombre = 'Demolición y excavación',
  formato = 'Verificador operacional · Trabajos de demolición y excavación (CMPC 2024)',
  firmas = '[{"rol": "SUPERVISOR", "etiqueta": "Supervisor CMPC"}]',
  requisitos = ARRAY[
    'Existen las desviaciones de tránsito peatonal y de equipos',
    'Se identificaron trayectorias eléctricas, de fluidos y drenajes',
    'Están los registros del último mantenimiento de los equipos de demolición/excavación',
    'El área está señalizada, acordada y restringida',
    'Se ha instruido al personal a realizar excavaciones con equipo pesado',
    'Se verificó que la excavación no socavará ninguna estructura',
    'Se identificó lugar para escombros y materiales de acopio',
    'Existen condiciones adecuadas para el montaje de los apuntalamientos',
    'Tablestacas y apuntalamientos metálicos en buen estado',
    'Se han asegurado los requerimientos mínimos de apuntalamiento de zanjas según NCh349',
    'Se verificaron los factores externos y meteorológicos (viento, lluvia)',
    'Previo a trabajos de demolición, se retiraron todos los elementos no estructurales',
    'En demolición de estructuras dañadas previamente, se aseguró y apuntaló evitando derrumbes',
    'Existe segregación del área por 5 metros o más; este cierre debe ser sólido',
    'En demolición, se aseguraron los aislamientos y voladizos para protección del personal',
    'El personal que opera los equipos cuenta con las competencias necesarias (licencia de conducir de la clase correspondiente, cursos)',
    'En el caso de una excavación que requiera acceso, este es adecuado y seguro',
    'Se puede garantizar que todas las fuentes de energía han sido bloqueadas con LOTO']
WHERE codigo = 'EXCAVACION' AND requisitos = ARRAY['Interferencias subterráneas verificadas', 'Taludes o entibación según profundidad', 'Accesos y salidas habilitados', 'Área delimitada'];

INSERT INTO tipo_permiso_trabajo (codigo, nombre, exige_loto, vigencia_horas, formato, examen_trabajador, firmas, cierre_preguntas, requisitos) VALUES
('BLOQUEO', 'Bloqueo de energías', true, 12, 'Permiso de trabajo · Bloqueo de energías (V3)', 'Calificado',
  '[{"rol": "SUPERVISOR", "etiqueta": "Supervisor Chimolsa"}]', ARRAY['La faena finalizó sin incidentes'], ARRAY[
  'Identifique las energías involucradas (eléctrica, térmica, hidráulica, neumática, potencial, otra) en el permiso LOTO',
  'La faena será realizada a lo menos por dos trabajadores',
  'Los elementos de protección personal están en buen estado',
  'Prepararse a apagar (tarjeta de bloqueo)',
  'Apagar la máquina y/o equipo',
  'Aislar y bloquear',
  'Eliminar energías almacenadas (residual) por parte del especialista',
  'Comprobar por parte del especialista (verificar el aislamiento)',
  'Análisis de trabajo seguro disponible']),
('IZAJE', 'Trabajos con izaje', false, 12, 'Verificador operacional · Trabajos con izaje (CMPC 2024)', NULL,
  '[{"rol": "SOLICITANTE", "etiqueta": "Supervisor solicitante"}]', ARRAY['La faena finalizó sin incidentes'], ARRAY[
  'Se verifica el buen estado de eslingas y accesorios (estrobos, vientos, etc.) antes de realizar izajes de carga',
  '¿El área está segregada con distancia de seguridad adecuada respecto al elemento a izar?',
  'Se identifica con tarjeta de área restringida para el día correspondiente',
  'Se protegen todos los posibles puntos de corte o cantos vivos en los elementos de amarre, previamente al izaje',
  'Se verifica el peso de la carga de acuerdo a la capacidad del tecle o puente grúa',
  'Se instalan delimitaciones y señales de advertencia en las áreas donde puedan caer herramientas o materiales',
  'El operador se encuentra autorizado y en óptimas condiciones físicas y psicológicas para la manipulación del puente grúa o tecle',
  'Se coordinaron todas las maniobras de acuerdo a los otros trabajos',
  'Se verifica el buen estado de luces, aparatos sonoros, ganchos y grilletes del puente grúa',
  'Están disponibles los check list correspondientes a los elementos de izaje y tecles',
  'Las eslingas están en buen estado (sin desgastes, quemaduras, cortes, manchas, cocas, etc.)']),
('ANDAMIO', 'Montaje y desmontaje de andamios', false, 12, 'Verificador operacional · Montaje y desmontaje de andamios (CMPC)', NULL,
  '[{"rol": "SOLICITANTE", "etiqueta": "Supervisor solicitante"}]', ARRAY['La faena finalizó sin incidentes'], ARRAY[
  '¿Se realizó verificador operacional para trabajos en altura?',
  '¿Se identificaron las condiciones del terreno? (terreno irregular, limpio, etc.)',
  '¿Se demarcó y segregó mediante señaléticas el área de montaje verificando el entorno?',
  '¿El personal cuenta con la capacitación para armado de andamios?',
  '¿Se observan seguros y/o uñetas en buen estado?',
  '¿Se observan los materiales en buen estado?',
  '¿El asentamiento y nivelación del andamio fueron chequeados?',
  '¿Se observan elementos verticales alineados?',
  '¿Se observan elementos horizontales alineados?',
  '¿Se observa la correcta instalación de diagonales?',
  'Los elementos de anclaje (grapas y tubulares) están instalados y en buen estado',
  '¿Se encuentra visible la tarjeta de verificación de andamios?',
  '¿Los rodapiés están correctamente instalados?',
  '¿Cuenta con barandas en dos niveles?',
  '¿Los accesos están en condiciones correctas?']),
('SUSPEL', 'Manejo de sustancias peligrosas', false, 12, 'Permiso de trabajo · Manejo de sustancias peligrosas', NULL,
  '[{"rol": "SOLICITANTE", "etiqueta": "Solicitante del servicio"}, {"rol": "ENCARGADO_AREA", "etiqueta": "Toma conocimiento: encargado del área"}]',
  ARRAY['La faena finalizó sin incidentes', 'El área de trabajo se encuentra libre de residuos o elementos que pudieran haber sido generados por la faena'], ARRAY[
  'Los trabajadores cuentan con capacitación sobre el manejo de sustancias peligrosas',
  'Las hojas de datos de seguridad (HDS) se encuentran disponibles y actualizadas en el área de trabajo',
  'Los elementos de protección personal están en buen estado',
  'El área de trabajo se encuentra limpia y ordenada',
  'Las sustancias peligrosas se encuentran debidamente rotuladas o etiquetadas',
  'Recipientes/equipos en buenas condiciones',
  'Kit de derrames se encuentra disponible',
  'Ducha y lavaojos de emergencia se encuentran en buen estado',
  'La faena será realizada a lo menos por dos trabajadores',
  'Se encuentra realizado el bloqueo de válvulas de dosificación',
  'Análisis de trabajo seguro disponible'])
ON CONFLICT (codigo) DO NOTHING;

-- Luis Sibada (2026-12-19): prevención usa las dos versiones, "cada uno dependiendo el trabajo". Los verificadores operacionales
-- CMPC 2024 de altura, espacio confinado, incendio y sustancias peligrosas quedan como tipos propios; prevención elige cuál
-- pide cada tarea tipo (o el solicitante, si la tarea no está cargada).
INSERT INTO tipo_permiso_trabajo (codigo, nombre, exige_loto, vigencia_horas, formato, nota, examen_trabajador, declaracion_trabajador, mediciones_atmosfera,
  vigilancia_minutos, firmas, cierre_preguntas, requisitos) VALUES
('ALTURA_VO', 'Trabajos en altura (verificador CMPC)', false, 8, 'Verificador operacional · Trabajos en altura (CMPC 2024)',
  'No se debe dar autorización si no están tomadas todas las medidas de seguridad.', NULL, NULL, false, NULL,
  '[{"rol": "SUPERVISOR", "etiqueta": "Supervisor CMPC"}]', ARRAY['La faena finalizó sin incidentes'], ARRAY[
  '¿El andamio cuenta con su tarjeta verde de verificación instalada y visible?',
  'La faena, ¿es realizada por 2 o más trabajadores?',
  'Se utilizan los elementos de protección personal específicos para la actividad',
  '¿Se identifican los puntos de anclaje en APTS?',
  'En trabajos con riesgo de incendio, ¿se cuenta con estrobos acerados?',
  'Las escalas están inspeccionadas y no presentan daños',
  '¿Las escalas están afianzadas a la estructura?',
  '¿La superficie de trabajo está nivelada y estable?',
  '¿El alza hombre articulado o tijera está operativo para el uso?',
  '¿El operador de alza hombre está capacitado y autorizado?',
  'El área está delimitada y señalizada',
  '¿Se cuenta con elementos anti caídas de herramientas?',
  '¿Se cuenta con iluminación adecuada?',
  'Para trabajos con riesgos eléctricos, ¿se cuenta con escalera dieléctrica?',
  '¿Se verifica el estado del arnés de seguridad a través de un check list?',
  'Las condiciones climáticas permiten un trabajo seguro']),
('CONFINADO_VO', 'Trabajos en espacio confinado (verificador CMPC)', false, 8, 'Verificador operacional · Trabajos en espacio confinado (CMPC 2024)',
  'Como supervisor directo de los trabajadores, acepto las obligaciones y condiciones establecidas en este permiso de ingreso a espacios confinados y asumo la responsabilidad como persona directa a cargo del trabajo. Límites recomendados: O2 20,8 %; 0 % LIE; CO 0 ppm; H2S 0 ppm.',
  NULL, NULL, true, NULL,
  '[{"rol": "SUPERVISOR", "etiqueta": "Supervisor CMPC"}]', ARRAY['La faena finalizó sin incidentes'], ARRAY[
  '¿Se requiere medición atmosférica constante?',
  '¿Se requiere ventilación forzada?',
  '¿Se requiere vigilante afuera con cuerda para auxiliar?',
  '¿Se requiere uso de arnés de seguridad?',
  '¿Se realizaron bloqueos de energías peligrosas? (eléctrica, térmica, hidráulica, gas, neumática, vapor, residual: ver permiso LOTO)',
  '¿El área se encuentra delimitada y con su tarjeta de restringido?',
  '¿Existe iluminación adecuada?',
  '¿Se cuenta con todos los elementos de protección personal requeridos?',
  'En caso de usar escalas, ¿están afianzadas a la estructura?']),
('INCENDIO_VO', 'Trabajos con riesgo de incendio (verificador CMPC)', false, 8, 'Verificador operacional · Trabajos con riesgo de incendios (CMPC 2024)',
  'El tiempo mínimo de vigilancia posterior al trabajo es de 30 a 60 minutos. Durante la ejecución de los trabajos la vigilancia debe ser permanente. No se debe dar autorización si no están tomadas todas las medidas de seguridad.',
  NULL, NULL, false, 30,
  '[{"rol": "SUPERVISOR", "etiqueta": "Supervisor CMPC"}]', ARRAY['La faena finalizó sin incidentes', 'Se verificó el tiempo de vigilancia'], ARRAY[
  'La red contra incendio se encuentra operativa',
  'Las herramientas para el trabajo están en óptimas condiciones para el uso',
  'Los extintores están disponibles y operativos',
  'Se realiza limpieza en el lugar de trabajo retirando material combustible',
  '¿Se realiza humectación del área?',
  'Se hace recubrimiento con mantas ignífugas y/o biombos',
  'Se encuentra la tarjeta de restringido y segregación del área',
  'Se retiran líquidos, polvo, pelusas y residuos combustibles',
  'Se evalúa la asignación de una segunda persona para vigía contra incendios en lados opuestos del piso, pared o techo cuando tengan aberturas o los atraviesen materiales térmicos conductivos',
  'Trabajos en caliente en tuberías, conductos o equipos cerrados: se realiza bloqueo de energía a los equipos a intervenir',
  'Trabajos en caliente en tuberías, conductos o equipos cerrados: es necesaria la verificación de %LIE de gases o vapores inflamables',
  'Trabajos en caliente en tuberías, conductos o equipos cerrados: se apagan los sistemas de ventilación y transporte que puedan propagar un incendio',
  'Los cilindros de gas comprimido, ¿se encuentran en su carro o sujeción antivuelco?',
  'El ejecutante del trabajo, ¿cuenta con los elementos de protección personal requeridos?',
  'Los ayudantes del trabajo, ¿cuentan con los elementos de protección personal requeridos?']),
('SUSPEL_VO', 'Trabajos con sustancias peligrosas (verificador CMPC)', false, 12, 'Verificador operacional · Trabajos con sustancias peligrosas (CMPC 2024)',
  NULL, NULL, NULL, false, NULL,
  '[{"rol": "SOLICITANTE", "etiqueta": "Supervisor solicitante"}]', ARRAY['La faena finalizó sin incidentes'], ARRAY[
  '¿Los productos o sustancias están claramente rotulados o etiquetados?',
  '¿Los contenedores o recipientes están libres de fugas o derrames?',
  '¿Los contenedores o recipientes cuentan con rombo de seguridad?',
  '¿Las HDS se encuentran disponibles y actualizadas?',
  '¿Las HDS fueron difundidas a los trabajadores involucrados en la actividad?',
  '¿Está disponible el kit antiderrame y su contenedor?',
  '¿Existe un medio seguro de trasvasije de residuos peligrosos?',
  '¿En el lugar se encuentra el lavaojos o duchas de emergencia?',
  '¿Se realizó la prueba de funcionamiento de lavaojos y/o duchas de emergencia?',
  '¿El área, vías de tránsito y zonas de evacuación se encuentran despejadas?',
  '¿Se identificaron los pulsadores de emergencia?',
  '¿Se encuentra el lugar segregado y delimitado?',
  '¿Las líneas de SUSPEL se encuentran despresurizadas y despichadas?',
  '¿Se cuenta con todos los EPP necesarios para la actividad?',
  '¿Todos los EPP se encuentran en óptimas condiciones?',
  '¿Los trabajadores cuentan con capacitación sobre manejo y disposición de las sustancias y residuos peligrosos?'])
ON CONFLICT (codigo) DO NOTHING;
