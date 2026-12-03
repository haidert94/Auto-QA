# Requisitos funcionales y no funcionales
## Onboarding
RF-01 Registrar proyecto, URL HTTPS, entorno, propietario/tenant y autorización expresa.
RF-02 Definir dominios/rutas permitidos, módulos prioritarios, exclusiones y acciones prohibidas.
RF-03 Indicar aplicación pública/privada/SSO; configurar roles, matriz de permisos y cuentas de prueba por mecanismo seguro (no contraseñas en BD de proyectos).
RF-04 Declarar datos sintéticos/semillas, estrategia de limpieza, integraciones y entornos de prueba.
RF-05 Configurar navegador, frecuencia, límites y notificaciones.
RF-06 Permitir guardar borradores e identificar requisitos obligatorios para iniciar ejecución.

## Documentación
RF-07 Cargar PDF, DOCX, XLSX, CSV, TXT, Markdown, JSON, YAML y YML, incluidas especificaciones OpenAPI; más adelante conectar Jira/Azure DevOps.
RF-08 Extraer historias de usuario, requisitos, criterios de aceptación, reglas de negocio, referencias y versiones.
RF-09 Marcar ambigüedades, contradicciones y ausencia de resultados esperados; solicitar aclaraciones. No inventar criterios.
RF-10 Mantener trazabilidad requisito -> escenario -> prueba -> ejecución -> evidencia.

## Automatización
RF-11 Explorar exclusivamente objetivos autorizados, con límites de páginas, tiempo, concurrencia y tasa.
RF-12 Inventariar páginas, formularios, rutas y flujos observados por rol.
RF-13 Generar pruebas Playwright TypeScript con aserciones significativas, revisables y persistentes.
RF-14 Ejecutar en workers aislados; capturar logs saneados, screenshots y traces con retención configurada.
RF-15 Detectar cambios y regenerar solo pruebas afectadas; diferenciar fallos de producto, test, entorno y bloqueos.
RF-16 Producir reporte con éxito/fallo/bloqueo, evidencia, cobertura verificable y recomendaciones.

## Calidad
RF-17 Calcular IPA antes de ejecutar y ICSP después, con denominadores y justificación verificables.
RF-18 Mostrar requisitos no probados y escenarios bloqueados separadamente.

## Autoreparación y observabilidad
RF-19 Diagnosticar cada fallo de ejecución en categorías verificables (producto, test, entorno, datos, infraestructura o desconocido) con confianza, señales y una acción sugerida; persistir el diagnóstico junto al resultado.
RF-20 Medir la inestabilidad (flakiness) por escenario sobre una ventana de ejecuciones recientes, excluyendo fallos de entorno/infraestructura, con estados estable, en cuarentena y en recuperación; permitir bloquear la cuarentena en suites de forma opcional.
RF-21 Recomendar una estrategia de reparación por diagnóstico y, bajo autorización explícita (flag por run), reintentar en caliente con mayor timeout, backoff, worker nuevo, descarte de diálogos o regeneración de datos; registrar el historial de intentos.
RF-22 Comparar la estructura semántica de la interfaz (árbol de accesibilidad) entre ejecuciones por escenario y entorno, marcar los pasos afectados por un cambio de UI y requerir revisión humana con posibilidad de reconocerla.
RF-23 Conservar un baseline visual por escenario y entorno (hash e imagen), reportar sin cambios / cambios detectados, y aprobar un baseline nuevo solo de forma manual con comparación lado a lado.
RF-24 Auditar accesibilidad con axe-core de forma opcional, agregar la deuda técnica por regla con su peor impacto y permitir ignorar reglas como falso positivo.
RF-25 Declarar fábricas de datos de prueba como secuencias HTTP bajo el alcance autorizado del entorno (protección SSRF); provisionarlas manualmente y, cuando la estrategia de reparación lo requiera, antes de un reintento.
RF-26 Priorizar el esfuerzo humano con un ranking de riesgo por módulo y resolver el impacto de un PR (por código de caso y pasos afectados) para ejecutar solo los escenarios impactados.
RF-27 Evaluar un release gate por umbrales (IPA, ICSP, cuarentena, tasa de fallo, hallazgos críticos de accesibilidad) con veredicto consumible por CI, distinguiendo umbral no evaluable de umbral incumplido.
RF-28 Exponer observabilidad del propio loop: diagnósticos por categoría, confianza media, reintentos y recuperaciones, estrategias dominantes y conteos de flakiness; permitir exportar los paneles a CSV.

> La cobertura de estas capacidades frente al trabajo de un automatizador junior, semi-senior y senior, con lo que falta por nivel, se mantiene en [COBERTURA_POR_PERFIL.md](COBERTURA_POR_PERFIL.md).

## No funcionales
RNF-01 Seguridad: aislamiento por tenant, autenticación, autorización, auditoría, cifrado, secretos externos, protección SSRF y sandbox de workers.
RNF-02 Observabilidad: métricas de costo IA, duración, errores, reintentos y cola.
RNF-03 Portabilidad: Docker y configuración por entorno, Windows local y posterior nube.
RNF-04 Idempotencia de jobs, límites de recursos, cancelación y retención de evidencias.
RNF-05 Privacidad: minimización de datos enviados a IA externa, redacción de PII y políticas de retención.
