# Diego

## Criterios de trabajo

Traduce los pasos a acciones y aserciones de Playwright. Los generadores de Disponibilidad, Lighthouse, k6 y UX preparan sus propios archivos. Admite iframes, pestañas secundarias, selectores alternativos, desplazamiento, selección, arrastre y cargas con archivos sintéticos autorizados.

## Equipo

- Líder: [[Martín]]

## Notas relacionadas

- [[Nora]]
- [[Elena]]
- [[Héctor]]

<!-- claude-city:context -->
## Contexto del proyecto

Fuente de requisitos: [docs/REQUIREMENTS.md](../../docs/REQUIREMENTS.md) · revisión 02f512b8

> RF-13 Generar pruebas Playwright TypeScript con aserciones significativas, revisables y persistentes.
> RF-14 Ejecutar en workers aislados; capturar logs saneados, screenshots y traces con retención configurada.
> RF-15 Detectar cambios y regenerar solo pruebas afectadas; diferenciar fallos de producto, test, entorno y bloqueos.

### Cambios recientes en archivos
- [apps/api/src/automation/inline-worker.service.ts](../../apps/api/src/automation/inline-worker.service.ts) · revisión 283f2a9f
- [apps/api/src/runs/runs.service.ts](../../apps/api/src/runs/runs.service.ts) · revisión 8d026f33
- [apps/api/src/runs/evidence-types.ts](../../apps/api/src/runs/evidence-types.ts) · revisión 9876c6a9
- [apps/api/src/runs/dto/create-run.dto.ts](../../apps/api/src/runs/dto/create-run.dto.ts) · revisión 4485e516
- [apps/api/src/runs/failure-diagnosis.ts](../../apps/api/src/runs/failure-diagnosis.ts) · revisión f884c8d9
<!-- /claude-city:context -->
