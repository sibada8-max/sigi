# Registro de cambios

Formato: una entrada por entrega, la más reciente arriba. Cada etapa tiene además su informe en `docs/etapas/`.

## [0.17.4] Verificador LOTO llenado como en terreno y firma sin candado personal · 2026-12-20

Luis Sibada corrigió el verificador operacional LOTO (que SIGI llena solo):
- **II. Ejecutantes de los bloqueos de energías**: van los técnicos de turno que ejecutaron el bloqueo, cada uno con sus equipos y candados (puntos de la ficha, equipos indicados por especialidad o quien declaró los bloqueos terminados). Ya no aparece el supervisor que pidió el bloqueo.
- **IV. Registro de trabajadores ejecutantes de la intervención**: aparecen los trabajadores que realizarán la tarea (responsable y ejecutores de la orden, y el personal contratista), con su candado personal cuando lo ponen; si aún no, "Aún sin candado".
- **V. Autorización del trabajo**: el supervisor en su renglón (el de su candado o firma o, si no, quien pidió el bloqueo del trabajo), el solicitante del servicio y el supervisor SST (prevención), con "(en camino)" mientras viene.
- **Firma de prevención**: para ejecutar el trabajo basta el bloqueo del técnico de turno, cuyas llaves van dentro de la caja departamental. Los candados de quienes ejecutan van en las argollas de afuera y ya no son requisito para firmar: desaparece "El permiso no se firma sin al menos un candado personal registrado" (migración 031). Se mantienen el candado del supervisor en las órdenes que lo exigen, el de cada persona contratista y que no se retire el bloqueo con candados puestos.
- Corrección: el registro del evento ya no escribe "caja de bloqueo departamental null".
## [0.17.3] Notificaciones estilo WhatsApp · 2026-12-20

Luis Sibada: en Notificaciones las reconocidas deben quedar al final, con un visto al lado y doble visto cuando estén listas, para no equivocarse.
- Orden: arriba lo que falta reconocer (y toda alerta activa); luego lo reconocido cuyo trabajo sigue en curso; al final lo que ya está listo. Dentro de cada grupo, la más nueva primero. El orden lo da el servidor, así lo pendiente nunca queda fuera de las 100 que se muestran.
- ✓ gris junto a la fecha: reconocida (o vista, si es informativa), el trabajo sigue en curso. ✓✓ azul: lista, ya no queda nada por hacer.
- "Lista" (`LISTA` en `notificaciones/servicio.ts`): pedido de bloqueo, cuando los bloqueos se terminaron, se firmaron o se retiraron (o su orden/solicitud cerró); falla o solicitud, cuando la solicitud se cerró; orden, cuando quedó ejecutada, incumplida o anulada; permiso de trabajo, al cerrarse, anularse o rechazarse; sin trabajo asociado, al reconocerla.
- Las filas atendidas se ven más tenues y sin botón "Atender". Sin migraciones.

## [0.17.2] La caja departamental ya no se pide · 2026-12-19

Luis Sibada: el técnico que bloquea no conoce un número de caja y las cajas departamentales no tienen número. Se quita el campo obligatorio "Caja departamental de este trabajo" y su alerta de los diálogos "Registrar mis candados" y "Declarar bloqueos" de la orden, y la línea "caja departamental: sin indicar aún" de la carta Gantt. La columna `permiso_loto.caja_departamental` queda (sin migración): si un permiso antiguo la tiene, se sigue mostrando. Cada trabajo sigue con su propio bloqueo.

## [0.17.1] Partes de la Nave 1 y de preparación de pasta · 2026-12-19

Luis Sibada envió el flow-sheet de la Nave 1 (líneas Keyes y Hartmann, planta pulpa). SIGI reconoce sus equipos al decidir qué parte de la máquina interviene un trabajo sin procedimiento:
- Preparación de pasta: pulper, pera de vaciado, cajas de nivel y de mezcla, turbo refinador, turbo separador.
- Vacío y agua: separador de agua de la bomba de vacío, agua blanca, agua clarificada, clarificador.
- Numeración de Hartmann 2 y Hartmann 3 (indicada por Luis): un motor, bomba o válvula de 4 cifras que empieza en 1 es de H2 y en 2 es de H3 (motor 1204 → Hartmann 2, 2204 → Hartmann 3). El importador de la carta Gantt usa ese número para asignar la máquina cuando la tarea no dice H2 ni H3 ("el número del motor lo dice"), solo si la carta es de esas máquinas. En la ficha de seguridad, SIGI avisa si un punto de Hartmann 2 nombra un equipo 2xxx o uno de Hartmann 3 nombra un 1xxx.
- Según la presentación de preparación de pasta (Keyes I, Hartmann, Keyes II), prevención puede dividir la pasta en dos partes: **Disgregación** (pulper, pera de vaciado, bombas P-01 y B-01) y **Depuración** (HDC, Belcor, zaranda, despastillador, turbo separador, clasificador horizontal CH3, diábolo finer, cubas, agitadores y el fibersorter de Hartmann 1 con sus junk traps). Se agregan a las partes sugeridas.

## [0.17.0] Un bloqueo LOTO y una caja departamental por cada trabajo de la carta Gantt · 2026-12-19

Pedido de Luis Sibada (2026-12-19): cada trabajo de la carta Gantt debe llevar su bloqueo según su procedimiento o, si no hay procedimiento, lo que decida el técnico. Los trabajos de una detención no siempre son en la misma zona de la máquina, así que se necesitan varias cajas departamentales.

### Cambiado
- Programa de mantención: el botón "Bloqueo grupal LOTO" se reemplaza por "Pedir bloqueos por trabajo". Crea un permiso LOTO por cada trabajo elegido (de cualquier máquina del programa), cada uno con su propia caja. Si uno de los trabajos no puede pedir bloqueo, no se crea ninguno.
- Los técnicos de turno reciben un aviso por trabajo con lo que hay que bloquear en ese trabajo: los equipos del procedimiento de prevención o, sin procedimiento con equipos, ellos deciden qué bloquear (un candado por equipo). Prevención recibe un solo aviso con la lista de permisos.
- Quien pide los bloqueos desde la carta Gantt (por ejemplo, el supervisor) no queda como trabajador del permiso: puede poner su candado de supervisor en cada caja.
- La firma de prevención de un trabajo inicia solo ese trabajo. Los candados de una caja no se mezclan con los de otra.
- Se bloquea solo el entorno del trabajo, no la máquina entera (Luis Sibada: "si voy a trabajar en el stacker no es necesario bloquear la moldeadora"). Con procedimiento, sus equipos. Sin procedimiento, los puntos de la parte de la máquina que se interviene, reconocida por el equipo de la carta Gantt o el nombre del trabajo, más lo que decida el técnico de turno. Con ficha obligatoria, los puntos de esa parte son obligatorios; las demás partes no.
- En fallas y en bloqueos grupales antiguos la ficha obligatoria sigue exigiendo todos los puntos de la máquina.
- Los bloqueos grupales que ya existan siguen funcionando hasta cerrarse; no se crean nuevos.

### Agregado
- Caja departamental de cada trabajo (número o ubicación), obligatoria en órdenes al declarar los bloqueos ("Terminé los bloqueos" o "Registrar mis candados"). Se muestra en la orden, en el aviso a prevención y a los ejecutores, en "Permisos LOTO" y en el programa.
- Parte de la máquina en cada punto de aislamiento (Moldeadora, Secador, Stacker...), editable por prevención en la ficha de la máquina.
- Partes sugeridas según los planos eléctricos: líneas Hartmann (preparación de pasta, vacío y agua, moldeadora, secador, stacker, calentador de aire) y termoformadora TPM de 3 estaciones (formación U1/D1, pre-secado U2/D2, secado U3/D3, regadera, hidráulica, stacker, pasta y circulación). Se reconocen nombres alternativos de la carta Gantt ("P.Pasta", "moldeador", "formación", "secado", "apilador", "regaderas") y "pre-secado" no cuenta como "secado".
- Migración 030 (`permiso_loto.caja_departamental`, `punto_aislamiento.parte`, regla de ficha obligatoria por trabajo).

## [0.16.2] La carta Gantt "PLANIFICACIÓN DETENCIÓN TPM 2" se lee completa · 2026-12-19

Pedido de Luis Sibada (2026-12-19): la carta Gantt de TPM 2 (17-11-2026, formato de Danilo Fernández) no se podía usar.

### Corregido
- En Windows (PC de la planta) todo PDF daba "No se pudo leer el PDF": la ruta de las fuentes de pdf.js terminaba en "\" y pdf.js exige "/". Ahora se usa "/" en todos los sistemas y el motivo queda en el registro del servidor.
- Fecha con el mes en palabras ("17 NOVIEMBRE 2026", "3 de septiembre de 2026"): antes quedaba vacía y el botón de confirmar no se habilitaba hasta escribirla a mano.
- "SOLICITUD A PRODUCCIÓN" se reconoce igual que "SOLICITAR A PRODUCCION": sus filas pasan a requisitos para producción.
- Ejecutores escritos con nombre y apellido ("BERNARDO RIQUELME", tolera una letra distinta en el nombre), nombre e inicial del apellido ("LUIS R. - ABEL V. FREDDY Q") y "LUIS R. - ELECTRICO TURNO" (antes se perdía Luis R. por decir "turno").
## [0.16.1] Un candado por equipo según el procedimiento de prevención · 2026-12-19

Pedido de Luis Sibada (2026-12-19), tras probar 0.16.0: la cantidad de candados la define el procedimiento del prevencionista, que indica qué bombas y válvulas bloquear, con un candado por cada una. Si aún no hay procedimiento cargado, el técnico indica qué bloquea y prevención autoriza el inicio.

### Cambiado
- Con procedimiento (tarea tipo) con equipos: cada técnico de turno anota un número de candado por cada equipo de su especialidad que indica prevención; todos son obligatorios y no se repite un candado.
- Sin procedimiento con equipos: el técnico de turno indica cada equipo que bloqueó y su candado (puede marcar los de la ficha de la máquina o escribir otros) y, si hace falta, marca "También debe bloquear el técnico mecánico/eléctrico de turno". Prevención recibe un aviso para revisarlo en terreno al autorizar y para cargar los equipos en el procedimiento. Se quitó el campo libre "Números de candados" sin equipo (migración 029: `equipos` y `pide_otra` en `loto_bloqueo_especialidad`).
- La ficha de la máquina ya no se toma como obligatoria por sí sola en el bloqueo pedido: manda el procedimiento.

### Agregado
- En el procedimiento, "Agregar equipo a bloquear" por máquina (TAG, equipo, energía, ubicación, dispositivo, cómo aislar y cómo verificar energía cero): queda en la ficha de la máquina y marcado en la tarea.
- Aviso "Todo listo para firmar" a prevención (pedido de Luis Sibada, 2026-12-19: "el supervisor colocó el candado pero no hay botón para informar"). En órdenes y trabajos de contratista, cuando la caja queda completa (bloqueos terminados con llaves en la caja, al menos un candado personal, el del supervisor y el de cada persona contratista), SIGI avisa solo a prevención una vez, con la lista de candados, para que revise en terreno, autorice el permiso de trabajo y firme el LOTO. En el panel de candados se ve "Todo listo para la firma de prevención" con la hora del aviso y el botón "Avisar a prevención: todo listo" / "Volver a avisar a prevención"; si falta algo, dice qué candado falta. Ruta `POST /loto/:id/avisar-prevencion`; `GET /loto/:id/candados` devuelve `caja`. En fallas no se agrega aviso: ya se avisa al terminar los bloqueos.

### Corregido
- Editar un procedimiento ya no pierde lo no guardado cuando SIGI se actualiza en segundo plano.

## [0.16.0] Bloqueo pedido al técnico de turno y orden de pasos del portal · 2026-12-19

Pedido de Luis Sibada (2026-12-19): cuando la contratista pide el bloqueo, al técnico eléctrico o mecánico de turno le llega quién lo pide, para qué trabajo y qué equipos bloquear; él solo anota los números de candado. Si el técnico de turno además hace el trabajo, llena el permiso y el formulario completo. En el portal, primero el bloqueo LOTO y los candados (paso 4) y después la autorización de prevención (paso 5).

### Agregado
- Aviso por especialidad al pedir el bloqueo (portal o ejecutor de día): "Bloqueo pedido por <responsable> (<empresa>)", el trabajo, la orden, el lugar y los puntos de aislamiento de SU especialidad (los del procedimiento de prevención; si no tiene, los de la ficha de la máquina; sin ficha, las energías de su especialidad). Solo se avisa a la especialidad que tiene algo que bloquear.
- En la orden, tarjeta "Bloqueo pedido" con quién pide, el trabajo, los equipos por especialidad y lo ya registrado.
- Botones para el técnico de turno que solo bloquea: "Comenzar bloqueos" (un toque, avisa a prevención para que vaya en camino) y "Registrar mis candados" (un campo de candado por punto y una casilla: energía cero verificada y llaves en la caja). Ruta `POST /ordenes/:id/loto/candados-bloqueo`; tabla `loto_bloqueo_especialidad` (migración 028).
- Cuando todas las especialidades que deben bloquear registraron sus candados, SIGI declara los bloqueos terminados (verificador LOTO con la metodología confirmada por el técnico) y avisa a prevención: "Bloqueos instalados · revise en terreno, autorice el permiso y firme el LOTO". Si falta una especialidad, se avisa al otro técnico de turno.

### Cambiado
- Portal de contratistas: paso 4 "Bloqueo LOTO y candados" (listo con los bloqueos terminados y el candado de todo el personal) y paso 5 "Autorización de prevención". Mientras no hay bloqueos se muestra "Siguiente paso: bloqueo LOTO" en vez de "En revisión de prevención".
- Trabajo de contratista con LOTO: prevención no puede autorizar el permiso de trabajo hasta que los bloqueos estén instalados (`BLOQUEOS_PENDIENTES`). Al enviar la solicitud, prevención recibe un aviso informativo; el aviso para autorizar llega con los bloqueos instalados.
- El técnico de turno que solo bloquea ya no ve "Solicitar permiso de trabajo" ni el formulario completo; en trabajos de contratista ese botón no aparece (la empresa llena su permiso en el portal).
- Sin cambios: el técnico de turno que es responsable o ejecutor de la orden, las fallas y el bloqueo grupal de la carta Gantt siguen con el formulario completo; prevención sigue revisando en terreno y firmando el LOTO.

## [0.15.0] Los supervisores activan al personal contratista · 2026-12-19

Pedido de Luis Sibada (2026-12-19): al personal contratista lo activan los supervisores eléctrico, mecánico y de matricería, no el prevencionista. Prevención da el permiso para iniciar el trabajo después de verificar los bloqueos.

### Cambiado
- Permiso nuevo `contratistas.personal.habilitar` (supervisores de electrocontrol, mecánico y de matricería; el administrador como respaldo; migración 027): registrar, editar y activar al personal de una empresa, con la fecha de su inducción.
- Prevención sigue gestionando empresas y documentos, y puede registrar, corregir o desactivar personal, pero no activarlo: lo que registra queda inactivo hasta que un supervisor lo active.
- Sin cambios en el inicio del trabajo: con LOTO comienza solo cuando prevención firma el bloqueo, con los bloqueos terminados y los candados de todo el personal.

### Agregado
- Al programar un trabajo, si la empresa no tiene personal activo, el formulario explica el motivo y enlaza a la ficha de la empresa.

## [Sin versión] Historial del supervisor: trabajos a su cargo y técnicos de turno · 2026-12-19

Pedido de Luis Sibada (2026-12-19): al supervisor le deben aparecer todos los trabajos de los que es responsable, hechos por contratistas o por personal de planta de su especialidad (eléctrica o mecánica), y un apartado con los trabajos de los técnicos de turno.

### Agregado
- **Mantenimiento → "Trabajos a mi cargo"** (perfiles con panel de supervisión): órdenes preventivas, programadas y de contratistas de la especialidad del supervisor, más las que él creó, programó o tiene como responsable. Muestra quién lo hizo (empresa y responsable de la contratista, o el técnico de planta), estado, hora de término y trabajo realizado. Filtros: rango de fechas, quién lo hizo (planta / contratistas) y estado (terminados / pendientes). Sin especialidad (matricería, jefaturas): solo las órdenes a su nombre.
- **Mantenimiento → "Técnicos de turno"**: fallas cerradas por los técnicos de turno de su especialidad, con resumen por técnico (intervenciones, como responsable, provisorias, tiempo en máquina) y detalle (solicitud, turno, máquina, falla, causa, trabajo realizado, estado final). Filtro por fechas y técnico.
- API: `GET /api/mantenimiento/supervisor/trabajos` y `GET /api/mantenimiento/supervisor/tecnicos-turno` (permiso `supervision.panel`). Sin migraciones.

## [0.13.1] Ciclos por minuto en las TPM, panel por naves y formatos para supervisores · 2026-12-19

### Agregado
- **Ciclos por minuto (CPM)**: cada máquina indica si su velocidad se mide en golpes (GPM) o ciclos por minuto (Administración → Máquinas). Las TPM 1 y 2 quedan en ciclos (Luis: en las TPM la producción se mide por ciclos por minuto). El cálculo de producción bruta y del OEE es el mismo; cambian los textos (CPM, ciclos, bandejas por ciclo).
- **Panel de producción agrupado por nave** (Nave 1, Nave 2, Módulo de conversión). Nueva columna `nave.orden` (migración 026), editable en Administración → Plantas, naves y áreas ("Orden en pantalla"); la migración deja Nave 1 = 10, Nave 2 = 20 y el resto = 100.

### Corregido
- Migración 026: los supervisores de electrocontrol y mecánico reciben "Crear formatos de fabricación y asignarlos a las máquinas", que su perfil ya definía pero la migración 016 (v0.7.0) no les dio en bases existentes. Quedan iguales al supervisor de matricería (pedido de Luis).

## [0.13.0] OEE e indicadores de mantenimiento (sistema BEST / Plan K2) · 2026-12-19

Pedido de Luis Sibada (2026-12-19): CHIMOLSA (Biopackaging CMPC) gestiona con el sistema BEST / Plan K2, que usa el OEE e indicadores de mantenimiento. SIGI los calcula con lo que ya registra. Luis entregará la velocidad nominal de cada máquina y qué detenciones son planificadas; mientras tanto, los campos quedan vacíos y el OEE avisa qué falta.

### Agregado
- **Supervisión → Indicadores → "OEE, MTBF y MTTR (BEST)"**: OEE, disponibilidad, rendimiento, calidad, MTBF y MTTR del día y del mes; OEE y disponibilidad por día del mes; tablas por máquina y por turno (A, B, C, D según el calendario rotativo), del día o del mes; filtros por nave y máquina.
  - Disponibilidad = tiempo operativo / tiempo planificado (detenciones registradas; las planificadas salen del tiempo planificado).
  - Rendimiento = golpes reales (GPM informado × marcha) / golpes a velocidad nominal.
  - Calidad = (bandejas brutas − rechazo registrado por control de calidad) / bandejas brutas.
  - OEE = disponibilidad × rendimiento × calidad. MTBF = tiempo operativo / fallas técnicas; MTTR = tiempo detenido por fallas técnicas / fallas técnicas.
  - Los totales suman tiempos y golpes de las máquinas (no promedian porcentajes).
- **Perfiles de los cargos del organigrama** (Luis, 2026-12-19): Subgerente de planta, Jefe de mantenimiento y servicios industriales, Jefe de producción, Jefe de línea, Jefe de procesos, Supervisor de matricería, Planificador programador de mantenimiento y Preparador de pasta (depende del jefe de turno; mismas funciones que el operador). El jefe de turno sigue usando "Supervisor de turno" y el ingeniero de prevención, "Prevencionista de riesgos". Se crean también en una base existente (migración 024) y son editables.
- **GPM nominal** por máquina (Administración → Máquinas) y, opcional, por formato (Producción → Formatos).
- **Detención planificada** por tipo de detención (solo operacionales).
- **Control de calidad** (decisión de Luis: solo calidad registra el rechazo, no el operador): perfil "Control de calidad", departamento "Control de calidad" y menú **Control de calidad**, donde se registra o corrige el rechazo y su causa por máquina y turno, con el registro de producción ya cerrado (no puede superar lo producido; cada corrección guarda el valor anterior). El administrador no registra rechazo.
- **Tiempo planificado del OEE** por planta: 24 h menos detenciones planificadas (por defecto) o solo con registro de producción abierto.
- Migración 024 (`sigi_oee_componentes`, perfil y permiso `calidad.rechazo.registrar`), endpoints `GET /api/supervision/indicadores/oee`, `GET /api/calidad/registros` y `POST /api/calidad/registros/:id/rechazo`; 3 pruebas nuevas (133 en total).

## [0.11.0] Permisos de trabajo y verificador LOTO según los formatos de prevención · 2026-12-19

Pedido de Luis Sibada (2026-12-19): que los permisos de SIGI sigan los formatos en papel que usa prevención de riesgos de CHIMOLSA ("Permisos y verificadores 3.xlsx" y "Verificador Operacional - LOTO.pdf", V 0.2). Luis eligió "Sí, todo como en el papel"; prevención sigue firmando siempre y ningún control anterior se quita. Prevención usa las dos versiones (permiso de trabajo CHIMOLSA y verificador operacional CMPC 2024) "cada uno dependiendo el trabajo": quedan como tipos separados.

### Agregado
- **Tipos con las preguntas reales del papel** (migración 022): Trabajo en altura (PT V3, 17), Espacio confinado (PT V3, 13, con mediciones y declaración DS 40), Riesgo de incendio (PT V4, 18, vigilancia 60 min), Demolición y excavación (VO, 18), y nuevos: Bloqueo de energías (PT V3, exige LOTO), Izaje (VO), Andamios (VO), Sustancias peligrosas (PT, firma del solicitante y toma de conocimiento del encargado del área), y los verificadores CMPC de altura, espacio confinado, incendio (vigilancia 30 min) y sustancias peligrosas. Solo se reemplazaron los requisitos genéricos de 0.5.3; un tipo que prevención ya editó no se tocó. Eléctrico, Mecánico y Otros siguen disponibles.
- **Medidas de control SÍ / N/A** (antes solo "cumple"), "Otra (especificar)", N° APTS/ATS, departamento solicitante y personal propio o contratista. El portal de contratistas también responde SÍ o N/A.
- **Firma de cada trabajador** ("Personas que realizarán el trabajo, nombre y firma") desde su usuario, con su examen (altura física, espacio confinado, calificado) y la declaración del tipo. Sin todas las firmas no se autoriza.
- **Firmas de autorización del formato** además de prevención: solicitante del servicio (quien pidió el permiso), supervisor CHIMOLSA a cargo (permiso nuevo `permiso_trabajo.firmar_supervisor`, supervisores eléctrico y mecánico) y encargado del área (toma conocimiento). Una corrección anula las firmas anteriores. Quien firmó otro rol no autoriza como prevención.
- **Mediciones de atmósfera** (O2, %LIE, CO, H2S, otros) con los límites del formato; sin una última medición dentro de límites no se autoriza; una medición fuera de límites avisa con prioridad crítica al equipo y a prevención.
- **Verificación final** con las preguntas del tipo (sin incidentes, área libre de residuos, vigilancia verificada); un NO exige informar lo ocurrido y avisa con prioridad alta. En riesgo de incendio el cierre exige la vigilancia mínima posterior al término de la faena.
- **Verificador LOTO** (formato V 0.2) en `/app/loto/:id/verificador`: encabezado (área solicitante, empresa planta o EE.CC.), I. energías con TAG, II. ejecutantes con cargo y candados, III. metodología (6 preguntas Sí/No/N/A, obligatoria al declarar los bloqueos: ninguna en NO, la 4 y la 6 en Sí, un N/A se explica; también en la base de datos), IV. trabajadores con su candado y horas, V. firmas del supervisor de trabajo, del solicitante del servicio y de prevención, VI. cierre con responsable, fecha, hora y firma después del retiro de todos los candados. Bandeja "Verificadores LOTO por cerrar".
- Energías gas y vapor; "almacenada" se muestra como residual.
- **Vistas para imprimir** del permiso de trabajo y del verificador LOTO con el orden del papel (o guardar en PDF desde el navegador).
- API: `POST /permisos-trabajo/:id/firmar`, `/firma-trabajador`, `/mediciones`; `GET /loto/:id/verificador`, `GET /loto/verificadores/por-cerrar`, `PUT /loto/:id/encabezado`, `POST /loto/:id/firmas`, `POST /loto/:id/cierre`.

### Cambiado
- Declarar bloqueos terminados (fallas y órdenes) pide la metodología del verificador.
- Cerrar un permiso de trabajo pide la verificación final del tipo.

## [0.10.1] Puesta en marcha desde Inicio y equipos bloqueados · 2026-12-19

Pedido de Luis Sibada (2026-12-18): que el supervisor de turno confirme la puesta en marcha desde Inicio apenas el técnico entrega, y que los técnicos eléctricos y mecánicos (de turno y de horario administrativo) vean qué equipos siguen bloqueados y quién responde por cada bloqueo, porque a veces alguien se lleva la llave y no se sabe de quién es el candado.

### Agregado
- **Inicio · "Máquinas entregadas por mantenimiento"**: para quien tiene `puesta_marcha.confirmar` (supervisor de turno y operadores con ese permiso), una tarjeta con cada máquina que mantenimiento entregó, el tiempo detenida y el botón "Confirmar puesta en marcha" (mismo diálogo y regla que el panel de producción). Se actualiza cada 15 s.
- **Permisos LOTO · "Equipos que siguen bloqueados"**: por máquina, cada permiso LOTO sin retiro declarado con su estado (bloqueos en curso, esperando firma, trabajo autorizado), el **responsable del bloqueo** (técnico que lo inició, con teléfono), los puntos de aislamiento con su candado y quién lo puso, y los **candados que siguen puestos en la caja** (personal, supervisor o contratista con su empresa) con dueño, teléfono y hora.
- `GET /loto/pendientes` entrega además `puntos`, `candados_puestos`, `tecnico_telefono`, `grupal` y `modo`.
- Inicio de técnicos: botón "Equipos bloqueados" (de turno y de horario administrativo).

### Corregido
- El bloqueo grupal de la carta Gantt en la bandeja LOTO ya no enlaza a una solicitud inexistente.

## [0.10.0] Exportación a SAP PM · 2026-12-18

Pedido de Luis Sibada (2026-12-18): CMPC lleva el inventario y el mantenimiento oficial en SAP, pero SAP no hace todo lo que hace SIGI. Luis eligió exportar archivos (Excel/CSV) desde SIGI, sin conexión directa a SAP, y guardar en SIGI los códigos SAP una sola vez. Detalle en `docs/EXPORTACION-SAP.md`.

### Agregado
- **Códigos SAP opcionales** (migración 021): centro, grupo de planificación y clases de aviso/orden por planta (por defecto M1, PM01 correctiva, PM02 preventiva, PM03 programada o de contratista); equipo y ubicación técnica por máquina; puesto de trabajo por especialidad; N° de personal por usuario; material por repuesto. Se editan en las fichas de administración.
- **Pantalla "Exportar a SAP"** (permiso `reportes.exportar`: supervisores de electrocontrol y mecánico, gerente, administrador): periodo, planta, "solo terminados" o todo; vista previa por hoja; aviso de los códigos SAP que faltan; descarga Excel (hoja Léame + Avisos, Órdenes, Notificaciones, Repuestos, Detenciones) o CSV por hoja (punto y coma, coma decimal, UTF-8 con BOM).
- Campos SAP PM estándar por hoja (IW21, IW31, IW41, consumo 261) con fechas DD.MM.AAAA y horas HH:MM:SS en la hora de la planta. Columna "Falta para cargar en SAP" en cada fila.
- Cada descarga queda en la bitácora (evento `EXPORTACION_SAP` con periodo y filas). Solo se exportan máquinas dentro del alcance del usuario.
- API: `GET /api/sap/exportacion`, `/api/sap/exportacion.xlsx`, `/api/sap/exportacion.csv?hoja=...`.
- **SIGI con SAP o sin SAP** (decisión de Luis, 2026-12-18): mismo código, la instalación elige con `SAP_ACTIVO` (por defecto `false`). Sin SAP no aparece nada de SAP (menú, campos, vínculo IH06) y la API de SAP no existe; los códigos guardados se conservan.
- **Vincular con SAP (IH06)** en Máquinas (ficha): lee la exportación de ubicaciones técnicas, propone la ubicación de cada máquina por nombre y nave (con la IH06 real de la planta 2501 reconoce las 11 máquinas) y guarda ubicación técnica, centro de coste, grupo de planificación y el centro de la planta. Evento `MAQUINA_VINCULADA_SAP`.
- Centro de coste (KOSTL) en la hoja Órdenes; grupo de planificación por máquina (100 naves, 110 módulo de conversión) con el de la planta como respaldo.

### Corregido
- Importar carta Gantt: las máquinas se leen en orden fijo (por nombre), así una fila para varias máquinas se divide siempre igual.

### Pruebas
- 7 pruebas nuevas en `exportacion-sap.test.ts` (124 en total); recorridos `e2e/recorrido-exportacion-sap.mjs` (con SAP, con la IH06) y `e2e/recorrido-sin-sap.mjs`.

## [0.9.0] Tareas tipo: procedimiento, bloqueos y permisos que se cargan solos · 2026-12-18

Pedido de Luis Sibada (2026-12-18): el supervisor eléctrico o mecánico escribe el nombre del trabajo (propio o de una contratista) y SIGI entrega sola la información que prevención cargó una vez: procedimiento, matriz, equipos y energías a bloquear y los permisos requeridos. Una tarea puede exigir varios permisos a la vez (por ejemplo LOTO + trabajo en altura + espacio confinado). Quien ejecuta ve qué bloquear y el procedimiento. Si prevención aún no cargó la tarea, el trabajo se programa y ejecuta igual que antes (el supervisor marca los permisos) y las firmas de prevención del LOTO y de cada permiso siguen siendo obligatorias (confirmado por Luis).

### Agregado
- **Tarea tipo = procedimiento de trabajo de prevención** (migración 020): además del contenido, el prevencionista marca los permisos de trabajo que exige, las energías a bloquear y los puntos de aislamiento de sus máquinas. Como las máquinas del procedimiento, solo cambia en el borrador y pasa a la versión siguiente.
- **Sugerencias al escribir** (`GET /procedimientos/sugerencias`): en "Trabajo a realizar" (contratistas y órdenes, también al agregar trabajos al programa de la carta Gantt) aparecen las tareas de la máquina; al elegir una se cargan procedimiento, matriz, bloqueos y permisos.
- **Reconocimiento por nombre**: si no se elige, SIGI reconoce la tarea cuando el nombre escrito la contiene (sin importar mayúsculas ni tildes), en órdenes manuales, trabajos importados de la carta Gantt y trabajos de contratistas.
- **Varios permisos por trabajo de contratista**: al enviar desde el portal se solicita un permiso por tipo; cada uno se corrige, autoriza o rechaza por separado. Los permisos que exige prevención no se pueden quitar; el supervisor puede agregar otros.
- **Puntos obligatorios**: los puntos que manda el procedimiento se marcan "Obligatorio" en el bloqueo y sin ellos no se declaran terminados los bloqueos. En el trabajo de contratista se marcan "Bloquear".
- **La orden muestra "Lo que exige prevención"**: permisos con su estado, energías y puntos a bloquear.

### Cambiado
- Una orden no pasa a ejecución sin permiso autorizado y vigente de cada tipo que exige su tarea (regla en la base de datos, `sigi_permisos_tarea_faltantes`).
- Si la tarea exige LOTO, la orden queda con LOTO obligatorio.

### Pruebas
- 119 pruebas de API (2 nuevas en `tareas-tipo.test.ts`: limpieza de pulper con LOTO + altura + espacio confinado; orden reconocida por nombre que no inicia sin el permiso de altura). Recorrido en navegador con capturas en `/mnt/project-files/sigi/v0.9.0/`.

## [0.8.1] "Supervisor de electrocontrol" y especialidad "Eléctrica e instrumentación" · 2026-12-11

Pedidos de Luis Sibada (2026-12-11): el perfil "Supervisor eléctrico" pasa a llamarse "Supervisor de electrocontrol", y las especialidades Eléctrica e Instrumentación se unen, porque en la planta los eléctricos (de turno y de horario administrativo) también ven instrumentación.

### Cambiado
- Nombre del perfil, del tipo de responsabilidad y del puesto de trabajo (migración 018; respeta un nombre que el administrador ya haya cambiado). El código interno `SUPERVISOR_ELECTRICO`, los permisos, las responsabilidades y los usuarios no cambian. La especialidad sigue siendo "Eléctrica".
- Texto del aviso de candado en la caja departamental: "supervisor de electrocontrol o mecánico".
- Especialidad única **"Eléctrica e instrumentación"** (código ELEC, migración 019). Pasan a ella usuarios, tipos de detención (la "Falla de instrumentación" ahora avisa a los eléctricos de turno), responsabilidades, planes preventivos y órdenes no terminadas; las solicitudes abiertas que pedían Instrumentación suman Eléctrica. Lo histórico no se reescribe; Instrumentación queda inactiva (no aparece en las listas) y no se borra.

### Pruebas
- 117 pruebas de API (2 nuevas en `especialidades.test.ts`); migraciones 018 y 019 probadas sobre una base con datos.

## [0.8.0] Lectura completa de la carta Gantt · 2026-12-11

Pedido de Luis Sibada (2026-12-11): "en la mantención programada el sistema lea por completo la carta Gantt y tenga el conocimiento para organizar en qué máquinas será el trabajo, sin reescribir la carta". Probado con la carta real "PLANIFICACION TRABAJOS H2/H3 · PROGRAMA DE MANTENCION H2_11-12-2026" (28 filas): 23 de 28 filas salen solas en su máquina; las 5 que la carta no indica quedan marcadas "Revisar" (sin máquina inventada) y, una vez elegidas, la carta siguiente sale sola.

### Agregado
- **Máquina de cada trabajo según la carta**, en este orden: siglas en la tarea ("... H2"), siglas en el equipo ("STACKER H3"), lo aprendido para esa misma tarea, sección "MAQUINA H2" si nombra una sola, lo aprendido para el equipo (marcado para revisión), título/encabezado si nombra una sola máquina. Se reconocen "H2/H3", "H2/3", "H2_11-12-2026", "HARTMANN 2" y máquinas sin número por nombre completo ("Etiquetadora").
- **Filas para dos o más máquinas** ("LUBRICACION ... H2/H3"): un trabajo por máquina, cada uno con su LOTO completo y la nota "parte 1 de 2".
- **Filas ambiguas marcadas "Revisar"** con el motivo ("La carta no indica si es Hartmann 2 / Hartmann 3"). Antes se tomaba la máquina del título (H2) aunque el encabezado dijera H2/H3; ya no se inventa. Opción "Mostrar solo los que hay que revisar".
- **Jornada de la carta**: la fila "MANT VARIAS" con la franja marcada da el horario de la detención (09:00 a 18:00 en la carta real); las tareas sin marcas propias toman ese horario.
- **Ejecutores**: apellido exacto, luego lo aprendido, luego nombre parecido (una letra de diferencia, misma inicial: "R.COLLIO" → Colio), siempre marcado para revisión. Panel "Ejecutores de la carta que SIGI no reconoce": se asocia cada nombre a un usuario una vez y se aplica a todos sus trabajos.
- **Especialidad**: la del responsable; si no hay, por la tarea (rodamientos, lubricación, empaquetadura → mecánica; eléctrico, motor, tablero → eléctrica), indicada como "según la tarea".
- **SIGI aprende** (migración 017, tabla `carta_conocimiento`, auditada, sin borrado físico): al confirmar se guarda la máquina elegida para cada tarea que la carta no indicaba (por equipo + descripción, en cartas de las mismas máquinas), el equipo completo si todas sus tareas fueron a la misma máquina, y los nombres asociados. Si el supervisor corrige algo aprendido, la entrada anterior se desactiva y rige la nueva. Evento `CARTA_CONOCIMIENTO`.
- **"Lo que SIGI aprendió de las cartas"** (Preventivo → Programas): lista de lo aprendido con "Olvidar" (desactiva, evento `CARTA_CONOCIMIENTO_OLVIDADO`). API `GET /api/programas/conocimiento`, `POST /api/programas/conocimiento/:id/olvidar` (permiso `preventivo.gestionar`).
- **Fila de origen** en cada orden creada desde la carta (`orden_trabajo.carta_fila`, migración 017) para la trazabilidad con el PDF.

### Sin cambio
- Nada se crea antes de que el supervisor confirme (todo o nada). Los preventivos siguen con LOTO completo y firma de prevención. Las filas de bloqueo del eléctrico de turno no se crean como órdenes por defecto.

### Pruebas
- 115 pruebas de API (1 nueva y ampliada en `carta-gantt.test.ts`: jornada, sección MAQUINA, división H2/H3, filas marcadas, nombre parecido, aprendizaje, sugerencia por equipo, olvidar, permisos).
- Recorrido nuevo `e2e/recorrido-carta-gantt-completa.mjs` con el PDF real (`GANTT_PDF`, no se guarda en el repositorio): 28 filas → 29 trabajos, 5 para revisar; tras confirmar, la misma carta se lee sin nada para revisar.

## [0.7.0] Producción bruta por golpes por minuto y formatos de fabricación · 2026-12-11

Pedido de Luis Sibada (2026-12-11): en Hartmann 1, 2, 3 y Keyes 2 el operador indica los golpes por minuto (GPM) de la máquina y cada variación durante el turno, y al final del turno SIGI entrega la producción bruta. Luis eligió ver golpes y bandejas; el jefe de turno asigna qué formato se fabrica en cada máquina.

### Agregado
- **GPM por tramos** (migración 016, tabla `registro_gpm`, solo inserción): al iniciar el registro en una máquina con GPM el valor es obligatorio; "Cambiar GPM" registra cada variación con hora del servidor (o una hora anterior declarada, nunca antes del último cambio ni futura) y motivo. Eventos `GPM_INFORMADO` y `GPM_CAMBIADO`.
- **Producción bruta**: golpes = GPM × minutos en marcha de cada tramo, descontando las detenciones registradas (unión de periodos, sin doble conteo); bandejas = golpes × bandejas por golpe del tramo. Funciones `sigi_tramos_gpm` y `sigi_produccion_bruta`. Al cerrar el registro se guardan `golpes_brutos`, `produccion_bruta` y `segundos_marcha`; si el operador no informa volumen, el volumen del registro es la producción bruta en bandejas.
- **Panel de producción**: cada máquina con GPM muestra el formato que fabrica, el GPM vigente y la producción bruta acumulada; sección "Producción bruta" con resumen por día (por máquina y total) y por turno (operador, horario, tramos con GPM, formato y color, minutos en marcha, golpes y bandejas), con rango de fechas. API `GET /api/produccion/bruta`.
- **Moldes por máquina** (Administración → Máquinas): "Registro de producción: golpes por minuto" y "Moldes (bandejas por golpe)". La migración activa Hartmann 1 (3 moldes), Hartmann 2 y 3 (4 moldes) y Keyes 2.
- **Formatos de fabricación** (`formato_fabricacion`, `formato_maquina`, historial `maquina_formato`): catálogo editable con nombre, bandejas por golpe (vacío = moldes de la máquina), colores y máquinas donde se fabrica. Cargados: Tapa 20, Tapa 30, Ovo 20 y Ovo 30 en gris, verde y violeta para las Hartmann. Los de la Keyes 2 (MZ por calibre, bandeja para palta) se agregan desde SIGI con sus bandejas por golpe.
- **Jefe de turno** (permiso nuevo `produccion.formato.asignar`, en el perfil Supervisor de turno): crea y edita formatos y asigna formato y color a cada máquina. Si la máquina está produciendo, el cambio abre un tramo nuevo con el mismo GPM y las bandejas del nuevo formato. Evento `FORMATO_ASIGNADO`.

### Pruebas
- 114 pruebas de API (5 nuevas en `produccion-gpm.test.ts`); recorrido nuevo `e2e/recorrido-produccion-gpm.mjs` (jefe de turno crea y asigna formatos, operador informa y cambia GPM, cierre con cálculo verificado).
- Migración probada sobre una base existente con las máquinas de la planta: activa GPM, moldes y formatos sin tocar otros datos.

## [0.6.3] Aspecto CHIMOLSA (CMPC) · 2026-12-11

Pedido de Luis Sibada (2026-12-11): SIGI se usará en Chilena de Moldeados (CHIMOLSA, CMPC), con un aspecto relacionado con el diseño web de CMPC.

### Cambiado
- Paleta tomada del logo de CMPC: blanco y gris con verde oscuro `#0f5130` (títulos), verde de acción `#1a7a42` (botones y enlaces, contraste 5,4:1) y los verdes de las hojas (`#3dae2b`, `#93d500`) solo como detalle decorativo (franjas y menú activo).
- Menú lateral blanco con el logo de CMPC, "SIGI" y "Chilena de Moldeados · CHIMOLSA"; portada e ingreso en verde con el logo sobre fondo blanco; cabecera del celular con logo; portal de contratistas con franja lima.
- Tipografía Lato (incluida en la aplicación con `@fontsource/lato`, funciona sin internet).
- Ícono de la aplicación, `theme-color` y manifiesto en verde.
- Los colores de seguridad no cambian: rojo = crítico, amarillo = advertencia, verde = operativo, siempre con texto. Los avisos informativos siguen en azul. Los colores de los gráficos de Día y mes (naranjo y azul, elegidos por Luis) se mantienen.
- Logo en `apps/web/public/logo-cmpc.webp`; nombre y logo de la empresa en `components/Marca.tsx` (un solo lugar para cambiarlos).

### Corregido
- Autorizar un permiso de trabajo con la vigencia máxima del tipo podía fallar a veces ("La vigencia supera el máximo"): el inicio y el término se calculaban con dos lecturas del reloj. Ahora usan una sola. Era la causa de la prueba intermitente de `permisos-trabajo`.

### Pruebas
- 109 pruebas de API; todos los recorridos e2e pasan sin errores de consola; sin desbordes en iPhone 13.

## [0.6.2] SIGI en el celular (Wi-Fi) y etapa 6 parte 3 en la API y el portal · 2026-12-11

Pedido de Luis Sibada (2026-12-11): ver SIGI en el celular, iPhone o Android. Eligió "Wi-Fi ahora, nube después".

### Agregado
- **Celular**: diseño adaptado bajo 820 px (cabecera compacta con "SIGI", usuario y "Cerrar sesión" dentro del menú, fondo para cerrar el menú, tablas con desplazamiento horizontal, ventanas a pantalla completa, márgenes seguros del iPhone). Revisado en iPhone 13 y Pixel 7 sin desbordes.
- **Aplicación instalable**: íconos PNG 180/192/512 y maskable, manifiesto con `start_url /app`, metadatos de iPhone ("Agregar a inicio" a pantalla completa).
- **Mi cuenta → Usar SIGI en el celular**: dirección del PC en la red local con su QR (`GET /api/sistema/acceso-movil`), aviso si `COOKIE_SECURE` impide entrar por http, y pasos para iPhone y Android. Notificaciones push explica que requieren HTTPS.
- **Contratistas, parte 3 (API y portal)**: candado personal de cada trabajador contratista registrado con su RUT desde el portal (la firma LOTO exige el de todos, por trigger), solicitud de bloqueo, inicio desde el portal en trabajos sin LOTO, evidencias (foto/PDF), FINALIZAR TRABAJO (exige retirar sus candados) y recepción del área por la planta con credencial (`POST /contratistas/trabajos/:id/recibir`, 409 si queda LOTO abierto). Migración `015_contratistas_loto_cierre.sql`. Pendiente: pantallas de planta para la recepción y los candados del contratista.

### Cambiado
- `trustProxy` ya no confía en cualquiera: `CONFIAR_PROXY` (por defecto `loopback`). La cookie de sesión es segura siempre que la entrada sea HTTPS, aunque `COOKIE_SECURE=false`.

### Corregido
- Retiro excepcional de candado: `FOR UPDATE` sobre un join externo fallaba (500) tras la migración 015; ahora bloquea solo las filas del retiro y del candado.

### Pruebas
- 109 pruebas de API (`test/acceso-movil.test.ts` nuevo, 2 de contratistas parte 3). Todos los recorridos e2e pasan sin errores de consola. Entrada por la IP de la red con sesión, tiempo real y QR comprobada en navegador.

## [0.6.1] Etapa 6 parte 2: portal externo de contratistas y solicitud de trabajo · 2026-12-11

Decisiones de Luis Sibada (2026-12-11): acceso con RUT del responsable + código temporal por trabajo con QR, y registro de empresas nuevas desde el portal ("Ambos"); ingreso ágil con énfasis en los procesos de seguridad.

### Agregado
- **Trabajos de contratistas** (Contratistas → Trabajos): el supervisor eléctrico o mecánico programa el trabajo (empresa, responsable en terreno, máquina, tipo de permiso de trabajo, lugar, horario, LOTO). SIGI crea la orden de trabajo de tipo contratista y un **código de acceso de 8 caracteres con su QR**, que se muestra una sola vez (se guarda solo su hash Argon2id), vence 12 horas después del término previsto y se puede regenerar (el anterior deja de servir y se cierran las sesiones abiertas). Se puede anular antes de comenzar, con motivo.
- **Portal externo** (`/externo`, botón "Personal externo" de la portada): ingreso con el RUT del responsable y el código (o el QR). Sesión propia, que no abre la aplicación interna, ligada a un trabajo y que vence con el código. Cinco intentos fallidos bloquean el código 15 minutos. Una empresa suspendida o un responsable inactivo no entran.
- **Solicitud de trabajo (11.1)** en el portal: el trabajo viene precargado; la contratista ve la matriz de riesgo, el procedimiento vigente (con su PDF) y los puntos de aislamiento de la máquina; elige su personal (solo activo y con inducción de seguridad vigente, también controlado en la base de datos), marca los requisitos del permiso, declara que su personal conoce la matriz y el procedimiento, y envía.
- El envío crea el **permiso de trabajo** del tipo programado, solicitado a nombre de la planta por el supervisor que programó; prevención lo revisa, pide corrección (la contratista la ve y reenvía desde el portal), rechaza o autoriza con su firma (11.3). Avisos a prevención y al supervisor.
- **Registro de empresa nueva** desde el portal: queda "Por aprobar" con su responsable inactivo y se avisa a quienes gestionan contratistas.
- Permiso nuevo `contratistas.trabajos.programar` (supervisores eléctrico y mecánico). Los documentos de permisos de trabajo y de empresas contratistas se pueden abrir por quienes los revisan.
- Migración `014_trabajos_contratistas.sql`.

### Cambiado
- Una orden de tipo contratista no la inician ni finalizan los técnicos (409 `ORDEN_CONTRATISTA`): lo hace la empresa desde el portal (parte 3). La orden muestra el enlace al trabajo de contratista.

### Pruebas
- 105 pruebas de API (2 nuevas en `test/portal-contratistas.test.ts`). `e2e/recorrido-contratistas.mjs` ampliado con el portal (celular); todos los recorridos pasan sin errores de consola. Migración 014 probada sobre una base 0.6.0.

## [0.6.0] Etapa 6 parte 1: registro de empresas contratistas y su personal · 2026-12-11

Decisiones de Luis Sibada (2026-12-11) para el portal: acceso con RUT del responsable y código temporal por trabajo (con QR) más solicitud de registro de empresas nuevas ("Ambos"); cada trabajador contratista registra su candado personal desde el portal con su RUT; ingreso ágil con énfasis en seguridad. Ver `docs/etapas/etapa-6.md`.

### Agregado
- Menú **Contratistas**: empresas contratistas (RUT validado con dígito verificador, razón social, giro, responsable y contacto), estado Por aprobar / Activa / Suspendida (suspender exige motivo), personal autorizado por empresa (RUT, cargo, inducción de seguridad vigente hasta, activo) y documentos de la empresa o de cada trabajador con fecha de vencimiento. Inducciones y documentos vencidos se marcan en rojo.
- Una misma persona (RUT) no puede estar activa en dos empresas a la vez; el RUT de un trabajador no se cambia.
- Todo queda en el historial de eventos y en la auditoría.
- Migración `013_contratistas.sql` (función `sigi_rut_valido`, tablas `empresa_contratista`, `trabajador_contratista`, `empresa_contratista_documento`).

### Cambiado
- `contratistas.revisar` pasa a ser permiso de seguridad: el perfil administrador ya no lo tiene. Prevención recibe `admin.contratistas.gestionar`.

### Pruebas
- 103 pruebas de API (nueva `test/contratistas.test.ts`). Recorrido nuevo `e2e/recorrido-contratistas.mjs`; todos los recorridos pasan sin errores de consola. Migración 013 probada sobre una base 0.5.3.

## [0.5.3] Etapa 5 parte 4: permisos de trabajo por tipo; LOTO firmado solo por prevención · 2026-12-11

Decisiones de Luis Sibada (2026-12-11): los permisos de trabajo los autorizan solo los prevencionistas (decisión 4), y el permiso LOTO también lo firman solo los prevencionistas ("Solo prevencionistas").

### Agregado
- **Permisos de trabajo** (documento maestro 9.3), menú "Permisos de trabajo":
  - Tipos configurables por prevención: trabajo eléctrico, mecánico, en caliente, en altura, espacios confinados, excavaciones y otros, más los que se creen. Cada tipo define si exige LOTO, los requisitos que confirma el solicitante, los documentos que se adjuntan y la vigencia máxima.
  - Se solicitan desde la falla, desde la orden de trabajo o sueltos (los que exigen LOTO solo asociados a una falla u orden; la orden queda con LOTO obligatorio). Se indican lugar, horario previsto, personas que trabajan bajo el permiso, requisitos y documentos.
  - Prevención revisa, pide correcciones (el solicitante corrige y reenvía), autoriza con su clave o PIN (firma electrónica con fecha y hora del servidor y vigencia hasta el máximo del tipo) o rechaza con motivo. Quien solicita o trabaja bajo el permiso no lo autoriza. Un tipo que exige LOTO se autoriza solo con el bloqueo LOTO del trabajo en curso.
  - Un trabajo (falla u orden) con un permiso de trabajo pendiente, en corrección o vencido no pasa a ejecución (API y base de datos). El permiso se cierra con firma confirmando que el área quedó normalizada; se puede anular antes de su autorización.
  - Avisos a prevención al solicitar o corregir, y al solicitante y su equipo en cada decisión. Historial completo por permiso.
- Migración `012_permisos_trabajo.sql`.

### Cambiado
- Los perfiles supervisor eléctrico y supervisor mecánico ya no tienen `loto.autorizar`: el LOTO lo firman solo los prevencionistas. Los supervisores conservan su candado de supervisor y la aprobación de retiros excepcionales. Las fallas fuera del horario de prevención siguen con la autoverificación del técnico.

### Pruebas
- 102 pruebas de API (3 nuevas en `test/permisos-trabajo.test.ts`). Recorrido nuevo `e2e/recorrido-permisos-trabajo.mjs`; todos los recorridos pasan sin errores de consola. Migración 012 probada sobre una base 0.5.2.

## [0.5.2] Etapa 5 parte 3: bloqueos de técnicos de turno, candado del supervisor y bloqueo grupal · 2026-12-11

Decisiones de Luis Sibada (2026-12-11): los bloqueos los realizan el eléctrico y el mecánico de turno según la energía de cada punto; el candado del supervisor eléctrico o mecánico va en las argollas de la caja departamental junto a los candados personales, y dentro de la caja solo van las llaves de los bloqueos de los técnicos de turno; el candado del supervisor es obligatorio solo en preventivos (en fallas es opcional, por ejemplo en mantenciones de noche).

### Agregado
- **Bloqueo por especialidad de turno**: cada punto de aislamiento indica quién lo bloquea (energía eléctrica → eléctrico de turno; neumática, hidráulica, mecánica y demás → mecánico de turno). Solo un técnico de turno de esa especialidad registra el punto (API y base de datos). En órdenes, "Terminé los bloqueos" lo declara el técnico de turno; los ejecutores de horario administrativo piden el bloqueo ("Pedir bloqueo LOTO a técnicos de turno") y ponen su candado personal. Al pedir el bloqueo se avisa a los técnicos de turno de las especialidades de la máquina y a prevención; al terminar, a prevención y a los ejecutores para que pongan su candado.
- **Candado del supervisor** (permiso `loto.candado_supervisor`, perfiles supervisor eléctrico y mecánico): "Poner candado de supervisor" en el permiso. Primero en poner: en preventivos prevención no firma sin él. Último en sacar: no se retira mientras quede un candado personal. En fallas es opcional; si el supervisor lo pone, la máquina no se entrega a producción hasta que lo retire.
- **Cierre del permiso**: se cierra solo cuando no queda ningún candado en la caja y todos los trabajos cubiertos terminaron (lo dispara la última acción: orden terminada, intervención finalizada o candado retirado).
- **Bloqueo grupal de la carta Gantt**: en el programa de mantención, "Bloqueo grupal LOTO" crea un permiso para varios trabajos de la misma máquina que requieren LOTO. Los técnicos de turno bloquean una vez, cada ejecutor pone su candado, el supervisor el suyo y prevención firma una vez: todas las órdenes pasan a ejecución. Cada orden termina con su propio candado retirado; el permiso sigue vigente mientras otra orden del grupo esté abierta. El programa muestra sus bloqueos grupales y su estado.
- Migración `011_loto_turno_grupal.sql` (tabla `permiso_loto_orden`, función `sigi_permiso_activo_orden`, especialidad por energía, tipo de candado, `exige_supervisor`). Los permisos existentes no exigen el candado del supervisor.

### Cambiado
- El candado personal al declarar bloqueos es opcional en órdenes (el técnico de turno solo bloquea; lo pone si también trabaja). En fallas sigue siendo obligatorio.
- La firma de prevención valida que no firme nadie que trabaje bajo el permiso, incluidas las órdenes del bloqueo grupal y los técnicos que bloquearon puntos.

### Pruebas
- 99 pruebas de API (bloqueo grupal nuevo; candado del supervisor y especialidad por energía en las existentes). Recorridos `recorrido-etapa4.mjs` y `recorrido-loto-candados.mjs` actualizados (técnica de turno bloquea, supervisor primero en poner y último en sacar, bloqueo grupal); todos pasan sin errores de consola. Migración 011 probada sobre una base 0.5.1.

## [0.5.1] Etapa 5 parte 2: LOTO por punto, candado personal y retiro excepcional · 2026-12-11

Implementa las decisiones 1 a 3 aprobadas por Luis Sibada para la etapa 5.

### Agregado
- **Ficha de energías en la pantalla de la máquina**: energías presentes, puntos de aislamiento (identificador, orden, energía, ubicación, dispositivo, cómo aislar, cómo verificar energía cero, foto), ficha obligatoria y estado de revisión de prevención.
- **Bloqueo por punto**: dentro del permiso LOTO, quien ejecuta el trabajo registra cada punto con su candado o dispositivo y la verificación de energía cero (foto opcional). Con ficha obligatoria, los bloqueos no se declaran terminados sin todos los puntos activos; sin ficha, se registra con advertencia a prevención.
- **Candado personal**: al declarar los bloqueos, quien los declara identifica su candado personal; cada ejecutor pone el suyo con "Poner mi candado personal". Prevención ve los puntos y los candados al firmar. El permiso no se firma sin al menos un candado personal.
- **Cierre con candados**: el trabajo (falla u orden) no se cierra mientras quede un candado personal puesto. Cada trabajador declara el retiro de su propio candado identificándose con clave o PIN (o al finalizar su parte).
- **Retiro excepcional**: si un trabajador no está, prevención o un supervisor de especialidad solicita el retiro con motivo, registro del intento de ubicarlo y verificación del área. Requiere dos aprobaciones de personas distintas: prevención (permiso `loto.retiro.aprobar_prevencion`) y supervisor de la especialidad del trabajador (`loto.retiro.aprobar_supervision`), cada una con clave o PIN; el dueño del candado nunca aprueba. Luego una de esas personas registra el retiro hecho. SIGI nunca retira un candado por sí solo. Se avisa al trabajador, a prevención y a supervisión en cada paso.
- Todas las reglas también en la base de datos (migración `010_loto_candados.sql`). Los permisos firmados antes de esta versión conservan el candado declarado como candado personal de quien inició los bloqueos.

### Pruebas
- 98 pruebas de API (2 nuevas en `test/loto-candados.test.ts`). Recorrido nuevo `e2e/recorrido-loto-candados.mjs`; todos los recorridos pasan sin errores de consola. Migración 010 probada sobre una base 0.5.0.

## [0.5.0] Indicadores del día y del mes; etapa 5 parte 1 (prevención) · 2026-12-11

Pedidos de Luis Sibada: (1) ver en los indicadores gráficos del día y lo que ese día representa en el mes; (2) que los ejecutores nombrados en la carta Gantt vean sus trabajos en su usuario, con aviso, matriz de riesgo y procedimiento, documentos que preparan y suben los prevencionistas.

### Agregado: indicadores del día y del mes
- Supervisión → Indicadores tiene ahora dos vistas: **"Día y mes (gráficos)"** (por defecto) y "Periodo (tablas)" (la anterior).
- Se elige un día (hoy por defecto; nave y especialidad opcionales). Tarjetas con el valor del día y su porcentaje del mes: fallas reportadas, tiempo de máquinas detenidas, trabajos de falla terminados y órdenes preventivas ejecutadas.
- Gráficos: fallas por día del mes y tiempo detenido por día (el día elegido en naranjo; clic en una columna cambia el día), tiempo detenido y fallas por máquina y fallas por especialidad (barra del mes con la parte del día), y fallas por hora del día. Tabla con todos los datos del mes. El mes en curso se cuenta hasta hoy y se actualiza cada minuto.
- Gráficos SVG propios, sin librerías nuevas; colores probados para daltonismo y cada valor también en texto.
- API: `GET /supervision/indicadores/dia?fecha=&nave_id=&especialidad_id=` (días en hora local de la planta).

### Agregado: prevención de riesgos (etapa 5, parte 1)
- Menú **"Prevención de riesgos"**: matrices de riesgo y procedimientos de trabajo con **versiones** (borrador → vigente → obsoleta). Solo prevención (permisos `prevencion.matrices.gestionar` / `prevencion.procedimientos.gestionar`) crea, edita y publica; los demás ven las versiones vigentes. Una versión publicada no se puede modificar (también lo impide la base de datos); para cambiarla se crea una nueva versión con motivo.
- Matriz: peligros con riesgo, probabilidad × consecuencia (nivel 1 a 25: bajo, medio, alto, crítico), controles, medidas y responsable; máquinas asociadas.
- Procedimiento: actividad, equipos, herramientas, riesgos, EPP, secuencia de pasos, medidas, condiciones, responsables, PDF adjunto opcional y matriz asociada.
- **Órdenes de trabajo con ejecutores**: además del responsable, una orden puede tener ejecutores. Cada ejecutor recibe la notificación, ve la orden en "Solo mis órdenes" y en su panel, y ve en la orden la matriz de riesgo y el procedimiento. Al iniciar el trabajo queda registrada la versión vigente aplicada. Un ejecutor no puede firmar el LOTO de su propio trabajo.
- Importador de la carta Gantt: los nombres de ejecutores se vinculan con usuarios de SIGI; los que no tienen usuario se listan para que el administrador los cree. Matriz y procedimiento se pueden elegir por equipo antes de confirmar.
- Ficha de energías y puntos de aislamiento por máquina (API, con revisión de prevención). La pantalla llega con la parte 2 junto con el LOTO por punto.
- Migración `009_prevencion.sql`.

### Decisiones aprobadas por Luis para la parte 2
Candado personal por trabajador en la caja departamental (también en el bloqueo grupal de la carta), LOTO por punto de aislamiento con verificación de energía cero cuando la máquina tiene ficha, retiro excepcional de candado con dos aprobaciones y permisos de trabajo por tipo aprobados solo por prevención. Detalle en `docs/etapas/etapa-5.md`.

### Pruebas
- 96 pruebas de API (5 nuevas). Recorridos nuevos `e2e/recorrido-prevencion.mjs` y pasos de indicadores en `recorrido-etapa4.mjs`; todos los recorridos pasan sin errores de consola. Migración 009 probada sobre una base 0.4.2 con datos.

## [0.4.2] Importar la carta Gantt desde PDF · 2026-12-11

Pedido de Luis Sibada: que SIGI reconozca los preventivos desde la carta Gantt que suben los supervisores eléctrico y mecánico (hoy solo existe en PDF).

### Agregado
- **"Importar carta Gantt (PDF)"** en Preventivo y órdenes → Programas de mantención. SIGI lee el PDF (texto y posición de cada columna) y propone:
  - título y fecha del programa (desde "PROGRAMA DE MANTENCION ..._dd-mm-aaaa") y la lista "Solicitar a producción";
  - un trabajo por línea, agrupado por equipo (Moldeadora, Secador, Stacker H2…), con sección, ejecutores, nº de ejecutores, horas y, si la franja horaria tiene marcas, hora de inicio y término;
  - máquina sugerida por las siglas del texto (H2 → Hartmann 2) o del título; responsable sugerido cuando el ejecutor de la carta ("B. Escobar") coincide con un único técnico de SIGI; especialidad del técnico.
- **Revisión obligatoria**: el supervisor ve cada línea, cambia máquina (una a una o para todo el equipo), responsable, especialidad, duración, horario y LOTO, quita o agrega líneas y confirma. **Nada se crea antes de confirmar**, y la confirmación es todo o nada: si un trabajo es inválido no queda un programa a medias.
- Las líneas "BLOQUEO ..." del eléctrico de turno no se crean como órdenes por defecto: cada trabajo que interviene el equipo exige su propio LOTO con firma de prevención (`requiere_loto` marcado), y el bloqueo de la carta queda anotado en la descripción de cada orden del equipo. El supervisor puede incluirlas.
- Un PDF escaneado (sin texto) o sin encabezado reconocible se informa con una advertencia, sin inventar trabajos.
- API: `POST /programas/importar/analizar` (no escribe nada) y `POST /programas/importar/confirmar` (evento `PROGRAMA_IMPORTADO`). Solo se analiza un PDF subido por el mismo usuario.
- Dependencia nueva `pdfjs-dist` (JavaScript puro: funciona igual en Windows y Linux).

### Pruebas
- 5 pruebas de API nuevas con un PDF sintético (91 en total). Recorrido `e2e/recorrido-carta-gantt.mjs` probado con la carta real "DETENCION H2-H3" (28 líneas, 6 bloqueos, 22 trabajos propuestos); el PDF real no se guarda en el repositorio.

## [0.4.1] Técnicos de horario administrativo · 2026-12-11

Pedido de Luis Sibada: la planta tiene técnicos eléctricos y mecánicos que solo trabajan en horario administrativo, para mantenimiento preventivo y apoyo. Tienen usuario, pero no responden llamados por fallas; sí ven las fallas, los llamados y los bloqueos activos.

### Agregado
- Perfiles **Técnico eléctrico (horario administrativo)** y **Técnico mecánico (horario administrativo)**: ejecutan órdenes de trabajo preventivas y programadas con el flujo LOTO completo, ven todas las máquinas con sus fallas, los llamados (solicitudes) y los bloqueos LOTO activos. **No reciben alertas de falla** ni pueden aceptar, tomar o atender solicitudes, y no aparecen como candidatos para asignar fallas (sí para órdenes de trabajo).
- Permiso `orden.ejecutar` (ejecutar órdenes de trabajo), separado de `solicitud.atender` (atender llamados por fallas). Los técnicos de turno y supervisores de especialidad tienen ambos.
- Permiso `loto.ver`: consulta de bloqueos activos en solo lectura ("Bloqueos LOTO activos"), sin "Voy en camino" ni firma.
- En el inicio, estos técnicos tienen accesos a "Mis órdenes de trabajo", "Llamados activos" y "Bloqueos activos".
- Migración `008_tecnico_administrativo.sql`: crea los permisos y los perfiles en instalaciones existentes y entrega `orden.ejecutar` a todo perfil que ya atendía solicitudes, para no cambiar lo que podían hacer.

### Pruebas
- 1 prueba de API nueva (86 en total). Recorrido de etapa 4 con la técnica de horario administrativo (9 pasos).

## [0.4.0] Etapa 4: supervisión, asignación, mantenimiento preventivo e indicadores · 2026-12-11

Informe completo en `docs/etapas/etapa-4.md`.

### Agregado
- **Supervisión** (menú "Supervisión", permiso `supervision.panel`): panel de planta con turno vigente, máquinas detenidas, fallas activas, solicitudes sin técnico, asignadas, en ejecución (con espera de técnico y estado LOTO), técnicos disponibles, ocupados o fuera de turno, detenciones activas y actividades programadas del día. Se actualiza en tiempo real.
- **Asignación por supervisor** (`POST /solicitudes/:id/asignar`): el supervisor elige al técnico entre los candidatos con alcance sobre la máquina (disponible, ocupado o fuera de turno). Puede reasignar con motivo obligatorio mientras el responsable no haya llegado; la intervención anterior queda marcada como reemplazada, nunca se borra. El técnico recibe alerta que debe reconocer.
- **Cambio de prioridad** con motivo (`POST /solicitudes/:id/prioridad`), registrado como evento con prioridad anterior y nueva.
- **"Iniciar reparación (estoy en la máquina)"** para el técnico asignado por el supervisor.
- **Mantenimiento preventivo** (menú "Preventivo y órdenes"): planes por calendario (diaria a anual) o por horómetro y ciclos, con procedimiento adjunto (PDF o Excel), responsable, especialidad y aviso anticipado. SIGI genera las órdenes de trabajo (`OT-AAAA-NNNNNN`), avisa cuando se acercan y cuando se atrasan, y genera la siguiente al ejecutar.
- **Órdenes de trabajo**: agenda semanal con filtros (especialidad, turno, mías) y atrasadas; asignar responsable, reprogramar (una orden atrasada queda **incumplida** y se crea una nueva enlazada), registrar incumplimiento, anular, iniciar y "Trabajo finalizado" con clave o PIN, repuestos y lectura del contador.
- **LOTO completo en preventivos** (decisión de Luis Sibada): toda orden que interviene el equipo exige el flujo LOTO con **firma de prevención**; no existe autoverificación para órdenes (restricción en la base de datos). La bandeja de prevención y las alertas incluyen las órdenes.
- **Programas de mantención (carta Gantt)**: el supervisor registra la detención programada con su fecha, el PDF de la carta Gantt y lo que se solicita a producción, y agrega cada trabajo con equipo, ejecutores, horario y LOTO.
- **Horómetros y ciclos**: lecturas manuales que nunca pueden disminuir; al alcanzar el intervalo se genera la orden.
- **Indicadores** por rango de fechas, nave, especialidad y técnico: solicitudes, tiempos de respuesta y reparación, por técnico, por máquina y por especialidad, y cumplimiento preventivo general y por técnico.
- El panel del técnico muestra sus **tareas programadas reales** de los próximos 7 días.
- Los archivos aceptan PDF y Excel además de imágenes (procedimientos y cartas Gantt).
- Migración `007_supervision.sql`.

### Cambiado
- **El administrador ya no acepta ni atiende solicitudes** (decisión de Luis Sibada): se quitó `solicitud.atender` al perfil Administrador. Sigue pudiendo crear técnicos.
- El panel de producción indica "Mantenimiento terminó y entregó la máquina. Producción debe confirmar la puesta en marcha" cuando falta ese paso, en vez de "espera de mantenimiento".

### Corregido
- El bloqueo de exclusión del trabajador de alertas podía tomarse y liberarse en conexiones distintas del pool; ahora usa una sola conexión.

### Pruebas
- 8 pruebas de API nuevas (85 en total). Recorrido `e2e/recorrido-etapa4.mjs` (8 pasos) y `recorrido-tomar-solicitud.mjs` actualizado (ahora asigna un supervisor).

## [0.3.5] Aceptar e iniciar, "Trabajo finalizado" con clave y tomar una solicitud · 2026-12-11

Pedido de Luis Sibada: un botón para que el técnico acepte el llamado e inicie su tiempo de reparación, que luego cambie a "Trabajo finalizado" y pida la clave de acceso para confirmar.

### Agregado
- **"Aceptar e iniciar reparación"** (`POST /solicitudes/:id/aceptar` con `{ iniciar: true }`): en un solo paso el técnico queda como responsable, en el lugar (llegada registrada con método `sesion`) y en diagnóstico, que es el inicio del tiempo de reparación. Se conserva "Solo aceptar (aún no estoy en la máquina)", con la llegada aparte y re-identificación como antes.
- **"Trabajo finalizado"** reemplaza a "Informar reparación y finalizar": pide diagnóstico, causa, trabajo realizado y **contraseña o PIN**. Trae marcada la opción "Entregar la máquina a producción ahora" (`entregar: true`), que deja la solicitud pendiente de puesta en marcha y avisa a quienes la confirman. Desmarcada, la entrega queda como paso aparte.
- Contador "Reparación en curso desde … · N min" en el panel de acciones.
- **Tomar la solicitud** (`POST /solicitudes/:id/tomar` con `{ motivo, iniciar }`): si el responsable aceptó pero no ha llegado a la máquina, otro técnico con alcance puede tomarla con motivo. La intervención anterior **no se borra**: queda marcada como reemplazada (quién, cuándo, motivo), se registra el evento `SOLICITUD_TOMADA` y se avisa al técnico reemplazado, a quien reportó y a los supervisores. Si el responsable ya llegó no se puede tomar (se suma como apoyo).
- Migración `006_toma_solicitud.sql`: columnas `reemplazada_en`, `reemplazada_por`, `motivo_reemplazo` en `intervencion`; la unicidad de responsable y de técnico por solicitud aplica solo a intervenciones vigentes.

### Sin cambios en seguridad
- Intervenir el equipo sigue exigiendo el permiso LOTO firmado (o autoverificado fuera del horario de prevención) antes de "Trabajo en ejecución". Finalizar desde diagnóstico sin LOTO sigue permitido solo cuando no se intervino el equipo, como en 0.3.3.

### Pruebas
- 2 pruebas de API nuevas (77 en total) y recorrido `e2e/recorrido-tomar-solicitud.mjs` (3 pasos). Recorridos de etapa 3 y LOTO autoverificado actualizados a los nuevos botones.

## [0.3.4] Estado de las máquinas en el inicio · 2026-12-11

### Agregado
- En "Mis máquinas" (inicio y lista de máquinas) cada tarjeta muestra si la máquina está detenida (nombre y borde en rojo, desde qué hora y si es por falla u operacional), si opera con restricción o tiene solicitudes abiertas (nombre en rojo y estado de la solicitud más urgente), o "Sin fallas abiertas". Se actualiza en tiempo real y cada 15 segundos.

## [0.3.3] Informar y finalizar una reparación más simple · 2026-12-11

### Cambiado
- El técnico puede **informar la reparación y finalizar apenas registra su llegada** (por ejemplo, un rearme o ajuste sin intervenir el equipo, que no requiere LOTO); SIGI registra el tramo de diagnóstico. Antes había que pasar primero por "Diagnóstico".
- El botón se llama "Informar reparación y finalizar" y el detalle de la solicitud muestra siempre el **siguiente paso** (aceptar, registrar llegada, bloqueos, finalizar, entregar).
- Las tarjetas del panel del técnico muestran "Abrir y atender".

## [0.3.2] LOTO autoverificado sin prevencionista activo · 2026-12-11

Decisión de Luis Sibada: los prevencionistas trabajan de lunes a viernes de 08:30 a 17:30; fuera de ese horario el técnico de turno debe poder trabajar registrando solo el bloqueo LOTO.

### Agregado
- Migración `005_loto_autoverificacion.sql`: configuración del horario de prevención (días y horas, editable) y de la autoverificación; permiso LOTO con modo `AUTOVERIFICADO`, motivo y revisión posterior de prevención (conforme u observado), protegidos por restricciones y disparador.
- Fuera del horario de prevención (o si no hay prevencionistas registrados), un técnico que participa en el trabajo puede autorizarlo él mismo después de declarar candados y llaves en la caja: motivo obligatorio, confirmación de verificación y re-identificación. Dentro del horario la firma del prevencionista sigue siendo obligatoria, sin plazo alternativo.
- Fuera del horario el aviso a prevención es informativo (no repite ni despierta). Prevención recibe el aviso de cada autoverificación y la revisa desde "Permisos LOTO".
- La configuración la cambian prevención o el administrador (también desde Política de alertas).
- Recorrido `e2e/recorrido-loto-autoverificado.mjs`.

## [0.3.1] Contraseña inicial escrita por el administrador · 2026-12-11

### Agregado
- En **Usuarios → Restablecer clave**, el administrador puede escribir él mismo la contraseña inicial (por ejemplo, para los técnicos de turno, que se crean sin contraseña) o dejar que SIGI la genere. En ambos casos la persona debe cambiarla en su primer ingreso, se cierran sus sesiones y queda registrado el evento.

## [0.3.0] Etapa 3 · Mantenimiento, LOTO por trabajo, avisos y turnos · 2026-12-11

### Agregado
- Migración `003_mantenimiento.sql`: tramos de estado de cada solicitud mantenidos por la base (hora del servidor, motivo obligatorio en esperas), fase por estado, intervenciones (responsable y apoyo), rechazos/apoyos/derivaciones, fotografías de la intervención, catálogo de repuestos y repuestos usados, permiso LOTO por trabajo, política de alertas, notificaciones con destinatarios, suscripciones push y PIN personal.
- Migración `004_turnos_rotativos.sql`: turnos rotativos A, B, C y D con horarios por día, rotación de 84 días (calendario de planta 2026), cambios puntuales (feriados) y cálculo del turno vigente.
- Alertas en vivo (WebSocket) con sonido, vibración y ventana sobre cualquier pantalla; se repiten según la prioridad hasta que se reconocen y escalan al supervisor si nadie responde. Push del navegador (Web Push con claves VAPID, `npm run vapid`).
- Atención del técnico: reconocer, aceptar, rechazar con motivo, derivar, pedir apoyo y sumarse, en camino, llegada con re-identificación (contraseña o PIN), diagnóstico, esperas con motivo, finalización con diagnóstico/causa/trabajo/repuestos/fotos/estado final, entrega a producción y confirmación de puesta en marcha por producción (cierra la solicitud y la detención).
- Permiso LOTO por trabajo según el flujo de la planta: el técnico comienza los bloqueos (prevención recibe la alerta en ese momento), prevención confirma que va en camino, el técnico declara candados y llaves en la caja departamental, prevención revisa en terreno y firma en SIGI con re-identificación; la firma inicia el trabajo y avisa a los ejecutores. Prevención puede pedir corrección. Al finalizar, el técnico declara el retiro de sus candados.
- **El trabajo no puede iniciar sin permiso LOTO firmado y vigente**: lo impide la API y un disparador de la base de datos.
- Pantallas: panel del técnico, acciones en el detalle de la solicitud, tiempos por fase y tramos, bandeja LOTO de prevención, notificaciones, calendario de turnos con técnicos de cada turno y cambios puntuales, PIN y push en Mi cuenta, política de alertas, repuestos, asignación de máquinas a nave/área por grupo.
- Estructura real de planta: Nave 1 (Hartmann 1, Keyes 2), Nave 2 (Hartmann 2, Hartmann 3, TPM 1, TPM 2), Módulo de conversión (Plancha 1, Plancha 2, Impresora, Impresora 2, Etiquetadora) y técnicos de turno A-D (editables).
- `npm run db:seed -- --estructura` actualiza una base existente con la estructura real, la rotación y los técnicos de turno.
- Recorrido en navegador `e2e/recorrido-etapa3.mjs` (18 pasos).

### Cambiado
- El administrador puede asignar a otras personas perfiles con permisos de seguridad (técnicos, prevencionistas), nunca a sí mismo.
- Los turnos A, B y C fijos de la semilla pasan a ser rotativos; se agrega el turno D.

### Corregido
- La semilla con `--planta` creaba a los técnicos antes que al administrador y dejaba la instalación sin usuario `admin`.
- Importación de `web-push` compatible con su versión ESM (el servidor no arrancaba con push).

## [0.2.0] Etapa 2 · Producción y NOTIFICAR FALLA · 2026-12-11

### Agregado
- Migración `002_produccion.sql`: tipos de detención configurables, registros de producción, detenciones (rango de tiempo), fallas inmutables, solicitudes de mantenimiento con 15 estados y sus transiciones, especialidades por solicitud, archivos con hash y códigos correlativos `FAL/SOL/DET-AAAA-NNNNNN`.
- Panel del operador con el botón NOTIFICAR FALLA, estado de cada máquina y cronómetros sincronizados con la hora del servidor.
- Registro de producción: inicio y cierre con contadores o volumen manual; el tiempo detenido se descuenta del tiempo efectivo sin contar dos veces detenciones superpuestas.
- NOTIFICAR FALLA: tipo, descripción, prioridad, estado de la máquina, fotografía opcional (JPEG/PNG/WebP verificados por contenido) y observaciones. Las fallas técnicas detienen la máquina y crean la solicitud de mantenimiento automáticamente; las operacionales las reanuda el operador.
- Pantalla de solicitudes (orden por prioridad y antigüedad, tiempo de espera) y detalle con línea de tiempo y fotografía.
- Ficha de máquina con historial de fallas, detenciones, registros de producción y tiempo detenido en 24 h, 7 y 30 días.
- Administración de tipos de detención (permiso nuevo `admin.tipos_detencion.gestionar`; catálogo de 34 permisos).
- Variables `DIR_ARCHIVOS` y `MAX_ARCHIVO_MB`.
- 21 pruebas automáticas nuevas (59 en total) y recorrido de etapa 2 en navegador (`e2e/recorrido-etapa2.mjs`, 11 pasos).

### Cambiado
- El administrador puede asignar a otras personas perfiles que incluyen permisos de seguridad (técnicos, supervisores, prevencionistas), pero nunca a sí mismo. Nadie puede cambiar sus propios perfiles ni permisos individuales. Un permiso de seguridad suelto sigue sujeto a la regla anti-escalada. Corrige que en la etapa 1 el administrador no podía crear técnicos.

## [0.1.0] Etapa 1 · Fundación · 2026-12-11

### Agregado
- Monorepo con API (Fastify + TypeScript), web (React + Vite) y paquete compartido de permisos y validaciones.
- Migración `001_fundacion.sql`: organización (planta, nave, área, departamento, puesto, especialidad, turno), máquinas, identidad y acceso (usuario, rol, permiso, alcances, responsabilidades, sesiones), bitácora `evento` y `auditoria`.
- Eventos con hora del servidor y auditoría antes/después por disparadores; ambas tablas de solo inserción.
- Prohibición de borrado físico en tablas maestras (se desactivan).
- Autenticación con sesiones en servidor, Argon2id, bloqueo por intentos fallidos, cambio obligatorio de contraseña temporal, cierre de sesión y revocación por dispositivo, protección CSRF y límite de intentos por minuto.
- Catálogo de 33 permisos (10 protegen funciones de la etapa 1) y los 11 perfiles iniciales de la sección 4.1; permisos individuales concedidos o denegados; protección contra escalada de privilegios y contra quedarse sin administrador.
- Alcance por planta, nave, área y turno: cada usuario ve solo sus máquinas.
- Panel de administración: usuarios, perfiles y permisos, plantas/naves/áreas, departamentos/puestos/especialidades, turnos (incluye cruce de medianoche), máquinas, responsabilidades y auditoría.
- Portal de inicio con acceso de personal de planta y acceso externo marcado como pendiente (etapa 6).
- Ficha de máquina con identificación, responsables, bitácora y cambios.
- Datos iniciales: Hartmann 2, Hartmann 3, TPM 1, TPM 2.
- 38 pruebas automáticas de API y recorrido de 15 pasos en navegador.
- Documentación de instalación, Dockerfile y docker-compose.
