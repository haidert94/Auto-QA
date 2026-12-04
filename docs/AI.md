# IA en AutoQA

AutoQA integra modelos de lenguaje (LLM) para operaciones donde el valor
supera al costo: analizar documentos, sugerir escenarios y explicar
fallos de pruebas. La IA **no reemplaza** las reglas mecánicas que ya
funcionan; las complementa cuando el plan del cliente la incluye.

## Operaciones que usan IA

| Operación | Capability requerida | Cuándo se dispara |
|---|---|---|
| Análisis semántico de documentos | `AI_DOCUMENT_ANALYSIS` | El usuario pide "Analizar con IA" sobre una versión de documento |
| Clasificación automática de documentos | `AI_DOCUMENT_ANALYSIS` | Detrás de escena cuando sube un documento |
| Generación de escenarios desde requisitos | `AI_SCENARIO_GENERATION` | Botón "Sugerir escenarios" en un requisito |
| Preparación de código Playwright | `AI_SCENARIO_GENERATION` | **Generar seleccionados** en Automatización, sobre los escenarios guardados. Operación `automation-codegen`, en Opus |
| Explicación de un fallo | `AI_FAILURE_EXPLANATION` | Al abrir **Reportes → Evidencias** de un resultado fallido o bloqueado con un error registrado, o al pulsar **¿Por qué falló?** en el escenario |

## Corrección de automatizaciones

Tras un fallo de un escenario Playwright con código guardado, Explorer observa el localizador del paso fallido en los marcos del entorno autorizado. Cuando encuentra una coincidencia única y puede identificar la ruta del iframe, el agente de corrección prepara un cambio que conserva las acciones y aserciones del caso. **Aplicar solución** valida y guarda el cambio para la automatización que produjo el fallo. La comprobación funcional se realiza en la siguiente ejecución que confirme el usuario.

## Proveedores soportados

| Modelo | Proveedor | Precio (USD / M tokens) | Uso recomendado |
|---|---|---|---|
| `claude-haiku-5-5` | Anthropic | 0.10 in / 0.50 out | Clasificar un documento recién subido |
| `claude-sonnet-5-5` | Anthropic | 2.00 in / 10.00 out | Default: todo lo que el cliente lee |
| `claude-opus-5-5` | Anthropic | 4.00 in / 20.00 out | Generación de código Playwright |
| `gpt-4o-mini` | OpenAI | 0.15 in / 0.60 out | Alternativa económica (opcional) |
| `gpt-4o` | OpenAI | 2.50 in / 10.00 out | Alternativa premium (opcional) |
| `rule-based` | — | 0 | Fallback cuando no hay plan IA o API key |

Las tarifas en COP viven en `PRICING_COP_PER_MTOK` (`apps/api/src/ai/ai-provider.ts`),
convertidas con TRM 4100, y alimentan el presupuesto mensual por organización.
Estuvieron con los precios de la generación anterior (Haiku 4.5 y Sonnet 4.5),
lo que consumía la cuota del cliente hasta 8x más rápido de lo real en las
operaciones con Haiku. Si cambia el catálogo, se cambian ahí y en
`apps/api/test/ai-router.test.cjs`, que compara cada fila contra el precio USD.
Haiku cobra 0.50/2.50 por encima de 100K tokens de prompt; no aplica aquí
porque `ClaudeProvider` topa `max_tokens` en 8192.

## Modelo por operación (mezcla óptima)

AutoQA **no usa un único modelo para todo**. El router asigna el
modelo según la complejidad de la operación:

| Operación | Modelo default | Por qué |
|---|---|---|
| `document-classification` | `claude-haiku-5-5` | Etiqueta de un conjunto cerrado, y el usuario la corrige en un clic |
| `document-analysis` | `claude-sonnet-5-5` | Requiere entender estructura y matices; el cliente lee y cita el resultado |
| `failure-explanation` | `claude-sonnet-5-5` | Es lo que el cliente lee para decidir si el fallo es del producto o de la prueba |
| `scenario-generation` | `claude-sonnet-5-5` | Creativo + JSON estructurado |
| `ux-analysis` | `claude-sonnet-5-5` | Heurísticas Nielsen sobre capturas y DOM |
| `automation-codegen` | `claude-opus-5-5` | Emite código Playwright: la única salida que se ejecuta contra el entorno del cliente |

`automation-codegen` es una operación aparte de `scenario-generation` a
propósito. Los cuatro agentes de escenarios (funcional web, móvil emulado,
disponibilidad, rendimiento) y `scenarios.service` comparten
`scenario-generation`; si la preparación de código usara esa misma
operación, subirlos a Opus arrastraría a todos. Ambas piden la misma
capability (`AI_SCENARIO_GENERATION`): no cambia qué plan accede a qué,
solo qué modelo atiende cada una.

Un selector mal inferido en el código no se nota al leerlo —se nota cuando
la prueba falla en el cliente y no se sabe si el defecto es del producto o
de la automatización. Eso es lo que paga el modelo más capaz.

Override por operación vía env var (opcional):

```ini
AUTOQA_AI_MODEL_CLASSIFY=claude-haiku-5-5
AUTOQA_AI_MODEL_EXPLAIN=claude-sonnet-5-5
AUTOQA_AI_MODEL_ANALYZE=claude-sonnet-5-5
AUTOQA_AI_MODEL_SUGGEST=claude-sonnet-5-5
AUTOQA_AI_MODEL_UX=claude-sonnet-5-5
AUTOQA_AI_MODEL_CODEGEN=claude-opus-5-5
```

Un valor que no esté en `VALID_MODELS` se ignora en silencio y la operación
se queda con su modelo por defecto.

## Fallback en cascada

Si el proveedor primario falla (timeout, 5xx, error de red), el router
intenta automáticamente el **equivalente del otro proveedor**:

| Primario | Alternativo |
|---|---|
| `claude-haiku-5-5` | `gpt-4o-mini` |
| `claude-sonnet-5-5` | `gpt-4o` |
| `claude-opus-5-5` | `gpt-4o` |
| `gpt-4o-mini` | `claude-haiku-5-5` |
| `gpt-4o` | `claude-sonnet-5-5` |

Opus no tiene equivalente de su nivel en el catálogo de OpenAI que usamos.
Cae a `gpt-4o` porque el alternativo existe para cuando Anthropic entero no
responde, y otro modelo de Anthropic no serviría de nada en ese caso. Sin
`AUTOQA_OPENAI_API_KEY` configurada, la cascada va directo al
`RuleBasedProvider`: la preparación de código devuelve `null` y el escenario
queda disponible para automatizar a mano.

Si ambos fallan o ninguno está configurado, cae al `RuleBasedProvider`.
No se cobra consumo por una falla externa.

## Prompt caching (Anthropic)

El `system` block se envía con `cache_control: { type: 'ephemeral' }`.
Anthropic cachea el bloque por 5 minutos; los hits cuestan ~10 % del
precio input normal. Como los prompts de sistema de AutoQA son fijos
por operación, el ahorro real está entre 50 % y 90 % en producción.

El `BudgetService` contabiliza el costo efectivo (ya con descuento),
no el teórico.

## Configuración

Variables de entorno (en el API o worker que sirva peticiones de IA):

```ini
# Al menos una API key según el modelo elegido. Si configuras ambas,
# el router usa el equivalente del otro como fallback automático.
AUTOQA_ANTHROPIC_API_KEY=sk-ant-...
AUTOQA_OPENAI_API_KEY=sk-...

# Fallback global cuando una operación no tiene modelo asignado.
# Valores: claude-haiku-5-5 | claude-sonnet-5-5 | claude-opus-5-5 | gpt-4o | gpt-4o-mini.
AUTOQA_AI_DEFAULT_MODEL=claude-sonnet-5-5
```

Si no se configura ninguna API key, todas las operaciones caen al
`RuleBasedProvider`, que devuelve un mensaje informativo y marca
`usedFallback = true`. No se cobra consumo, no se bloquea el flujo.

## Presupuesto por organización

Cada mes, la organización tiene un límite de tokens que viene del plan:

| Plan | Tokens/mes |
|---|---|
| Essentials | 500.000 |
| Professional | 3.000.000 |
| Business | 15.000.000 |
| Enterprise | ilimitado |

El modelo no depende del plan: lo elige la operación (tabla de arriba). El
plan decide qué operaciones están disponibles, vía capabilities, y cuántos
tokens puede gastar la organización al mes. Enterprise además podrá traer su
propia API key (BYOK, más abajo).

El límite vive en `PlanCapability(code=AI_DOCUMENT_ANALYSIS).monthlyLimit`. Enterprise usa `null` para representar un plan sin límite mensual de IA y mantiene el registro de consumo. Para un plan con límite, si la cuota estimada disponible es insuficiente, la generación informa ese motivo y deja los casos pendientes. El consumo se contabiliza por mes calendario UTC.

El uso actual se consulta en `GET /ai/budget`:

```json
{
  "monthKey": "2026-11",
  "aiTokensUsed": 450000,
  "aiTokensLimit": 500000,
  "aiCostCop": 2100,
  "remainingTokens": 50000
}
```

## Trazabilidad

Cada llamada queda en `MeteredAi` con: `organizationId, projectId,
operation, model, inputTokens, outputTokens, costCop, runKey`. Permite
auditar el consumo y, si un cliente lo pide, mostrar el detalle operación
por operación.

`OrgBudget(organizationId, monthKey)` resume el agregado del mes para la
consulta rápida del dashboard.

## BYOK (Bring Your Own Key) — pendiente

Plan Enterprise permitirá que el cliente provea su propia API key de
Anthropic u OpenAI. El router la usaría en lugar de la clave global y el
costo se descuenta de su factura con el proveedor, no de la nuestra.

Diseño previsto: modelo `OrgIntegration { organizationId, provider,
encryptedKey }` con cifrado AES-GCM usando una master key en env.
Implementación queda para la próxima iteración.

## Fallback por error

Si el proveedor responde con 5xx, timeout o error de red, el router NO
cobra y devuelve el fallback. Esto evita cargarle al cliente consumo
por una falla del proveedor. Los errores se logean para seguimiento.

## Seguridad de prompts

- El contenido del documento o del requisito se envía tal cual al
  proveedor. **No se filtran credenciales ni PII** en esta iteración.
  Los clientes que no quieran enviar datos sensibles deben:
  - Redactar los documentos antes de subirlos, o
  - Esperar el feature de "redacción automática" (futuro), o
  - Usar un plan sin IA y quedarse con el fallback rule-based.
- El prompt del sistema es fijo y vive en el código de AutoQA. Nunca se
  acepta prompt injection desde el documento del cliente — se envía
  como payload, no como instrucción.
