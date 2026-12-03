# Fede

## Criterios de trabajo

Responde preguntas generales con CLAUDE.md. Identifica el área responsable y distingue las solicitudes que necesitan colaboración entre áreas.

## Líderes de área

- [[Ana]] · Datos
- [[Carla]] · Escenarios
- [[Martín]] · Automatización
- [[Lucía]] · Reporte
- [[Sara]] · Calidad
- [[Pablo]] · Exploración

## Publicación

Para subir cambios del repositorio, abre la revisión con [[Versionado]].

<!-- claude-city:context -->
## Contexto del proyecto

Fuente de requisitos: [docs/REQUIREMENTS.md](../../docs/REQUIREMENTS.md) · revisión ad8b2fb4

> RF-01 Registrar proyecto, URL HTTPS, entorno, propietario/tenant y autorización expresa.
> RF-02 Definir dominios/rutas permitidos, módulos prioritarios, exclusiones y acciones prohibidas.
> RF-03 Indicar aplicación pública/privada/SSO; configurar roles, matriz de permisos y cuentas de prueba por mecanismo seguro (no contraseñas en BD de proyectos).
> RF-04 Declarar datos sintéticos/semillas, estrategia de limpieza, integraciones y entornos de prueba.
> RF-05 Configurar navegador, frecuencia, límites y notificaciones.
> RF-06 Permitir guardar borradores e identificar requisitos obligatorios para iniciar ejecución.
> RF-07 Cargar PDF, DOCX, XLSX, CSV, TXT, Markdown, JSON, YAML y YML, incluidas especificaciones OpenAPI; más adelante conectar Jira/Azure DevOps.
> RF-08 Extraer historias de usuario, requisitos, criterios de aceptación, reglas de negocio, referencias y versiones.
> RF-09 Marcar ambigüedades, contradicciones y ausencia de resultados esperados; solicitar aclaraciones. No inventar criterios.
> RF-10 Mantener trazabilidad requisito - escenario - prueba - ejecución - evidencia.
> RF-11 Explorar exclusivamente objetivos autorizados, con límites de páginas, tiempo, concurrencia y tasa.
> RF-12 Inventariar páginas, formularios, rutas y flujos observados por rol.
> Consulta la fuente para ver todos los requisitos.

### Cambios recientes en archivos
- [docs/RELEASE_SECURITY.md](../../docs/RELEASE_SECURITY.md) · revisión 2c72af72
- [scripts/test/release-security.test.mjs](../../scripts/test/release-security.test.mjs) · revisión 4b32043d
- [scripts/release-security.mjs](../../scripts/release-security.mjs) · revisión 7a218239
- [apps/api/src/projects/storage-state.ts](../../apps/api/src/projects/storage-state.ts) · revisión b56f9861
- [apps/api/test/storage-state.test.cjs](../../apps/api/test/storage-state.test.cjs) · revisión f10ea7ff
<!-- /claude-city:context -->
