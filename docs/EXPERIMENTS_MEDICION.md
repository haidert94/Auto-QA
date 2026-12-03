# Experimentos de medición de capacidad

Objetivo: convertir la pregunta *"¿este producto reemplaza a un automatizador junior / semi-senior / senior?"* en **números verificables**, en lugar de opinión. Cada experimento mide una afirmación concreta y define qué nivel de automatizador quedaría cubierto **si** el número se cumple sobre datos reales.

> Regla de honestidad (ver `AGENTS.md`): aquí se separan **hechos observados**, **hipótesis**, **bloqueos** y **áreas sin verificar**. Los umbrales de aceptación de más abajo son **propuestas a acordar con el equipo**, no criterios oficiales del proyecto. No se afirma cobertura ni "implementado" sin corrida.

## Qué mide cada experimento

| Exp | Mide | Nivel que valida | Corre sin BD |
|-----|------|------------------|--------------|
| 1 | Calidad del Playwright generado por IA | Junior | Parcial (L1 sí; L2–L4 no) |
| 2a | Precisión del diagnóstico de fallos | Semi-senior | Sí |
| 2b | Detección de flakiness / cuarentena | Semi-senior | Sí |
| 3 | Auto-reparación: ¿arregla o **enmascara**? | Semi-senior (riesgo) | Indicador sí; protocolo completo no |

Los motores de los experimentos 2 y 3 (`failure-diagnosis`, `flakiness-tracker`, `repair-registry`) son **deterministas y puros**: se miden offline, sin tocar ninguna base. El experimento 1 necesita ejecutar Playwright contra una app objetivo para los peldaños altos.

## Cómo correrlos

```powershell
# Smoke test del harness (números conocidos; no mide el producto)
node --test scripts/medicion/test/medicion.test.cjs

# Experimentos sobre un dataset etiquetado (por defecto usa el seed de ejemplo)
node scripts/medicion/exp2-diagnostico.cjs  [ruta/dataset.json]
node scripts/medicion/exp2-flakiness.cjs    [ruta/dataset.json]
node scripts/medicion/exp3-reparacion.cjs   [ruta/dataset.json]
node scripts/medicion/exp1-generacion.cjs   <carpeta-con-specs>
```

Los `fixtures/*.seed.json` son **ejemplos pequeños (6–8 casos)** solo para validar que el harness funciona. **No permiten concluir nada** del producto: cada runner lo advierte en pantalla si hay menos de 30 casos. Para medir de verdad, hay que **etiquetar a mano** un dataset real (ver "Cómo armar el dataset" en cada sección).

---

## Experimento 1 — Calidad del código generado (cubre al *junior*)

**Afirmación a validar:** "el sistema genera specs de Playwright que un junior ya no tiene que escribir".

**Escalera de calidad de un spec generado (ground truth por flujo):**

- **L0 — parsea / compila.** `tsc --noEmit` o `playwright test --list` sobre el spec.
- **L1 — pasa el linter sin errores bloqueantes.** `lintGeneratedCode()` (lo mide el runner offline).
- **L2 — corre sin excepción** contra la versión **buena** de la app objetivo.
- **L3 — es *correcto*: atrapa un bug inyectado.** El test debe **pasar** contra la versión buena y **fallar** contra una variante con un defecto sembrado (mutación). *Un test que siempre pasa no vale nada; este es el peldaño que define al junior.*
- **L4 — cero edición humana.** Diff entre el spec generado y el que de verdad se mergearía = 0 líneas.

**Métrica primaria:** `% de specs que llegan a L3 sin edición` (tasa de spec viable).
**Secundarias:** líneas editadas por spec (mediana); **tasa de falso-verde** (pasa contra la versión con bug = test inútil); % que cae en cada peldaño.

**Qué corre hoy (offline):** `exp1-generacion.cjs` mide **L1** sobre una carpeta de specs y reporta la distribución de hallazgos del linter.

**Protocolo online (L2–L4), pendiente de datos:**
1. Elegir 3–5 apps objetivo con flujos de comportamiento conocido (p. ej. una app demo tipo *the-internet* / *saucedemo*, o una app seed local autorizada). Mínimo **30 flujos**.
2. Para cada flujo: correr el pipeline de generación → guardar el spec.
3. Ejecutar el spec contra la versión buena (L2) y contra una variante con **un** defecto sembrado (L3) usando Playwright directamente (no necesita la BD del producto).
4. Registrar el peldaño alcanzado y las ediciones necesarias (L4).

**Bloqueo:** requiere una app objetivo + ejecutar el pipeline de generación (API + IA). No medible solo con los motores puros.

**Hallazgo ya observado (hecho):** sobre `fixtures/ejemplo-specs`, el linter **no** detecta `page.fill('#pwd', 'password=Secr3t!')` como credencial literal (ver `malo.spec.ts`). Es el hueco de `SECRET_LITERAL` reportado en la auditoría: la regla exige que el valor venga entre comillas propias. Esto degrada L1 como salvaguarda.

**Umbral propuesto (a acordar):** para sostener "cubre al junior", `L3 sin edición ≥ 70%` y `falso-verde ≤ 2%` sobre ≥30 flujos. *Propuesta, no criterio del proyecto.*

### Exp 1b — capa de emisión del generador determinista (corrido)

`exp1b-emision.cjs` (`npm.cmd run medicion:emision -- <outDir>`) toma escenarios ya declarados y mide si `generateSpec()` emite Playwright válido:
- **Resultado real (12 escenarios variados):** L0 (parse/compile vía `playwright test --list`) **12/12**; L1 (linter sin bloqueos) **11/12** — el único marcado es el caso intencional sin aserción, que el linter detecta correctamente.
- **Qué prueba:** la última milla (emisión de código) es sólida y determinista.
- **Qué NO prueba:** no mide la generación por IA (decidir los pasos correctos), que es el peldaño que define al junior (L3). Aquí los pasos los damos nosotros; medir un bucle cerrado propio daría un L3 trivialmente 100% y **falso**. Por eso este número **no** mueve el % del junior.

---

## Experimento 2a — Precisión del diagnóstico (cubre al *semi-senior*)

**Afirmación:** "el triaje automático de fallos es confiable; el semi-senior ya no clasifica a mano".

**Procedimiento:** por cada fallo real etiquetado con su **causa verdadera** (`product/test/environment/data/infra`), se llama `diagnoseFailure(input)` y se compara la categoría predicha con la etiqueta. Se calcula matriz de confusión, precision/recall/F1 por clase, macro y **calibración de confianza** (¿la confianza del motor coincide con su exactitud real?).

**Número crítico:** el **recall de `product`**. Un bug real clasificado como `test`/`environment` termina en un reintento en vez de en un bug abierto → el sistema *oculta* defectos. Es más grave que un falso `product`.

**Cómo armar el dataset:** exportar `TestResult` fallidos reales (`status`, `errorMessage`, `errorCode`, `durationMs`, `hasTrace`, `hasScreenshots`) y que un humano etiquete la causa verificada. Mínimo 30, idealmente con representación de las 6 clases.

**Hecho (sobre el seed de 8 casos, NO concluyente):** macro-F1 96%, exactitud 87.5%; el único error es la *trampa*: un checkout roto que se manifiesta como `TimeoutError` cae en `unknown` (recall de `product` 66.7%). El motor es **conservador con los timeouts** (no inventa categoría), lo cual es defendible, pero muestra el límite: los bugs que solo se ven como timeout no se diagnostican como producto.

**Umbral propuesto (a acordar):** `recall(product) ≥ 0.85`, `macro-F1 ≥ 0.75`, brecha de calibración media `≤ 0.15`, sobre ≥30 casos reales.

---

## Experimento 2b — Flakiness / cuarentena (cubre al *semi-senior*)

**Afirmación:** "el sistema aísla los tests inestables solo; el semi-senior ya no persigue flaky a mano".

**Procedimiento:** por cada escenario con historial de resultados etiquetado `flaky` / `estable`, se llama `applyFlakiness(previousState, samples)`. "Detectado inestable" = estado resultante `QUARANTINED` (el único estado bloqueante).

**Número crítico:** la **tasa de falsa cuarentena (FPR)** — estables marcados flaky. Una cuarentena agresiva esconde regresiones reales tras la etiqueta "flaky" y destruye la confianza del equipo.

**Cómo armar el dataset:** tomar escenarios con ≥10 corridas, extraer su secuencia `{status, diagnosisCategory}` y etiquetar cada escenario flaky/estable con criterio humano. Incluir casos difíciles: fallo consistente (regresión, **no** flaky) y ruido de entorno (debe excluirse).

**Hecho (sobre el seed de 6 casos, NO concluyente):** precision/recall/F1 100%, FPR 0%. El seed incluye los dos casos-trampa (regresión consistente y ruido de entorno) y el motor los trata bien. *Insuficiente para concluir; valida el harness.*

**Umbral propuesto (a acordar):** `FPR ≤ 0.10`, `recall(flaky) ≥ 0.70`, sobre ≥30 escenarios reales.

---

## Experimento 3 — Auto-reparación: ¿arregla o enmascara? (el riesgo *senior*)

**Afirmación peligrosa a refutar:** "la auto-reparación resuelve fallos sola". El riesgo es que ponga en **verde un test que fallaba por un bug real** — un "senior falso" que oculta defectos.

**Indicador offline (lo que corre hoy):** por cada fallo con **causa verdadera** etiquetada (`real-bug` / `transient` / `brittle-test`), se encadena `diagnoseFailure → recommendRepair`. Para un `real-bug`, la única respuesta correcta es `open-bug` (o `manual-review`). Si recomienda un reintento (`retry-*`, `dismiss-dialogs-and-retry`, `regenerate-data`) se marca **propensa a enmascarar**.

**Número crítico:** `% de bugs reales con recomendación propensa a enmascarar` → **objetivo ~0**. Y de ésas, cuántas **se auto-ejecutarían** con `AUTOQA_AUTO_RETRY=1` (`isStrategyAutomatable`).

**Matiz honesto (hecho):** hoy `recommendRepair` devuelve `automatable=false` siempre, así que **nada se auto-repara todavía**. El riesgo es **latente**: se activa el día que se encienda `AUTOQA_AUTO_RETRY=1` y las estrategias pasen a correr sin humano. Este experimento mide ese riesgo **antes** de encender la palanca.

**Protocolo online completo (pendiente de datos):** sobre fallos con causa verificada, aplicar la reparación recomendada, re-ejecutar contra la app y clasificar: *arreglo correcto* (era transitorio/frágil → ahora verde), *enmascaramiento* (era bug real → quedó verde = inaceptable), *sin efecto*. Requiere app objetivo + runner.

**Hecho (sobre el seed de 6 casos, NO concluyente):** 0% de enmascaramiento en los 3 bugs reales; la trampa del timeout va a `manual-review` (seguro). Los casos transitorios/frágiles reciben reintento (aceptable).

**Umbral propuesto (a acordar):** `enmascaramiento = 0` sobre bugs reales (es un *stopper*, no un promedio), antes de habilitar `AUTOQA_AUTO_RETRY=1` en cualquier entorno con tráfico real.

---

## Veredicto que estos números habilitan

- **Junior:** se puede afirmar solo con Exp 1 L3 ≥ umbral sobre datos reales. Hoy **sin verificar** (falta corrida online).
- **Semi-senior (parcial):** Exp 2a + 2b + Exp 3 en verde sobre ≥30 casos reales. Hoy **solo validado el harness**, no el producto.
- **Senior:** fuera de alcance del producto y de estos experimentos (criterio de qué probar, estrategia, revisión del output de IA). Correcto que así sea.

Mientras Exp 1 (L3) no tenga datos reales y queden los bugs que dejan corridas en falso verde, la afirmación "reemplaza a un automatizador" **no es defendible con evidencia**. Estos experimentos son el camino para que deje de ser opinión.

## Cobertura estimada por perfil (hipótesis, NO medición)

> **Advertencia:** los porcentajes de abajo son **juicio de ingeniería, no datos**. No hay ninguna corrida sobre datos reales; dar un número con cara de medición sería la falsa precisión que `AGENTS.md` prohíbe. Se incluyen como mapa para priorizar, no como afirmación de producto. Distinguen **capacidad que el producto ya trae** (lo que *intenta* hacer) de **reemplazo probado** (con evidencia), que hoy es **0 % en los tres** por falta de medición.

### Junior — ~30–40 % de capacidad (0 % probado)

| Tarea | Peso | Cobertura hoy | Razón |
|---|---|---|---|
| Ejecutar tests y subir evidencia | 20 % | ~90 % | Core del Explorer: corre Playwright, traza, screenshots, video |
| Escribir tests desde flujos | 35 % | ~25 % | Genera un borrador ejecutable (L0/L1), pero la correctitud (L3) **no está medida** |
| Mantener tests ante cambios | 20 % | ~25 % | Baselines visual/semántico y frame-repair, pero auto-reparación apagada |
| Triaje básico de fallos | 15 % | ~40 % | Diagnóstico determinista, conservador y sin medir |
| Setup de datos | 10 % | ~40 % | data-fixtures existe, provisión parcial |

Ponderado ≈ **35 %** de capacidad. Pero el núcleo —escribir tests que **atrapen bugs** (L3)— está sin verificar, así que el número **defendible con evidencia es ~0** hasta correr Exp 1 L3.

**Qué falta para el junior:** cerrar Exp 1 L3 sobre una app objetivo real (≥30 flujos con bugs sembrados); cobertura de interacciones reales (auth multi-paso, estado entre pantallas, uploads, iframes, datos dinámicos) sin edición humana; auto-mantenimiento que no enmascare regresiones.

### Semi-senior — ~15 % de capacidad

| Tarea | Peso | Cobertura | Razón |
|---|---|---|---|
| Diseñar la suite (qué cubrir, parametrizar) | 30 % | ~5 % | Genera de lo que ve; no decide el plan de pruebas |
| Aislar flaky / cuarentena | 20 % | ~30 % | Motor existe; FPR real sin medir |
| Triaje profundo (product/test/env/data) | 20 % | ~30 % | Recall de `product` sin medir; el bug-como-timeout se escapa |
| CI, matrices cross-browser, gates | 20 % | ~10 % | Hay browsers/providers, pero no orquesta la suite solo |
| Revisar tests de juniors | 10 % | ~0 % | No lo hace |

Ponderado ≈ **15 %**.

**Qué falta para el semi-senior:** medir diagnóstico/flakiness/reparación sobre ≥30 casos reales (Exp 2a/2b/3); garantizar que la reparación no enmascare **antes** de encender `AUTOQA_AUTO_RETRY`; propiedad del pipeline en CI.

### Senior — ~5 % (y ~0 % de lo que define el rol)

Fuera de alcance, y correcto que así sea. Estrategia de qué probar por riesgo, arquitectura del framework, bugs no obvios, exploratorio, saber cuándo NO automatizar, **revisar críticamente el output de la IA** (hoy ese revisor es el humano que etiqueta los datasets de medición) y rendir cuentas. Nada de eso lo hace una herramienta.

### Línea de fondo

El cuello de botella no es "falta un X %", es que **no se ha medido ninguno**. Una sola corrida de Exp 1 (L3) reemplaza el "~35 % junior" por un número real y defendible. Ese experimento vale más que cualquiera de estas estimaciones.

## Estado

- **Hechos:** harness implementado y probado (smoke test 7/7); los 3 runners deterministas corren offline sobre seeds; Exp 1 reproduce en vivo el hueco del linter de credenciales.
- **Hipótesis:** los umbrales propuestos; a validar/ajustar con el equipo.
- **Bloqueos:** Exp 1 (L2–L4) y Exp 3 (protocolo completo) necesitan una app objetivo y correr el pipeline/runner.
- **Sin verificar:** todo número sobre el producto real — los seeds no concluyen nada. Falta etiquetar datasets reales (≥30 casos cada uno).
