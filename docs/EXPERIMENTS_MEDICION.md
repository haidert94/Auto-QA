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
npm.cmd run test:medicion

# Experimentos sobre un dataset etiquetado (por defecto usa el seed de ejemplo)
node scripts/medicion/exp2-diagnostico.cjs  [ruta/dataset.json]
node scripts/medicion/exp2-flakiness.cjs    [ruta/dataset.json]
node scripts/medicion/exp3-reparacion.cjs   [ruta/dataset.json]
node scripts/medicion/exp1-generacion.cjs   <carpeta-con-specs>

# Exp 1 L2/L3: levanta la app objetivo y sus mutantes, y mide si los specs
# atrapan el bug sembrado. Necesita el manifiesto y la app; ver Experimento 1.
npm.cmd run medicion:l3 -- <manifiesto.json>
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

**Protocolo online (L2–L4):** lo corre `exp1-l3.cjs` (`npm.cmd run medicion:l3 -- <manifiesto.json>`).

1. Elegir una app objetivo con flujos de comportamiento conocido y **código que podamos modificar**. Mínimo **30 flujos**.
2. Para cada flujo: correr el pipeline de generación → guardar el spec.
3. Sembrar **un** defecto de comportamiento por flujo, cada uno en su propia variante.
4. Correr `medicion:l3`. Levanta la versión buena una vez, pasa todos los specs, y después levanta una mutante por flujo. Clasifica cada flujo en el peldaño más alto que alcanzó.
5. Revisar cada spec a mano y anotar `editedLines` en el manifiesto. L4 no se puede inferir de una corrida: lo aporta quien revisaría el spec antes de mergearlo.

**La mutante tiene que vivir en el MISMO origen que la buena.** No es una preferencia de diseño, es una restricción del código: `generateHarnessedSpec` hornea `test.use({ baseURL: '…' })` como literal y además inyecta un filtro de requests con el allowlist de hosts del entorno. Un spec apuntado a un segundo host no solo ignoraría el baseURL — su propio url-guard bloquearía la mutante, el spec fallaría, y ese fallo se leería como "atrapó el bug". Sería un L3 falso, que es exactamente lo que el experimento existe para no producir. Por eso el protocolo levanta **una variante a la vez** en el mismo `host:puerto`, y el runner se niega a correr si el manifiesto declara otro origen.

Consecuencia práctica: **una demo pública hosteada (saucedemo, the-internet) sirve para L2, no para L3**, porque no podemos sembrarle un defecto. La app objetivo tiene que ser una que corramos nosotros en dos variantes.

**Lo que el runner no da por bueno:**
- Pasar contra la buena sin poder ejecutar la mutante **no** cuenta como L3: sin la mutante no hay evidencia de que el test discrimine, y contarlo inflaría la métrica principal con casos no medidos.
- Fallar contra la versión buena se queda en L2 y se reporta como "el spec está mal, no la app".
- El **falso verde** (pasa también contra la mutante) se mide sobre los specs que llegaron a ejecutarse contra la mutante, no sobre el total: sobre el total, añadir specs que ni compilan bajaría la tasa y haría parecer más seguro un generador peor.
- Con menos de 30 flujos el informe lo dice en pantalla y el resultado no es concluyente.

**Formato del manifiesto:** `scripts/medicion/fixtures/exp1-l3.seed.json` es un ejemplo de 3 flujos para validar el arnés. Campos: `targetOrigin`, `goodCommand`, `flows[].id`, `flows[].spec`, `flows[].mutantCommand`, `flows[].editedLines` (`null` = sin etiquetar).

#### La app objetivo: «Tienda Pedal»

Una tienda pequeña escrita para este experimento, en `scripts/medicion/objetivo/`. Node puro, sin dependencias, sin JavaScript de cliente: cada acción es un POST con redirección 303, así que el estado de la página es función de la URL y de la cookie. Esa austeridad quita del medio los fallos intermitentes, que el informe no sabe distinguir de un spec malo.

- **30 flujos** de comportamiento conocido: autenticación, catálogo y búsqueda, carrito, checkout, cuenta, boletín, contacto y una ruta de estado.
- **30 defectos sembrados**, uno por flujo, en `objetivo/defectos.js`. El mismo binario sirve la buena y las mutantes: `--bug=<id>`, una cada vez. Con un id que no esté en el registro **el proceso no arranca**, a propósito: si arrancara serviría la versión buena creyéndose mutante, el spec pasaría contra ella y el informe lo llamaría falso verde, acusando al generador de un problema del manifiesto.
- **Requisitos:** `scripts/medicion/fixtures/tienda-pedal-requisitos.csv`, RF-01..RF-30, uno por flujo y en el mismo orden. Es lo que se sube a AutoQA para generar. Declara la categoría «Funcional web» por fila, y el revisor documental no le ve ningún otro tipo: así genera un solo agente y la medición mide a ese agente.
- **Manifiesto:** `scripts/medicion/fixtures/exp1-l3.tienda-pedal.json`.
- **Tierra firme:** `scripts/medicion/test/app-objetivo.test.cjs` comprueba, flujo por flujo y sin navegador, que la invariante **se cumple** contra la buena y **no se cumple** con su defecto. Sin eso el experimento no es creíble en ninguna de las dos direcciones: un defecto que no se nota produce falsos verdes que culpan al generador, y un defecto que rompe la app entera sube L3 con aciertos que no son aciertos. Hay además tres comprobaciones de consistencia entre registro, servidor y manifiesto, para que un id mal escrito salte ahí y no en forma de métrica envenenada.
- **Sonda de navegador:** `app-objetivo.e2e.cjs` (fuera del glob de CI). Tres flujos y una mutante, solo para verificar que la app se conduce con un navegador de verdad. **No es medición:** escribir nosotros los 30 specs sería el bucle cerrado de Exp 1b y daría un L3 trivialmente perfecto y falso.

**Sesgo conocido y declarado:** la app está construida para ser fácil de localizar — cada elemento lleva a la vez `id`, `name`, `<label for>` y texto visible claro. Es deliberado: sin exploración previa el generador no tiene inventario de elementos, y con varias pistas apuntando al mismo sitio un fallo en L2 señala el razonamiento del modelo y no la lotería del selector. Pero significa que el número que salga mide al generador **sobre una app bien construida**, que es el caso optimista. Una app real con `div`s anónimos daría peor.

#### Tres restricciones del propio producto que condicionan la corrida

Salieron de leer el código, no de suponer, y las tres cambian el resultado si se ignoran:

1. **El origen no puede llevar puerto ni ser una IP literal.** El spec generado hornea su propio url-guard (`generateHarnessedSpec`) y ese guard corta toda URL con `port` no vacío o con hostname IPv4, en **todas** las peticiones, incluida la primera navegación. Servir la app en `http://127.0.0.1:4700` —como sugería el ejemplo del manifiesto semilla— haría fallar los 30 specs contra la versión **buena**, y el informe lo leería como «el spec está mal, no la app». De ahí que el manifiesto use un nombre de host en el puerto 80.
2. **El entorno necesita la escritura autorizada.** Ese mismo guard aborta cualquier petición que no sea GET/HEAD/OPTIONS si el entorno no trae `allowWrites`. Sin eso no se envía ni un formulario y todo flujo con POST muere antes de empezar. Las redirecciones tras POST tienen que ser 303 (un 307 también se aborta); la app ya redirige siempre con 303.
3. **Las credenciales literales las bloquea el linter.** `SECRET_LITERAL` marca `error:hardcoded-secret` cuando ve una clave sensible seguida de `:` o `=` y un valor, y eso deja el spec en L0. Las formas que un spec de login produce normalmente —`page.fill('#password', 'Vuelta2026')`, o el paso DSL como comentario— **no** disparan la regla (comprobado contra el linter real); la que sí la dispara es escribir `contraseña: Vuelta2026`. Por eso los criterios del CSV nombran la credencial sin dos puntos, y hay una prueba que falla si alguien los reescribe en esa forma. Aun así el riesgo no es cero: si el modelo escribe esa forma por su cuenta, ese flujo cae a L0 por el linter y no por su razonamiento. Hay que leerlo así en el informe.

#### Dónde se sirve la app

**En la máquina de medición, como `http://localhost`.** Es lo que declara el manifiesto. Tres detalles verificados el 2026-12-04, cada uno de los cuales habría costado una corrida entera:

- El puerto 80 se liga en Windows **sin privilegios de administrador**, así que no hace falta nada especial para cumplir la regla de «hostname sin puerto».
- `http://objetivo.localhost` **no sirve**, aunque parezca más limpio: Chromium resuelve cualquier `algo.localhost` por su cuenta, pero Node no —`dns.lookup('objetivo.localhost')` da `ENOTFOUND` en Windows—, y `startVariant` sondea el origen con `http.request` antes de pasarle ningún spec. La corrida abortaría con «la variante no respondió» sin medir ni un flujo. Lo mismo vale para un nombre en el archivo `hosts` si la máquina que mide no es la que lo tiene. Hay una prueba que rechaza esos nombres en el manifiesto.
- La variante tiene que ligar **`0.0.0.0`** (el valor por omisión). Con `::`, la sonda del arnés no la encuentra.

**No en el VPS del worker.** `EXPLORER_DEPLOY.md` lo dice y la razón no es de estilo: Chromium corre ahí **sin sandbox** a propósito, así que el aislamiento lo da la máquina, y lo que acota el riesgo es que el VPS no tenga nada más. Un escape del navegador llega al usuario `autoqa` y de ahí a `DATABASE_URL` y `AUTOQA_SECRET_KEY`. Poner ahí una app con defectos sembrados, que además ese mismo Chromium va a recorrer, es exactamente la mezcla que ese documento prohíbe.

**Consecuencia: la primera corrida va sin exploración previa.** El guard asíncrono de `url-guard` resuelve DNS y rechaza loopback, así que el explorador no puede recorrer una app local y `elementInventory` llega vacío a los agentes. Degradan con gracia, pero el modelo escribe los selectores a ciegas. El número que salga es un **piso**, no el número del producto: la configuración real incluye exploración. Si el piso ya pasa el umbral, la pregunta está resuelta sin exponer nada; si no lo pasa, hace falta repetirlo con exploración —y eso pide un host público en una máquina **distinta** de la del worker— antes de concluir nada sobre el modelo, porque un L2 alto sin inventario puede ser lotería de selectores y no razonamiento.

**Estado:** el arnés está implementado y probado (29 pruebas, incluido el arranque y la parada reales de una variante contra un servidor de juguete). La app objetivo, sus 30 mutantes y el documento de requisitos ya existen y están verificados (68 pruebas). Falta **correr el pipeline de generación con una API key de IA** y traer los 30 specs a `scripts/medicion/specs-generados/`. **Sin eso, Exp 1 L3 sigue sin dato.**

**Bloqueo:** pipeline de generación (proyecto en AutoQA con el entorno apuntando a la app y la escritura autorizada + IA). Ya no falta la app objetivo.

**Hallazgo corregido (verificado 2026-12-03):** este doc decía que el linter **no** detectaba `page.fill('#pwd', 'password=Secr3t!')` como credencial literal. Ya lo detecta: el regex `SECRET_LITERAL` de `spec-linter.ts` cubre tanto `clave="valor"` como `clave=valor` pegado dentro de un string, y `malo.spec.ts` sale con `error:hardcoded-secret`. L1 sí está haciendo de salvaguarda en ese caso. La afirmación anterior quedó desfasada tras el ensanche de la regla (commit d4cffdb).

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

- **Hechos:** harness implementado y probado; los 3 runners deterministas corren offline sobre seeds. El runner de Exp 1 L2/L3 (`exp1-l3.cjs`) está implementado y probado, incluido el arranque y la parada reales de una variante. El hueco del linter de credenciales que este doc reportaba está cerrado y verificado. La app objetivo de Exp 1 («Tienda Pedal», `scripts/medicion/objetivo/`) existe: 30 flujos, 30 defectos sembrados y el documento de requisitos RF-01..RF-30, con 68 pruebas que comprueban que cada invariante se cumple contra la buena y se rompe contra su mutante.
- **Hipótesis:** los umbrales propuestos; a validar/ajustar con el equipo.
- **Bloqueos:** Exp 1 (L2–L4) y Exp 3 (protocolo completo) necesitan **correr el pipeline de generación con una API key de IA** sobre la app objetivo, sabiendo que la primera corrida va sin exploración previa y por tanto da un piso, no el número del producto (ver Experimento 1). Ya no faltan ni el runner ni la app: falta el dato.
- **Sin verificar:** todo número sobre el producto real — los seeds no concluyen nada. Falta etiquetar datasets reales (≥30 casos cada uno).
