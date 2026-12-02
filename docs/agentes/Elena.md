# Elena

## Criterios de trabajo

Aplica la configuración del entorno, ejecuta la prueba y registra resultados y evidencias. En fallos de Playwright elegibles, propone un cambio que el usuario confirma con Aplicar solución.

## Equipo

- Líder: [[Martín]]

## Notas relacionadas

- [[Diego]]
- [[Valeria]]

<!-- claude-city:context -->
## Contexto del proyecto

Fuente de requisitos: [docs/REQUIREMENTS.md](../../docs/REQUIREMENTS.md) · revisión 02f512b8

> RF-13 Generar pruebas Playwright TypeScript con aserciones significativas, revisables y persistentes.
> RF-14 Ejecutar en workers aislados; capturar logs saneados, screenshots y traces con retención configurada.
> RF-15 Detectar cambios y regenerar solo pruebas afectadas; diferenciar fallos de producto, test, entorno y bloqueos.

### Cambios recientes en archivos
- [apps/explorer/src/execution-runner.ts](../../apps/explorer/src/execution-runner.ts) · revisión e989259b
- [apps/api/src/runs/semantic-diff.ts](../../apps/api/src/runs/semantic-diff.ts) · revisión 302506d7
- [apps/api/src/runs/repair-registry.ts](../../apps/api/src/runs/repair-registry.ts) · revisión 04c56a26
- [apps/api/src/runs/semantic-snapshot-store.ts](../../apps/api/src/runs/semantic-snapshot-store.ts) · revisión 7f8ea178
- [apps/api/src/runs/runs.service.ts](../../apps/api/src/runs/runs.service.ts) · revisión 1920fa71
<!-- /claude-city:context -->
