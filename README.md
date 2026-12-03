# AutoQA

El ciclo de preparación y publicación Web con Claude City, sus controles de seguridad y el contrato del paquete aprobado están en [Seguridad de publicación](docs/RELEASE_SECURITY.md).

Desde el detalle de un proyecto, **Exportar grafo** descarga un JSON con requisitos, escenarios, rutas observadas y resultados guardados para abrirlos en **Grafo del equipo → Importar grafo de AutoQA** de Claude City. La exportación usa el acceso del proyecto y conserva hasta 64 registros de cada tipo. Las rutas se exportan como rutas relativas al sitio, sin host, consulta ni fragmento.

Claude City actualiza la sección **Contexto del proyecto** de las fichas de agentes a partir de los [requisitos del repositorio](docs/REQUIREMENTS.md) y de los cambios en sus módulos. La [configuración por área](.claude-city/context.json) indica qué requisitos usa cada equipo. Con el conector local abierto, las fichas se actualizan en segundo plano y se pueden incluir en la siguiente revisión de Versionado.

AutoQA registra aplicaciones web autorizadas y su configuración de QA. El registro —crear, consultar y editar— se maneja desde una interfaz en español o desde la API, y es la base sobre la que se construye el resto del producto. Lee [la visión del producto](docs/PRODUCT_VISION.md), [los requisitos](docs/REQUIREMENTS.md), [la arquitectura](docs/ARCHITECTURE.md), [el modelo de calidad](docs/QUALITY_MODEL.md), [el roadmap](docs/ROADMAP.md) y [la cobertura por perfil de automatizador](docs/COBERTURA_POR_PERFIL.md) para conocer el proyecto completo.

Sobre ese registro, el producto suma un bucle de calidad que se documenta en detalle en [Migraciones y pruebas automatizadas](#migraciones-y-pruebas-automatizadas): diagnóstico determinista de fallos (sin IA), detección de flakiness y cuarentena por escenario, y una **recomendación** de reparación que no se auto-ejecuta (la auto-reparación está apagada por defecto y solo corre con `AUTOQA_AUTO_RETRY=1`). La pestaña **Reportes** añade paneles de autoreparación, riesgo por módulo, deuda de accesibilidad (axe-core), métricas del propio loop, release gate por umbrales y export a CSV; se complementan con data-fixtures para provisionar datos de prueba contra el entorno autorizado (con guard anti-SSRF) y con snapshots semánticos de UI y baselines visuales de aprobación manual. Estos motores están implementados pero aún no se han medido sobre datos reales; para cuantificar su cobertura hay un harness de medición en `scripts/medicion/`.

## Arranque en Windows

Usa PowerShell, Node.js 22.13 o posterior y Docker Desktop. Desde la raíz del proyecto, con Docker Desktop iniciado:

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
docker compose up -d
docker compose ps
npm.cmd ci
npm.cmd run db:generate
npm.cmd run db:deploy
```

Espera a que PostgreSQL figure como `healthy` antes de aplicar las migraciones. Si ya tienes una instancia local de PostgreSQL, configura `DATABASE_URL` en `.env` y comienza desde `npm.cmd ci`. La aplicación requiere una base existente. Para verificar el esquema y compilar ambos espacios de trabajo:

```powershell
npx.cmd prisma validate
npm.cmd run build
```

El build incluye las migraciones. `npm.cmd run db:deploy` usa una conexión directa para Prisma CLI: prioriza `DIRECT_URL`, después `DATABASE_URL_UNPOOLED`; si solo existe una URL Neon con `-pooler`, deriva su endpoint directo conservando base, esquema y TLS. La aplicación conserva su `DATABASE_URL` original. En PostgreSQL local no necesitas otra variable. Los errores `P1002` de bloqueo se reintentan hasta tres veces; si persisten, el build falla. No se desactiva el bloqueo ni se omiten migraciones. Consulta [despliegue y diagnóstico P1002](docs/DEPLOY.md#conexión-directa-y-bloqueos-de-migraciones-p1002). Pruebas del script: `npm.cmd run test:deploy` (sin base de datos).

Abre dos terminales PowerShell en la raíz:

| Terminal | Comando |
| --- | --- |
| API | `npm.cmd run dev:api` |
| Web | `npm.cmd run dev:web` |

Abre [AutoQA](http://localhost:3000). La API escucha en `127.0.0.1:3001` y la interfaz en `127.0.0.1:3000`. Si cambias el puerto de la API, ajusta `PORT` en el `.env` de la raíz y ajusta `AUTOQA_INTERNAL_API_URL=http://127.0.0.1:<puerto>/api` en ese mismo archivo. Si cambias el origen de la web, ajusta `WEB_ORIGIN` en el `.env` de la raíz. Reinicia ambos servicios después de cambiar sus variables.

## Diseño del detalle de proyecto

Abre **Proyectos**, selecciona una aplicación con registro completo y entra en **Datos**. La vista usa dos columnas: entornos y alcance, documentos y roles a la izquierda; IPA y diagnóstico del registro a la derecha. En móvil las tarjetas se apilan. Los borradores conservan el formulario de registro.

La barra superior de la zona autenticada ocupa todo el ancho: logo a la izquierda, navegación central, organización y plan asignado a la derecha, y menú de cuenta con icono azul. El nombre y correo están dentro del menú. La organización se mantiene visible aunque coincida con el nombre del usuario; si no hay plan, no se muestra una insignia inventada. En móvil la navegación se abre con **Menú**.

En **Escenarios**, la lista permite buscar por título, ID, requisito o paso (atajo `Ctrl+K`), filtrar por etiquetas y presencia de resultados, seleccionar casos y abrir su detalle lateral. El listado muestra 10 escenarios por página de forma predeterminada y permite elegir 20 o 30 en los controles al final del listado. La búsqueda y los filtros se aplican al listado completo. Encima del listado, **Seleccionar visibles** actúa sobre la página actual y muestra el total seleccionado y la cantidad visible. **Nuevo escenario** abre el formulario de creación en un diálogo. **Editar escenario** abre el editor del caso seleccionado. El editor muestra pasos en lenguaje natural con palabras clave Gherkin como **Dado**, **Cuando** y **Entonces**. Al escribir, el editor sugiere pasos guardados en el proyecto. El campo aparece en naranja cuando no encuentra coincidencias y permite guardar el paso nuevo. Bajo la lista de pasos, **Asistente de acción ejecutable** construye visualmente una acción de la DSL Playwright (`verbo: objetivo | datos`, p. ej. `fill: #email | user@test.com`) eligiendo el verbo de un desplegable y rellenando objetivo y dato; la cadena resultante se copia para usarla en la automatización sin memorizar la sintaxis. El vocabulario del asistente se mantiene sincronizado con el generador (verificado en `step-dsl.test.cjs`). Los pasos modificados se pueden volver a automatizar desde **Automatización**. La papelera del detalle pide dos confirmaciones antes de borrar ese escenario y sus ejecuciones y resultados. **Eliminar escenarios** borra los casos marcados, incluidos los de otras páginas, tras confirmar la selección. Detén las ejecuciones en cola o en curso de esos casos antes de borrarlos. **Exportar set** ofrece CSV, JSON, PDF, Excel y Feature (`.feature`) para los escenarios seleccionados o para todos cuando no hay selección. Las palabras clave Gherkin se infieren de los pasos y deben revisarse. **Ejecutar suite** conserva la selección inicial y muestra casillas por tipo de prueba: Funcional web, Mobile emulado, Compatibilidad, Disponibilidad, Performance y UX. Performance reúne Lighthouse y carga. Abre un grupo para ajustar casos individuales del proyecto. La confirmación envía los casos marcados con el modo autorizado del entorno; presenta cada respuesta y respeta rechazos de autorización, plan y cuota del backend. El diálogo muestra **Procesando** hasta que termina el último escenario. Al alcanzar el límite simultáneo, los casos restantes esperan turno y se envían al liberarse cupo mientras la página del proyecto sigue abierta. **Cerrar** oculta el seguimiento y **Ver suite** lo vuelve a abrir. **Ver reporte** se habilita al finalizar y abre la pestaña **Reportes** del proyecto. Muestra el resultado registrado de cada caso al finalizar y los rechazos del plan o de cuota al recibirlos. La generación con IA continúa disponible en el desplegable inferior.

Para superar el IPA, vincula los criterios de aceptación a su historia o requisito y asocia los escenarios activos. El IPA queda bloqueado por debajo de 70 cuando falta esa trazabilidad. Los agentes de generación guardan únicamente casos asociados a requisitos confirmados con criterios, incluidas las pruebas de Calidad. Los vínculos de Calidad se almacenan con la migración `20261123140000_quality_requirement_links`.

**Generar casos de prueba** muestra primero los tipos marcados en **Aplica a** en los documentos de **Datos**. Confirma la selección para generar esos tipos. Si falta una selección o el plan no admite algún tipo marcado, la generación queda pendiente. La generación guarda `@regresion` en los nuevos escenarios web o móviles que el agente identifica para volver a comprobar un comportamiento existente después de cambios. Los casos de compatibilidad heredan las etiquetas del escenario base y aparecen con `@compatibilidad`. El filtro de Escenarios muestra las etiquetas presentes en los casos.

En **Escenarios**, la lista incluye monitores, auditorías Lighthouse, pruebas de carga y auditorías UX vinculados a un requisito del mismo proyecto, con pasos en español, resultado esperado, estado y etiquetas `@disponibilidad`, `@performance` o `@ux`. Sus tarjetas muestran la configuración y enlazan a los resultados en **Reportes**. **Automatización** también muestra estas pruebas y admite filtrarlas por Calidad o por etiqueta. «Generar seleccionados» admite una selección mixta. Prepara Playwright para Funcional web, Mobile emulado y Compatibilidad. Las filas de Calidad ofrecen un archivo descargable por prueba: comprobación HTTP con Node.js para Disponibilidad, script de Lighthouse o k6 para Performance, y captura más prompt de análisis Nielsen y WCAG con Playwright para UX. Cada tipo tiene un agente de automatización. Playwright, Disponibilidad, Lighthouse, k6 y UX preparan sus archivos en paralelo por tipo y procesan en orden los casos de cada grupo. Disponibilidad, Lighthouse y k6 usan la configuración autorizada. UX usa la IA del proyecto para priorizar comprobaciones de una lista permitida y aplica un conjunto base cuando la IA no está disponible. Valida la sintaxis y guarda el archivo preparado o el motivo por el que requiere revisión. AutoQA realiza la evaluación asistida por IA al ejecutar la auditoría UX. Aplica también la migración `20261123130000_quality_automation_agents` para almacenar archivos y motivos de revisión. Cuando la URL contiene parámetros, el script los lee de `AUTOQA_TARGET_QUERY` al ejecutarlo. Aplica la migración `20261123120000_quality_automation` para guardar el estado de generación. Generar código no inicia ejecuciones. Marca las pruebas desde **Escenarios** o **Automatización** y ajusta la selección en **Ejecutar suite**. La selección puede combinar pruebas de navegador, Disponibilidad, Lighthouse, Carga y UX. Para una prueba de calidad marcada, abre **Configuración de las pruebas de calidad** y pulsa **Editar configuración**. Puedes cambiar el entorno autorizado y la URL. Disponibilidad permite elegir GET o HEAD, definir los códigos HTTP aceptados y ajustar el intervalo, el tiempo máximo y el estado del monitor. Aplica la migración `20261123150000_monitor_http_check` y actualiza Explorer al desplegar estos campos. Las pruebas de carga permiten ajustar sus etapas. **Guardar configuración** aplica los cambios a la prueba y actualiza su automatización para esta suite y las próximas. La ejecución comienza al confirmar la suite. El entorno elegido en el diálogo se aplica a las pruebas de navegador. Cada prueba de calidad usa su entorno y destino guardados. La corrida muestra en una lista el estado de todas las pruebas marcadas. Actualiza también Explorer al desplegar este cambio.

Al ejecutar una suite, AutoQA usa el motor de cada variante de compatibilidad y lo registra en Reportes. La ficha individual propone ese motor. El plan determina qué navegadores pueden ejecutarse.

Los escenarios generados para Playwright incluyen al menos una aserción ejecutable. El caso base de compatibilidad verifica que la página responda con HTTP 2xx. **Generar casos de prueba** también guarda como `@manual` las comprobaciones web o móviles que el agente fundamenta en el análisis y que requieren intervención humana. Usa los requisitos del análisis vigente cuando están disponibles. El caso queda visible en Escenarios con instrucciones en español y resultado esperado. La etiqueta permite filtrar esos casos y los excluye de Playwright.

**Permitir cambios con datos de prueba** está disponible al registrar o editar un entorno de Desarrollo, QA o Preproducción. Actívalo y confirma la autorización de ese entorno para ejecutar flujos que crean registros u órdenes de prueba. En el diálogo **Ejecutar suite**, **Configurar cambios con datos de prueba** abre la configuración del entorno seleccionado y permite volver a la misma suite al guardar. El runner valida el permiso confirmado al encolar y las rutas autorizadas. En Producción, las pruebas usan solo lectura.

Datos y Escenarios comparten el mismo contenedor, márgenes, tipografía y cabecera sobre el fondo marfil. Cambiar de pestaña conserva la alineación del nombre y del contenido; solamente cambian las acciones y la información de la sección.

En **Automatización**, busca por título, ID, paso o archivo y filtra por etiquetas y estado del código. Usa los controles al final del listado para mostrar 10, 20 o 30 escenarios por página. **Seleccionar visibles** actúa sobre la página actual y conserva los casos marcados en otras páginas o fuera del filtro. Sobre la lista se muestra el avance de la suite iniciada en la página, con pruebas finalizadas, en ejecución, en cola, pendientes de envío y sin resultado confirmado. Sin una suite en seguimiento, se muestra la actividad del proyecto. Si las pruebas esperan al runner durante un minuto o más, se indica la antigüedad de la primera en cola. **Detener ejecución** cancela los casos en cola y solicita detener las pruebas activas. Las pruebas activas aparecen como deteniéndose hasta que el runner registra la cancelación. Al entrar o recargar, la lista usa el estado guardado de cada escenario. En el bloque superior **Generar código Playwright**, **Generar seleccionados** pide al agente de IA convertir los pasos y resultados esperados en acciones de Playwright. El botón se deshabilita cuando todos los escenarios marcados tienen código guardado. AutoQA conserva las acciones completas y usa esa versión al encolar la prueba. Si el agente deja un caso pendiente, su fila indica que requiere revisión. El despliegue aplica la migración de automatización de escenarios antes de iniciar la API y el Explorer. Los indicadores distinguen pendiente, generando, generado, revisión y error. Automatización indica el nombre y el motivo de cada prueba de calidad seleccionada con código guardado que queda fuera de la suite. **Ejecutar suite** abre la confirmación existente para los seleccionados sin pendientes detectados, en un proyecto completo y con un entorno autorizado. El backend mantiene sus controles de pertenencia, plan, cuota y alcance. La cabecera y el ancho se comparten con Datos y Escenarios.

Playwright separa los datos de formulario escritos en el paso con ` | ` y los pasa como argumentos. Los casos guardados importan `autoqa-steps.ts`, que define cada acción con el mismo selector o destino una sola vez por proyecto. En la vista de código del escenario puedes consultar y copiar el módulo compartido. Calidad cuenta los pasos repetidos pendientes de automatizar y los que ya se comparten.

En **Reportes**, la vista inicial muestra el último estado de cada escenario. Al volver a ejecutarlo se actualizan su fila y los contadores. Desde el selector puedes consultar el historial o abrir una ejecución específica. Filtra por estado, tipo de prueba, flujo o error y cambia entre tabla, cronología y matriz. La tabla y el filtro de etiquetas muestran los tipos de prueba y los flujos básico y alterno. Usa **Anterior** y **Siguiente** para recorrer los resultados en páginas de 10, 20 o 30. Al cambiar los filtros, el reporte vuelve a la primera página. Las pruebas en cola o en curso muestran su progreso. Cuando se confirma una cancelación, la ejecución desaparece del historial y se excluye de las exportaciones. Reportes excluye las ejecuciones de escenarios archivados anteriormente. La vista **Todas** reúne los escenarios y los resultados de calidad. **Evidencias** abre las capturas por paso, el video y la descarga de la traza que haya guardado cada ejecución. Al abrir la evidencia de una prueba fallida o bloqueada aparece el error registrado. Si el rol y el plan lo permiten, el agente de fallos analiza ese resultado y muestra una descripción y una posible solución. Si Explorer identifica un único elemento dentro de un iframe en un escenario Playwright automatizado, **Aplicar solución** guarda el ajuste de ese paso en el código vigente. Vuelve a ejecutar el escenario para comprobar la corrección. El diagnóstico de marcos requiere actualizar Explorer y ejecutar el escenario con esa versión. Para casos manuales, **Adjuntar evidencia** abre un formulario con el estado, las notas y la selección y vista previa de imágenes. Las evidencias guardadas se consultan desde **Evidencias**. Los resultados de calidad se muestran en una tabla. **Monitoreo** abre el historial de cada comprobación de Disponibilidad con sus códigos HTTP y latencias. El detalle de los demás tipos incluye el informe de rendimiento, el resumen de carga y los hallazgos y la captura de UX cuando están disponibles. **Exportar resultados** genera JUnit XML o JSON de las ejecuciones finalizadas visibles una vez que el proyecto queda sin pruebas en cola ni en curso. Para lanzar otra ejecución, usa **Ejecutar suite** desde Escenarios o Automatización. La vista de escenarios también muestra los resultados manuales registrados. La tasa de éxito usa resultados registrados y muestra su denominador; los tiempos ausentes se distinguen de cero. Flakiness, reintentos y cobertura de aserciones muestran «No disponible» si no hay medición. El historial está limitado a las últimas 100 ejecuciones devueltas por la API. Puedes comprobar la vista y sus exportaciones con `npm.cmd run test:project-detail`.

En **Historial**, **Versiones finalizadas** muestra un estado vacío y **Logs** presenta la fecha de creación y, cuando es posterior, la última actualización del proyecto. **Exportar especificación** descarga un resumen JSON de alcance y permisos.

**Modificar**, **Adjuntar nuevo documento o especificación** y **Editar roles y permisos** abren las secciones del formulario existente. El selector permite consultar cada entorno sin cambiar su autorización. **Automatizar con IA** abre la pestaña de automatización y requiere las acciones y controles existentes para generar o ejecutar pruebas.

En **Calidad**, las tarjetas IPA e ICSP muestran los índices calculados por la API, sus dimensiones, brechas, estados documentales e históricos disponibles. La cabecera conserva el ancho, tamaño y fondo de las demás pestañas. Sin resultados de ejecución, ICSP muestra «Sin resultados de ejecución» y no atribuye salud al producto; las dimensiones sin denominador indican «Sin datos». El ICSP incluye las pruebas de Disponibilidad, Lighthouse, carga k6 y UX vinculadas a requisitos. Usa el último resultado registrado de cada prueba de calidad. Una medición aporta trazabilidad y el cálculo de estabilidad usa los resultados aprobados y fallidos. «Requisitos por cubrir» indica que falta asociar una prueba. La vista **Reportes → Calidad** reúne las comprobaciones de Disponibilidad, las métricas de Lighthouse y k6 y los hallazgos de UX. Incluye informes descargables y el historial de cada monitor, con hasta 100 registros recientes por tipo. Las pantallas de Calidad, Escenarios y Automatización enlazan al reporte y conservan las opciones de configuración. Los errores y restricciones de plan se presentan por sección. **Actualizar evaluación** consulta datos, **Exportar informe** descarga el JSON del endpoint existente o abre la impresión del navegador para guardar PDF. **Configurar auditoría** abre el flujo existente con sus controles de autorización; consultar esta pestaña no inicia escaneos ni pruebas.

**Salud del código** se abre desde el menú de la única cuenta configurada con `AUTOQA_CODE_HEALTH_OWNER_EMAIL`. Muestra las alertas de CodeQL y Dependabot, incluidos errores, avisos y notas de código. CodeQL usa la severidad de seguridad cuando GitHub la incluye. El detalle de CI indica cuántas de las últimas 20 ejecuciones se evaluaron y enlaza a la última fallida. La tasa usa ejecuciones completadas con resultado de éxito, fallo, tiempo agotado o fallo de inicio. El CI genera los tipos de ruta de Next.js antes de verificar TypeScript y migra una instancia PostgreSQL temporal. Sobre ella, `npm.cmd run test:ci` compila API, Explorer y Web una vez y ejecuta en secuencia todos los ficheros `*.test.cjs` y `*.test.mjs` de `apps/*/test` y `scripts/`, localizados por patrón: una prueba nueva entra en el CI sin tocar el workflow. Las suites `*.e2e.cjs` quedan fuera de ese patrón porque necesitan navegador: el job instala Chrome y ejecuta `project-detail.e2e.cjs` en un paso posterior, y si falla deja las capturas como artefacto durante siete días. `commercial.e2e.cjs` sigue ejecutándose solo en local con `npm.cmd run test:commerce:e2e`, mientras se diagnostica por qué falla en el runner. Sin navegador pero con servidor está `apps/web/test/commerce-origin.test.cjs`, que levanta Next para comprobar por HTTP que los handlers de `/api/commerce/members` rechazan con 403 las solicitudes de otro origen, y por eso `test:ci` compila también Web. Los scripts `test:*` por área siguen disponibles para correr una parte en local.

Las actualizaciones de seguridad de las dependencias forman parte de `package-lock.json`. El estado de cada alerta se verifica en GitHub después del análisis de la rama principal. Las nuevas auditorías UX guardan sus hallazgos en PostgreSQL. Las capturas siguen disponibles en Reportes y los informes anteriores se leen desde su almacenamiento original. Aplica la migración `20261124020000_ux_report_details` antes de actualizar Explorer.

En **Calidad → Validación de la automatización**, elige un entorno de pruebas autorizado y los escenarios con código Playwright guardado. **Validar en GitHub Actions** vincula la versión de cada escenario a una ejecución de CI. Explorer comprueba la sintaxis y ejecuta los escenarios con los controles del entorno. La tarjeta calcula la salud del código generado como el porcentaje de automatizaciones revisadas que pasan las reglas de AutoQA sin hallazgos. Incluye Playwright, Disponibilidad, Lighthouse, k6 y UX, y muestra las automatizaciones pendientes de revisión. GitHub Actions muestra aparte la última validación finalizada de Playwright para las versiones actuales. Los casos y sus versiones quedan en el historial y las evidencias detalladas en **Reportes**. La puesta en marcha está en [Despliegue](docs/DEPLOY.md).

Para comprobar la interfaz en Windows, con Node.js y Google Chrome instalados:

```powershell
npm.cmd run test:project-detail
```

Esta prueba compila solamente la web, inicia servidores temporales en loopback con una API simulada y verifica escritorio/móvil, teclado, exportación, documentos, edición y estados de error. No necesita PostgreSQL ni ejecuta migraciones. No comprueba persistencia ni motores IA. Guarda capturas en `%TEMP%\autoqa-project-detail-preview`; configura `AUTOQA_UI_SCREENSHOT_DIR` para elegir otra carpeta. Consulta [el alcance técnico de la vista](docs/PROJECT_DETAIL_UI.md).

Para revisar el nuevo diseño manualmente: abre `/projects/<id>#escenarios`, cambia un filtro, selecciona un caso y consulta el detalle; exporta y revisa el `.feature`; crea o edita un escenario sintético y recarga. El botón de ejecución abre una confirmación: cancelar no envía trabajos. Verificar una ejecución real requiere la API, la base y el worker configurados; la suite de interfaz no los sustituye.

## Página comercial, cuentas y suscripciones

La portada presenta un ejemplo de análisis documental con su fuente, los pasos de preparación y una comparativa de planes. La evaluación local permite verificar correo mediante Mailpit o un proveedor SMTP, activar una suscripción simulada y abrir proyectos de una organización. Para activar el flujo, repetir sus pruebas o consultar los requisitos de producción, usa [la guía comercial](docs/COMMERCIAL.md).

Los tres planes propuestos son Starter ($99.000 COP/mes), Pro ($299.000 COP/mes) y Business ($899.000 COP/mes). Aplica las migraciones para actualizar el catálogo de PostgreSQL y abre [la comparativa](http://localhost:3000/#precios). En **Facturación**, consulta los minutos de navegador usados y reservados y el límite mensual de tu organización. Enterprise muestra **Sin límite** cuando su catálogo define el uso de navegador como ilimitado. La portada indica qué capacidades están operativas y cuáles estarán disponibles próximamente. La cuota mensual de performance queda en cero hasta validar el valor y los controles de ejecución.

## Verificación de correo en Windows

Inicia Mailpit con Docker Desktop desde la raíz del proyecto.

```powershell
docker compose up -d mailpit
```

Para levantar también la base de datos, ejecuta `docker compose up -d postgres mailpit`. Configura el `.env` existente y reinicia la API.

```dotenv
AUTOQA_MAIL_MODE=mailpit
AUTOQA_SMTP_HOST=127.0.0.1
AUTOQA_SMTP_PORT=1025
AUTOQA_MAIL_FROM=no-reply@autoqa.local
AUTOQA_ACCOUNT_ORIGIN=http://localhost:3000
```

Si NestJS se ejecuta en un contenedor de la misma red que Mailpit, usa `AUTOQA_SMTP_HOST=mailpit`. El origen de cuenta siempre es la URL que abre el navegador.

Registra una cuenta de prueba o usa **Reenviar verificación** desde **Iniciar sesión** si la cuenta ya existe. Abre el mensaje en Mailpit, pulsa el enlace, confirma la verificación e inicia sesión. Los enlaces de verificación vencen a las 24 horas, se consumen una sola vez y un reenvío exitoso reemplaza al enlace anterior. Si el servicio SMTP rechaza un registro, la cuenta queda pendiente y puede volver a solicitar el mensaje. [Buzón de Mailpit](http://localhost:8025)

También puedes usar el binario oficial de Mailpit para Windows. Desde su carpeta ejecuta este comando, mantén Mailpit activo y arranca AutoQA normalmente. [Instalación de Mailpit](https://mailpit.axllent.org/docs/install/)

```powershell
.\mailpit.exe --listen 127.0.0.1:8025 --smtp 127.0.0.1:1025 --database mailpit.db --allowed-hosts localhost,127.0.0.1
```

Para producción configura `AUTOQA_DEPLOYMENT=hosted`, `AUTOQA_MAIL_MODE=smtp` y un `AUTOQA_ACCOUNT_ORIGIN` HTTPS. Indica el servidor, puerto, remitente verificado y credenciales del proveedor con `AUTOQA_SMTP_HOST`, `AUTOQA_SMTP_PORT`, `AUTOQA_MAIL_FROM`, `AUTOQA_SMTP_USER` y `AUTOQA_SMTP_PASS`. El puerto 587 usa STARTTLS obligatorio. El 465 usa TLS desde la conexión. Para otros puertos puedes configurar `AUTOQA_SMTP_SECURE` según el proveedor. Mantén las credenciales en la configuración privada del servidor. [Opciones SMTP](https://nodemailer.com/smtp)

Con Mailpit y una base de pruebas migrada en `AUTOQA_TEST_DATABASE_URL`, puedes repetir la validación. El job `unit-tests` del CI levanta ambos servicios, así que esta suite corre también en cada push y pull request a `main`.

```powershell
npm.cmd run test:commerce
npm.cmd run test:commerce:e2e
```

## Verificar el registro en la web

1. Abre **Registrar aplicación** desde **Resumen** o **Proyectos** para entrar al mismo asistente. Pulsa **Siguiente**, escribe el nombre y elige **Guardar borrador**. Vuelve a **Proyectos**, abre el registro y comprueba que aparecen el estado y los campos pendientes. Pulsa **Completar registro** para comprobar que se bloquea mientras falten requisitos.
2. Declara un propietario, añade un entorno QA e introduce `https://qa.example.com/catalogo`. Selecciona **Privada**. Declara `qa.example.com` como dominio permitido, `qa.example.com/catalogo` como ruta permitida y `qa.example.com/catalogo/pagos` como exclusión. Agrega una acción prohibida y confirma la autorización después de definir el alcance. **Solo lectura** viene activado.
3. Añade un rol **Lector** con el permiso esperado **Catálogo / Ver / Permitido**. Puedes agregar otro permiso **Catálogo / Borrar / Denegado** y una referencia sintética `vault:qa/lector`. El registro admite modos **Pública**, **Privada** y **SSO**. Los dos últimos requieren roles con su matriz de permisos.
4. Agrega otro entorno con su URL, dominio, ruta y autorización. Declara módulos prioritarios y, si aplica, datos sintéticos, semillas, limpieza, integraciones, navegador, frecuencia, límites y preferencias de notificación.
5. Guarda con **Completar registro** y vuelve a abrirlo desde **Proyectos**. Verifica que se recuperan todos los entornos, prioridades, restricciones y permisos. Cambia una parte del alcance y comprueba que la interfaz desmarca la autorización de ese entorno. Prueba a excluir la URL base y a completar el registro para ver el rechazo. Puedes guardar los cambios como borrador y retomarlos después.

`READY` indica que se completaron los datos obligatorios del registro. La fase guarda declaraciones de autorización, políticas y preferencias. La verificación del titular de la aplicación, la bóveda, la navegación, la ejecución y las notificaciones pertenecen a fases posteriores. Ejecuta esta entrega localmente y usa datos sintéticos. Mantén fuera del formulario y del API las contraseñas, tokens y datos personales.


## Documentación y requisitos

En **Datos → Historias de usuario y Documentos asociados**, **General** ofrece un selector para subir archivos. Al subir un archivo, AutoQA lo convierte a Markdown para una revisión inicial local y marca en **Aplica a** los tipos de prueba que encuentra en su contenido. Cada archivo aparece una sola vez, con todos sus tipos visibles en **Aplica a**. Si el documento usa sugerencias automáticas, **Actualizar sugerencias** permite volver a evaluarlo sin subir otra versión. Para modificar esas casillas en un documento validado, retira primero la validación. La asignación manual se conserva al subir otra versión. El formulario de registro también admite seleccionar o arrastrar archivos. La tarjeta de IPA en Datos se actualiza al cambiar la documentación y muestra los datos disponibles y pendientes. Consulta [la guía documental](docs/DOCUMENTS.md) para configurar la clave local en Windows, probar cada ruta y entender los formatos y límites.

## Pruebas de carga de API

En la pantalla **Carga controlada**, usa **Importar colección de Postman** para leer un JSON v2.0 o v2.1 en el navegador. Selecciona un endpoint GET para completar la URL con el entorno autorizado y revisa el perfil antes de encolar. Puedes escribir la URL manualmente. La importación usa la ruta de cada solicitud y omite sus credenciales, scripts y valores de consulta. Las solicitudes que declaran autenticación, métodos distintos de GET o rutas por completar se informan en la vista previa.

## API de onboarding

| Método | Ruta | Comportamiento |
| --- | --- | --- |
| GET | `/api/projects` | Lista proyectos con sus entornos. |
| GET | `/api/projects/:id` | Devuelve la configuración y los requisitos pendientes. Responde `404` para un UUID inexistente. |
| POST | `/api/projects` | Crea un borrador por defecto. Con `status: "READY"` valida que el registro esté completo antes de crearlo. |
| PUT | `/api/projects/:id` | Guarda la configuración completa del proyecto. Exige la revisión actual y devuelve `409` ante una revisión obsoleta o un proyecto archivado. |
| DELETE | `/api/projects/:id` | Elimina el proyecto autorizado y sus datos de forma definitiva. Borra primero las ejecuciones y sus resultados en la misma transacción para permitir el borrado de los escenarios y su automatización. |

Prueba las cuatro rutas desde PowerShell:

```powershell
$api = 'http://127.0.0.1:3001/api/projects'
$draft = Invoke-RestMethod -Uri $api -Method Post -ContentType 'application/json' `
  -Body (@{ name = 'Portal de prueba' } | ConvertTo-Json)

$config = @{
  revision = $draft.revision
  status = 'READY'
  name = $draft.name
  ownerLabel = 'Equipo QA'
  priorityModules = @('Catálogo')
  environments = @(@{
    type = 'QA'
    baseUrl = 'https://qa.example.com/catalogo'
    accessMode = 'PRIVATE'
    authorizationConfirmed = $true
    readOnly = $true
    allowedHosts = @('qa.example.com')
    allowedPaths = @(@{ host = 'qa.example.com'; path = '/catalogo' })
    excludedPaths = @(@{ host = 'qa.example.com'; path = '/catalogo/pagos' })
    prohibitedActions = @('Comprar', 'Borrar')
    testData = @{
      syntheticData = 'Catálogo ficticio'
      seeds = 'Carga inicial de QA'
      cleanupStrategy = 'Restaurar datos semilla'
      integrations = @('Pasarela simulada')
    }
  })
  roles = @(@{
    name = 'Lector'
    secretReference = 'vault:qa/lector'
    permissions = @(
      @{ resource = 'Catálogo'; action = 'Ver'; allowed = $true }
      @{ resource = 'Catálogo'; action = 'Borrar'; allowed = $false }
    )
  })
  executionSettings = @{
    browser = 'CHROMIUM'
    frequency = 'Semanal'
    maxPages = 10
    maxDurationSeconds = 30
    maxConcurrency = 1
    requestsPerMinute = 20
    notifications = 'Equipo QA'
  }
}
$projectUri = "$api/$($draft.id)"
Invoke-RestMethod -Uri $projectUri -Method Put -ContentType 'application/json' `
  -Body ($config | ConvertTo-Json -Depth 10)
Invoke-RestMethod -Uri $projectUri | ConvertTo-Json -Depth 10
Invoke-RestMethod -Uri $api
```

El `PUT` sustituye la configuración de onboarding en una sola escritura. Envía los ID de los entornos existentes para conservarlos. Los entornos omitidos se quitan, los que llegan sin ID se crean y los roles conservan su identidad mientras mantienen el nombre. Envía `authorizationConfirmed: true` por entorno cuando confirmes la autorización para la configuración enviada. Si cambia la URL, el acceso o las restricciones, esa confirmación registra una fecha nueva. El formato básico anterior con `baseUrl`, `environment`, `authorizationConfirmed` y `readOnly` sigue disponible para crear borradores.

La API valida el propietario declarado, el tipo y modo de acceso, HTTPS, la confirmación y el alcance explícito por entorno para `READY`. Las rutas se aplican por dominio exacto y prefijo de segmentos. Por ejemplo, `/catalogo` incluye `/catalogo/producto`, mientras que `/catalogos` requiere su propia regla. La ruta `/` abarca todo el dominio cuando se declara explícitamente. Las exclusiones tienen prioridad. Usa dominios sin IP ni comodines y rutas absolutas sin codificación porcentual ni segmentos ambiguos. Las URLs base deben omitir credenciales, consultas, fragmentos y puertos personalizados. La API limita cada cuerpo JSON a 100 KiB.

## Migraciones y pruebas automatizadas

> **Experimentos de medición de capacidad.** Para medir con números (no opinión) qué trabajo de automatización cubre el producto, ver [docs/EXPERIMENTS_MEDICION.md](docs/EXPERIMENTS_MEDICION.md). El harness vive en `scripts/medicion/` y corre **offline, sin base de datos**: `npm.cmd run test:medicion` (smoke test). Los experimentos sin argumentos leen fixtures incluidos: `npm.cmd run medicion:diagnostico | medicion:flakiness | medicion:reparacion`. Los dos de generación miden solo la calidad estática del código emitido (lint, sin ejecutar Playwright ni evaluar el criterio de la IA): `npm.cmd run medicion:generacion -- <carpeta-con-specs>` y `npm.cmd run medicion:emision -- <carpeta-de-salida>`. Ninguno de estos motores se ha medido todavía sobre datos reales; los números dependen del dataset que les pases.

La migración inicial reproduce el esquema base con los enums válidos. La migración de onboarding agrega configuración, permisos y autorización por entorno. Conserva los datos existentes, copia la autorización histórica a su único entorno cuando corresponde y vuelve a borrador los registros previos con estado `READY` para que completen el alcance. Si Prisma reporta `P3005` en una base creada manualmente, compara su esquema con [la migración inicial](prisma/migrations/20261114000000_init/migration.sql). Solo si coinciden, registra esa migración con `npx.cmd prisma migrate resolve --applied 20261114000000_init` antes de aplicar las pendientes.

En una terminal de pruebas independiente, crea una base separada y aplica las migraciones. El comando `createdb` es necesario una vez:

```powershell
docker compose exec -T postgres createdb -U autoqa autoqa_test
$env:AUTOQA_TEST_DATABASE_URL = 'postgresql://autoqa:autoqa_local_only@127.0.0.1:5432/autoqa_test?schema=public'
$env:DATABASE_URL = $env:AUTOQA_TEST_DATABASE_URL
npm.cmd run db:deploy
npm.cmd run test:onboarding
```

La suite inicia NestJS en un puerto local, usa Prisma y PostgreSQL reales y elimina los proyectos sintéticos que crea. Cubre persistencia, estados, autorización, alcance, roles, restricciones y ediciones concurrentes. Para inspeccionar la base de desarrollo, abre otra terminal en la raíz y ejecuta `npx.cmd prisma studio`.

### Diagnóstico determinista de fallos

Al cerrar un `TestResult` con estado `FAILED` o `BLOCKED`, Explorer clasifica la causa en `product`, `test`, `environment`, `data`, `infra` o `unknown`, con una confianza entre 0 y 1 y la lista de señales que la respaldan. El resultado se guarda en `TestResult.diagnosis` (JSON) junto a la evidencia. El motor es determinista, no llama a IA y convive con la explicación en lenguaje natural que genera el agente de fallos. Para probarlo sin base de datos ejecuta `npm.cmd run test:failure-diagnosis`. La migración `20261201000000_test_result_diagnosis` agrega la columna sin tocar datos históricos; los resultados anteriores quedan con `diagnosis = NULL` hasta que vuelvan a ejecutarse.

### Flakiness y cuarentena por escenario

Tras cada `TestResult`, Explorer recalcula el agregado `ScenarioFlakiness` con las últimas 20 ejecuciones del escenario. Los fallos clasificados como `environment` o `infra` se excluyen: no son ruido del caso. El estado puede ser `ACTIVE`, `QUARANTINED` (score ≥ 0.3) o `RECOVERING`. Un escenario en `QUARANTINED` entra en `RECOVERING` tras tres pases consecutivos y vuelve a `ACTIVE` tras cinco más con score < 0.15. El motor es puro y se prueba sin base de datos con `npm.cmd run test:flakiness`. La migración `20261201010000_scenario_flakiness` crea la tabla; la cuarentena hoy solo se expone (no bloquea aún al runner, eso llegará en una entrega posterior).

### Filtro, aviso y bloqueo de cuarentena

Encima de la lista de **Escenarios** aparece un filtro por inestabilidad cuando el proyecto tiene escenarios en cuarentena o en recuperación. En el diálogo **Ejecutar suite**, si la selección incluye escenarios en cuarentena, se muestra un aviso con los primeros cinco títulos y un checkbox **Incluir escenarios en cuarentena** (opt-in). Sin ese checkbox la API responde `409` para los escenarios en cuarentena y continúa con el resto de la suite. `POST /scenarios/:id/runs` acepta `allowQuarantined: true` para saltarse el bloqueo desde clientes propios. El reintento manual desde el modal de evidencia (`retry-with-repair`) usa automáticamente `allowQuarantined=true` porque es intencional.

### Reintento desde el modal de evidencia

En **Reportes**, el modal de evidencia de una ejecución fallida ofrece el botón "Reintentar con estrategia" cuando `diagnosis.repair.strategy` es una de las ejecutables por el runner (`retry-with-longer-timeout`, `retry-with-backoff`, `retry-once-fresh-worker`, `dismiss-dialogs-and-retry`). El botón llama `POST /api/projects/:id/runs/:runId/results/:resultId/retry-with-repair`, que valida la estrategia con `isStrategyAutomatable` y encola un nuevo `TestRun` para el mismo escenario y entorno con `autoRepair=true`. El Explorer lee ese flag al reclamar el run y activa `AUTOQA_AUTO_RETRY=1` solo para ese run, sin tocar el flag global del worker. La migración `20261201030000_test_run_auto_repair` agrega la columna.

### Recomendación de reparación y reintento automático

A partir del diagnóstico, Explorer guarda una estrategia de reparación en `TestResult.diagnosis.repair`: `retry-with-longer-timeout` para selectores que no aparecieron a tiempo, `dismiss-dialogs-and-retry` cuando la página se cerró por un diálogo, `retry-with-backoff` para caídas de entorno, `retry-once-fresh-worker` para `worker-crashed`, `regenerate-data` para duplicados o datos faltantes, `open-bug` para aserciones de producto y `manual-review` cuando la confianza es baja. Cada recomendación trae `maxRetries`, `backoffMs`, `executor` (`runner`/`data-factory`/`human`) y un `rationale` explicable.

Con `AUTOQA_AUTO_RETRY=1` en el entorno del Explorer, el runner ejecuta un segundo intento cuando la estrategia es `retry-with-longer-timeout`, `retry-with-backoff`, `retry-once-fresh-worker` o `dismiss-dialogs-and-retry`. El runner traduce la estrategia a variables que el spec y el config ya saben leer: `AUTOQA_EXTRA_TIMEOUT_MS` amplía el timeout global y `AUTOQA_DISMISS_DIALOGS=1` registra un `page.on('dialog', d => d.dismiss())` en el `beforeEach`. El historial de intentos queda en `diagnosis.repair.attempts` (categoría, confianza, estrategia y error de cada intento). Sin el flag, la recomendación sigue publicándose pero no se ejecuta. Para probarlo sin base de datos: `npm.cmd run test:repair-registry`.

### PR impact para CI

`POST /api/projects/:id/report/pr-impact` acepta un body con módulos explícitos y/o el diff del PR, y responde con los escenarios activos que deberían correrse como gate. Un escenario entra en la lista si (a) su `caseCode` coincide con un módulo del input (`module-match`) o (b) su último snapshot semántico marcó pasos afectados por un cambio de UI (`semantic-diff`). Soporta hasta 200 módulos, 200 paths y 200 patrones por llamada; los valores se recortan y normalizan en servidor. Ejemplo de uso desde un workflow:

```powershell
$body = @{
  modules = @('ACC')
  changedPaths = @('src/modules/acc/service.ts', 'docs/readme.md')
  modulePathPatterns = @(@{ code = 'ACC'; prefix = 'src/modules/acc' })
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Uri "http://127.0.0.1:3001/api/projects/$id/report/pr-impact" -Method Post `
  -ContentType 'application/json' -Body $body
```

El CI toma el `scenarios[].scenarioId` y lo encola vía `POST /scenarios/:id/runs`. Para probar el agregador sin base: `npm.cmd run test:pr-impact`.

### Fábrica de datos de prueba

Cada proyecto puede declarar `DataFixture` que describen cómo regenerar datos antes de un escenario: una secuencia de llamadas HTTP (`GET`/`POST`/`PUT`/`DELETE`/`PATCH`) bajo el `baseUrl` del entorno autorizado. Endpoints:

- `GET /api/projects/:id/data-fixtures` — lista los fixtures.
- `POST /api/projects/:id/data-fixtures` — crea uno (`{ name, scenarioId?, environmentId?, steps: [{ method, path, body?, headers?, expectStatus? }] }`).
- `PUT /api/projects/:id/data-fixtures/:fixtureId` — reemplaza pasos.
- `DELETE /api/projects/:id/data-fixtures/:fixtureId` — borra.
- `POST /api/projects/:id/data-fixtures/:fixtureId/provision` — ejecuta los pasos ahora.

El provisioner rechaza paths fuera del allowlist del entorno (reutiliza el url-guard con resolución DNS y bloqueo SSRF de IPs privadas/metadata), impone timeout de 15s, cap de 64 KiB de body y aborta al primer status no esperado. Solo acepta entornos con `authorizationConfirmed=true` y `readOnly=false`. Con `AUTOQA_AUTO_RETRY=1`, cuando el diagnóstico recomienda `regenerate-data`, el runner busca un DataFixture del par `(scenarioId, environmentId)` y lo provisiona antes del reintento; si no hay fixture asociado, degrada a manual-review en caliente. Para administrarlos sin tocar la API, usa **Fábrica de datos de prueba** (link desde Datos del proyecto o `/projects/:id/data-fixtures`): lista, edita el JSON de pasos y dispara **Provisionar** con el resultado paso a paso en pantalla. La migración `20261201080000_data_fixture` crea la tabla. Para probar el provisioner sin red: `npm.cmd run test:data-fixtures`.

Cada paso admite, además de `method`/`path`/`body`/`headers`/`expectStatus`, dos campos que lo convierten en un motor ligero de pruebas de API con **chaining**:

- `capture`: mapa `nombre -> json-path` que extrae valores del cuerpo JSON de la respuesta (p. ej. `{ "userId": "id", "ord": "data.order.id" }`). Esos valores se interpolan en los pasos siguientes con `{{nombre}}` dentro de `path`, `headers` y `body`. Así se resuelven dependencias de datos (crear usuario → capturar id → crear orden para ese id).
- `expectBody`: lista de aserciones sobre valores de la respuesta — `{ path, equals }` (igualdad profunda), `{ path, contains }` (substring) o `{ path, exists }` (presencia). Un fallo aborta con `assertion-failed`.
- `expectSchema`: valida la **forma** del cuerpo contra un JSON Schema (subset: `type`, `properties`, `required`, `items`, `enum`, `nullable`, `additionalProperties`, `minItems`/`maxItems`, uniones de tipo). Es contract testing de estructura, no solo de valores puntuales. Un fallo aborta con `schema-mismatch` indicando la ruta.

El cuerpo solo se parsea como JSON cuando el paso usa `capture`, `expectBody` o `expectSchema`; si no es JSON válido, aborta con `response-not-json`, y un `capture` sin valor con `capture-missing`. El validador de esquema es propio y determinista (`response-schema.ts`), sin dependencias externas.

**Importar OpenAPI.** El editor del fixture ofrece **Importar OpenAPI**: pega un documento OpenAPI 3.x en JSON y `POST /api/projects/:id/data-fixtures/import-openapi` genera un paso por operación (path + método) con los `expectStatus` 2xx declarados y un `expectSchema` derivado del esquema de la respuesta `application/json` 2xx. Resuelve `$ref` internos (`#/components/schemas/...`), traduce `nullable` de 3.0 y `type: [..., "null"]` de 3.1, corta refs circulares y convierte los `{param}` de la ruta a `{{param}}` para completarlos o capturarlos. Los pasos llegan al editor visual para revisar antes de guardar. El motor es puro (`openapi-import.ts`); pruébalo con `npm.cmd run test:data-fixtures`.

### Observabilidad del propio AutoQA

`GET /api/projects/:id/report/autoqa-metrics` agrega sobre los últimos 500 `TestResult` y la tabla `ScenarioFlakiness` del proyecto para contestar: cuántos fallos se diagnosticaron y en qué categorías caen, cuál es la confianza media del clasificador, cuántos runs necesitaron un reintento y cuántos terminaron en PASSED tras ese reintento, qué estrategias se recomendaron, y cuántos escenarios están ACTIVE/QUARANTINED/RECOVERING. La sección "Observabilidad del loop" en **Reportes** lo muestra en tres tiles (Diagnósticos, Reintentos, Flakiness). Útil para que el senior valide que el loop aporta valor antes de confiar más decisiones al sistema. Para probar el agregador sin BD: `npm.cmd run test:autoqa-metrics`.

### Release gate por umbrales

Cada proyecto puede fijar un conjunto de umbrales en `ProjectReleaseGate`: IPA mínimo, ICSP mínimo, máximo de escenarios en cuarentena, tasa de fallo recente máxima y hallazgos critical de axe máximos. Endpoints:

- `GET /api/projects/:id/report/release-gate/thresholds` — lee los umbrales (valores `null` = no evaluar).
- `POST /api/projects/:id/report/release-gate/thresholds` — upsert; cada campo acepta número o `null` para desactivarlo.
- `GET /api/projects/:id/report/release-gate` — evalúa y devuelve `{pass, checks, signals, thresholds}` listo para que un CI corte el merge con `exit 1` si `pass === false`.

Un umbral sin datos reales (ICSP sin runs, p. ej.) queda `inconclusive` y NO rompe el gate; solo `fail` lo hace. El panel "Release gate" en **Reportes** muestra el veredicto con un badge PASA/FALLA, la tabla de checks y un botón **Editar umbrales** que abre un formulario inline para fijarlos sin tocar la API. Dejar un campo vacío equivale a desactivar ese umbral. La migración `20261201090000_project_release_gate` crea la tabla. Para probar el evaluador sin BD: `npm.cmd run test:release-gate`.

### Exportar a CSV

Los paneles "Autoreparación por escenario" y "Dónde meter esfuerzo humano" ofrecen un link **Descargar CSV** que llama `GET /api/projects/:id/report/autorepair.csv` y `/risk.csv`. Los archivos salen en UTF-8 con BOM para que Excel detecte los acentos, y escapan comillas y comas según RFC 4180. Pensado para pasar a stakeholders sin acceso al sistema. Para probar el serializador sin BD: `npm.cmd run test:report-csv`.

### Ranking de riesgo por módulo

En **Reportes**, encima del panel de autoreparación, aparece "Dónde meter esfuerzo humano": un ranking de módulos (prefijo del `caseCode`, p. ej. `TC-ACC-001` → `ACC`) ordenado por score de riesgo. El score combina tasa de fallos propios en la ventana de 50 resultados recientes (40%, excluyendo environment/infra), ratio de cuarentena (30%), requisitos sin escenarios activos (20%) y escenarios en recuperación (10%). Cada fila muestra la causa dominante entre `product`, `test` y `data` para sugerir qué tipo de intervención prioriza. Lo sirve `GET /api/projects/:id/report/risk` y se prueba sin BD con `npm.cmd run test:risk-overview`. La idea es llevar el senior desde "hay 400 resultados, ¿dónde miro?" a "atiende ACC y CKT esta semana".

### Panel de autoreparación en Reportes

La pestaña **Reportes** incluye un panel "Autoreparación por escenario" que lee `GET /api/projects/:id/report/autorepair` y combina tres fuentes: último `TestResult.diagnosis`, `ScenarioFlakiness` y el snapshot semántico más reciente. Pinta por escenario la cuarentena (ACTIVE/QUARANTINED/RECOVERING), la categoría y confianza del último fallo, la estrategia de reparación recomendada con su rationale, el número de intentos ya realizados, y los pasos marcados como afectados por un cambio de UI. El resumen superior agrega totales por categoría, por estado de flakiness y los escenarios con pasos afectados. En **Escenarios**, la tarjeta de cada caso muestra el badge de cuarentena junto al título cuando el estado no es `ACTIVE`. El modal de evidencia de una ejecución fallida añade una sección "Diagnóstico automático" con categoría, confianza, lista de señales detectadas (con su `code`, categoría, peso y extracto del error) y la reparación recomendada con el número de intentos. Para probar el agregador sin base de datos: `npm.cmd run test:autorepair-overview`.

### Mocks de red (aislar dependencias)

El harness de cada escenario puede registrar stubs de red para no depender de servicios externos inestables (pasarelas de pago, APIs de terceros). Cada mock declara `urlPattern` (glob de Playwright), `status`, y opcionalmente `method`, `contentType` y `body`. Se registran **después** del filtro de alcance, de modo que Playwright los evalúa primero: una petición que casa se responde con el stub sin pasar por el url-guard; la que no casa cae al guard con `route.fallback()`. El saneamiento (`readRunMocks`) acota a 20 mocks, body de 64 KiB y valida método y status. Así una suite puede fijar la respuesta de un tercero y probar el flujo del SUT de forma determinista. Pruébalo con `npm.cmd run test:playwright-generator`.

Los mocks se guardan por entorno en `Environment.networkMocks` y el runner los inyecta en cada escenario de ese entorno. Se configuran con `PUT /api/projects/:id/environments/:environmentId/network-mocks` (cuerpo `{ "mocks": [{ urlPattern, status, method?, contentType?, body? }] }`) y se consultan con el `GET` equivalente; el servidor los sanea con `readRunMocks`. La migración `20261202000000_environment_network_mocks` agrega la columna.

### Comparación visual con baseline por escenario y entorno

Cada run captura un screenshot a página completa en `autoqa-visual.png`. El runner calcula su hash SHA-256 y lo compara con `ScenarioVisualBaseline` del par `(scenarioId, environmentId)`. Si no hay baseline previo, se crea con el hash actual y se reporta `first-baseline`. Si coincide, `unchanged`. Si difiere, `changed` **sin actualizar el baseline**: la aprobación es manual para no enmascarar regresiones. El resultado queda en `evidence.visual` y el modal de evidencia lo muestra con un badge y los hash abreviados. Si el worker tiene `pixelmatch` y `pngjs` instalados, la comparación es **por píxeles con tolerancia**: el worker deja el baseline como `baseline.png` en el workdir, el `afterEach` del spec lo compara con la captura y genera `autoqa-visual-diff.{json,png}`; el runner sube la imagen de diff y guarda el `diffRatio`. Un cambio por debajo de `AUTOQA_VISUAL_MAX_DIFF_RATIO` (por defecto 0.01 = 1% de píxeles) se trata como `unchanged`, lo que evita los falsos positivos del antialiasing. Sin esas dependencias, cae a la comparación por hash exacto. Cuando el estado es `changed`, el modal muestra el baseline, la captura del run y la **imagen de diferencia** resaltada lado a lado, con el porcentaje de diferencia (consulta `GET /api/projects/:id/scenarios/:scenarioId/visual-baseline/image?environmentId=…` para el baseline y el endpoint existente de screenshots para el run) y ofrece un botón **Aprobar baseline** que llama `POST /api/projects/:id/runs/:runId/results/:resultId/approve-visual-baseline`: el servidor verifica que el baseline no haya cambiado desde la lectura (409 con `VISUAL_BASELINE_STALE` si lo hizo) y reemplaza el hash y la imagen aprobada. Para probar el helper sin base de datos: `npm.cmd run test:visual-baseline`. Las migraciones `20261201040000_scenario_visual_baseline` y `20261201050000_scenario_visual_baseline_image` crean la tabla y el campo `imageKey`.

### Deuda técnica de accesibilidad

`GET /api/projects/:id/report/accessibility` agrega todas las violaciones axe-core de los últimos 200 `TestResult` del proyecto y las agrupa por `violation.id`. Cada fila trae el peor impacto observado (`critical > serious > moderate > minor`), el total de ocurrencias y nodos, y hasta 10 escenarios donde apareció. La sección "Deuda técnica de accesibilidad" en **Reportes** muestra las primeras 15 reglas ordenadas por impacto y frecuencia, con el resumen de cuántos escenarios están afectados. Cada fila ofrece un botón **Ignorar** que llama `POST /report/accessibility/ignore { ruleId, reason? }`: la regla desaparece del ranking hasta que el QA la restaure desde la lista "Reglas ignoradas" (que dispara `DELETE /report/accessibility/ignore/:ruleId`). Para probar el agregador sin base: `npm.cmd run test:accessibility-overview`. La migración `20261201060000_project_axe_ignore` crea la tabla. Si el worker no tiene `@axe-core/playwright` instalado, el panel se mantiene vacío sin romper el reporte.

### Auditoría axe-core por run

Cada spec con arnés añade un `test.afterEach` que intenta cargar `@axe-core/playwright` dinámicamente. Si está instalado, ejecuta `new AxeBuilder({ page }).analyze()` y escribe `autoqa-axe.json` en el workdir con la URL auditada y las violaciones (`id`, `impact`, `help`, nodos y `failureSummary`), hasta 200 reglas y 20 nodos por regla. El runner recoge el archivo y lo guarda en `TestResult.evidence.axe`. En Reportes, el modal de evidencia lista las primeras diez violaciones con su impacto (`minor`/`moderate`/`serious`/`critical`), ejemplos de nodos y un enlace a la documentación. Si el paquete no está instalado o la página no se puede auditar, el hook se salta sin tumbar el test. Para activar la auditoría basta instalar la dependencia declarada en `package.json`: `npm.cmd install @axe-core/playwright` en el worker que ejecuta Playwright.

### Marca "Requiere revisión UI"

Cuando el diff semántico señala pasos afectados comparando con un snapshot previo, el runner marca el escenario con `uiReviewRequiredAt` + `uiReviewSteps`. La tarjeta del escenario muestra un badge **Requiere revisión UI** con los pasos en el tooltip, y el panel de autoreparación añade un botón **Marcar revisado** que llama `POST /api/projects/:id/scenarios/:scenarioId/acknowledge-ui-review`. Esto limpia la marca; la próxima vez que el diff detecte cambios se vuelve a encender. La migración `20261201070000_scenario_ui_review` agrega las columnas (default `[]` + nullable).

### Diff semántico de UI

Para detectar que un escenario quedó desactualizado por cambios en la interfaz, AutoQA guarda snapshots del árbol de accesibilidad (roles ARIA, accessible names y niveles) por `(scenarioId, environmentId)` en la tabla `ScenarioSemanticSnapshot`. Cada spec Playwright con arnés termina con un `test.afterEach` que llama `page.accessibility.snapshot({ interestingOnly: false })` y escribe `autoqa-semantic.json` en el workdir; el runner lo recoge y persiste. Al llegar un snapshot nuevo se compara con el último del mismo par y se guardan `added`, `removed`, `renamed`, un `score` 0..1 y los `affectedSteps` del escenario cuyos `action`/`data` referencian un name que desapareció o cambió. La captura es mejor-esfuerzo: si la página se cerró antes del `afterEach`, el run no se ve afectado. El motor puro se prueba con `npm.cmd run test:semantic-diff`. La migración `20261201020000_scenario_semantic_snapshot` crea la tabla. Para correr las cuatro suites del loop de autoreparación de golpe: `npm.cmd run test:autorepair`.

### Generación incremental desde el análisis documental

En **Escenarios**, «Generar casos de prueba» muestra los tipos con documentos nuevos, versiones nuevas o aclaraciones aprobadas pendientes de generar. Cada agente recibe los requisitos verificables de la documentación pendiente de su tipo. Al agregar un documento exclusivo para Performance, los tipos ya generados con sus versiones previas conservan su cobertura. La generación web, móvil y manual conserva el vínculo con el requisito verificable y prioriza requisitos sin escenarios del tipo solicitado. Escenarios muestra el número de casos guardados y actualiza la lista al terminar. La primera generación de cada proyecto intenta todos los tipos confirmados. Si una respuesta de IA llega incompleta o con un formato inválido, el agente vuelve a pedir una respuesta más breve antes de guardar casos. AutoQA reintenta por grupos pequeños las historias y requisitos verificables que siguen sin prueba. Guarda el lote en una sola transacción cuando los tipos pendientes tienen casos válidos y cada requisito del alcance tiene al menos una prueba asociada. Las versiones antes generadas vuelven a quedar pendientes cuando tienen requisitos por cubrir. Si la generación aún no alcanza la cobertura, Escenarios muestra las historias y el motivo y deja el lote pendiente. Al completar la cobertura de una hoja de cálculo, AutoQA prioriza el agente que corresponde a la columna Categoría o Tipo de prueba de cada historia.

En **Escenarios**, los casos generados muestran un ID buscable como `TC-ACC-001` cuando su historia o requisito declara el módulo. El análisis lee una columna **Módulo** en la fila de la historia o un encabezado `## Módulo: Acciones Contratista` en Markdown. Una columna **Código de módulo** o una declaración como `Módulo: [ACC] Acciones Contratista` fija el prefijo; con solo el nombre se usan sus tres primeros caracteres alfanuméricos. La numeración es compartida por todos los tipos dentro del proyecto. Los casos sin módulo conservan el identificador abreviado. Para aprovechar el campo en documentos ya analizados, carga una versión con la declaración y analízala antes de generar nuevos casos.

En **Datos**, abre «Ambiguos o pendientes», selecciona un requisito e introduce la corrección o adjunta un TXT/Markdown con su texto. Añade un criterio observable y aprueba la aclaración. El IPA se recalcula sin procesar de nuevo el documento; el hallazgo conserva el texto, la versión y la ubicación originales. Si ya había escenarios vinculados, revísalos y confirma su cobertura desde el editor. Los resultados anteriores permanecen asociados al escenario.

Para publicar esta función, aplica la migración `20261122120000_requirement_clarification` y compila la API, la web y Explorer con el cliente Prisma regenerado. Si una generación termina con `review-missing`, comprueba la versión del proceso que consume la cola. Desde el flujo incremental, la solicitud usa el análisis documental persistido. Una versión anterior de Explorer espera el resultado del revisor dentro del trabajo. El aviso de Escenarios incluye una referencia del trabajo para consultar `AutomationJob.errorCode`.
