# Arquitectura de AutoQA

![Diagrama de componentes y flujo de ejecución de AutoQA](arquitectura-autoqa.png)

La web y la API comparten el proceso Node.js en el despliegue documentado. PostgreSQL conserva los datos y la cola que consume Explorer. Las guías de [despliegue](DEPLOY.md) y del [worker](EXPLORER_DEPLOY.md) detallan la configuración.

## Arquitectura objetivo
Web Next.js -> API NestJS -> PostgreSQL/Prisma. La API encola trabajos como filas en PostgreSQL (`Exploration`, `TestRun`, `AutomationJob`, `PerformanceAudit`, `LoadTest`, `UxAudit`); workers Playwright aislados las reclaman con `FOR UPDATE SKIP LOCKED` (ver [Escalado horizontal](EXPLORER_DEPLOY.md#escalado-horizontal)) y ejecutan exploración y tests; almacenamiento S3-compatible conserva documentos/evidencias; motor IA enruta reglas -> modelo local -> proveedor externo. No se usa Redis/BullMQ: el lock pesimista de Postgres ya resuelve la coordinación entre varios workers sin una cola externa. No implementar todos los servicios en la primera fase.

## Módulos
- `projects`: proyecto, entornos, autorización, alcance, configuraciones.
- `documents`: carga segura, parsing, indexación y versionado.
- `requirements`: requisitos, criterios, ambigüedades, vínculos.
- `roles`: roles y permisos; referencias a secretos, nunca secretos en texto plano.
- `exploration`: inventario por rol y cambios de UI.
- `scenarios`: casos estructurados y generación de código.
- `runs`: colas, workers, resultados y evidencias. Incluye el loop de autoreparación: `failure-diagnosis`, `flakiness-tracker`, `repair-registry`, `semantic-diff` + `semantic-snapshot-store` y `visual-baseline-store`.
- `data-fixtures`: provisioner declarativo que regenera datos del SUT mediante `fetch` contra el entorno autorizado, bajo el url-guard asíncrono del entorno (resuelve DNS y bloquea IP privadas/loopback/link-local/metadata). Las operaciones `create`/`update` validan que escenario y entorno pertenezcan al proyecto.
- `quality`: IPA, ICSP, métricas y recomendaciones.
- `reports`: agregadores tras `WorkspaceGuard`: `risk-overview` (riesgo por módulo), `pr-impact`, `accessibility-overview` (axe vía `@axe-core/playwright`), `release-gate` (evaluador + umbrales), `autorepair-overview` y `autoqa-metrics` (observabilidad del propio loop), `work-graph` y `report-csv` (export CSV). Las ventanas "recientes" se ordenan por `TestResult.createdAt`, no por `id`.
- `ai-router`: caché, presupuestos, validación y escalado a modelos.
- `billing`: suscripciones y capacidad contratada (fase futura).

## Loop de autoreparación
Los motores son deterministas y versionados; el diagnóstico corre bajo `autoqa-diagnosis@1`. Cada `TestResult` puede guardar `diagnosis` (JSON) con `category` (uno de `product`/`test`/`environment`/`data`/`infra`/`unknown`), `confidence`, `signals`, `suggestedAction` y un sub-objeto `repair` con la estrategia recomendada e historial de `attempts`. En paralelo, cada escenario mantiene `ScenarioFlakiness` (estado `ACTIVE`/`QUARANTINED`/`RECOVERING` + score, sobre una ventana de resultados recientes ordenada por `TestResult.createdAt`) y `ScenarioSemanticSnapshot` (árbol de accesibilidad por par escenario+entorno con `affectedSteps`, comparado mediante `semantic-diff`). `ScenarioVisualBaseline` conserva hash SHA-256 + imagen por par escenario+entorno para regression visual, con aprobación manual del baseline.

La auto-reparación está **apagada por defecto**: `repair-registry` recomienda una estrategia y marca las entradas `automatable=false`. Lo que persiste es una recomendación, no una acción ejecutada. Solo con `AUTOQA_AUTO_RETRY=1` el runner llegaría a aplicar `retry-with-longer-timeout`, `retry-with-backoff`, `retry-once-fresh-worker`, `dismiss-dialogs-and-retry` o `regenerate-data` (que delega en `DataFixture`). `TestRun.autoRepair` transporta el flag per-run para que el botón "Reintentar con estrategia" lo habilite por ejecución sin encender el worker globalmente. Estos motores solo se han ejercitado sobre seeds mínimos; su comportamiento sobre datos reales no está validado.

## Persistencia de ejecuciones y agregaciones derivadas
En `apps/explorer/src/execution-runner.ts`, `finishRun` persiste `TestRun`, `TestResult` y `MeteredRun` dentro de la transacción crítica. Las agregaciones derivadas (flakiness, snapshot semántico, baseline visual) se ejecutan **fuera** de esa transacción, en modo mejor-esfuerzo, de modo que un fallo en ellas no revierta un run por lo demás válido. El PNG del baseline visual solo se sube al almacenamiento cuando difiere del baseline vigente. El esquema Prisma incorpora los modelos de todo lo anterior, la columna `TestResult.createdAt` (que ordena las ventanas "recientes") e índices sobre las claves foráneas. Las acciones de estos paneles se exponen en `apps/web` mediante route handlers de proxy del mismo origen (CRUD y provisión de data-fixtures, ignorar hallazgos de accesibilidad, umbrales del release gate, acuse de revisión de UI, aprobación de baseline visual, reintento con estrategia e imagen de baseline).

## Seguridad de navegación (bloqueante antes de exploración)
Validar URL y autorización; aplicar allowlist de hosts/rutas; resolver DNS y bloquear destinos privados, loopback, link-local y metadata; volver a comprobar en cada redirección y conexión; aislar red del worker, aplicar egress policy, rate limits y límites de tamaño/tiempo; restringir métodos/acciones destructivas; registrar auditoría. Nunca ejecutar código generado por IA sin validación y sandbox.

## IA
No enviar DOM completo ni documentos sensibles por defecto. Usar extracción estructurada, minimización, caché por hash, validación JSON schema y revisión de aserciones. La ejecución habitual de tests persistentes no requiere llamadas a LLM.

## Implementación documental local

Next.js reenvía las operaciones documentales del mismo origen al módulo NestJS con una clave de la instalación. La API verifica la clave y limita las operaciones al proyecto solicitado. El servicio usa PostgreSQL para metadatos, versiones, informes y trazabilidad. Los blobs permanecen en un directorio privado detrás de `DocumentStorage`, que define escritura, lectura y eliminación para un futuro adaptador S3. La validación de carga se realiza en workers Node.js con límites. El informe actual se identifica por el conjunto de versiones y el analizador utilizado. El [contrato documental](DOCUMENTS.md) detalla formatos, identificación de fuentes y puesta en marcha.

El proveedor `DocumentAnalysisProvider` recibe bloques con localizadores y devuelve hallazgos con evidencia. El proveedor activo es determinista. Los adaptadores futuros deben validar esquema, localizadores y citas contra los bloques suministrados, y aplicar minimización antes de llamar a un proveedor externo.

