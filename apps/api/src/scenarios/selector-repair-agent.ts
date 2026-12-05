// Proponedor de reparación de selector. Dado el paso que falló por
// selector-not-found o strict-mode, busca ese mismo elemento en el inventario
// de la exploración más reciente y propone el locator alternativo.
//
// Mismo contrato que frame-repair-agent.ts, que es lo único que reescribía una
// automatización después de un fallo: cambia SOLO el locator del paso que
// falló, conserva datos, aserciones y el resto de los pasos tal cual,
// regenera el spec, le pasa el linter completo y devuelve null si hay
// cualquier issue bloqueante. Puro: ni BD ni red. El inventario llega ya
// condensado (buildElementInventoryContext) desde quien sí consulta.
//
// El runner NO aplica nada: propone, y la propuesta se persiste en
// TestResult.diagnosis.repair.selector para que la interfaz la muestre.
// repair-selector sigue fuera de RUNNER_EXECUTABLE en repair-registry.ts, así
// que ningún reintento automático la ejecuta. Aplicarla es un clic de una
// persona que ya la leyó: applySelectorRepair(), al final de este fichero,
// con las mismas guardas y el mismo linter que la propuesta.
//
// ───────────────────────────── EMPAREJAMIENTO ─────────────────────────────
//
// El selector que falló no sirve como clave de búsqueda: por definición no
// resuelve ningún elemento de la página. Pero sus TOKENS sí son evidencia, y
// hay dos fuentes independientes, en este orden de fuerza:
//
//   1. Afinidad de selector. El caso real más frecuente es un testid o un
//      name redecorado: [data-testid="pay-now"] pasa a
//      [data-testid="pay-now-button"]. Un candidato encaja si su conjunto de
//      tokens y el del selector fallido están en relación de contención (uno
//      contiene al otro). "pay now" ⊂ "pay now button" encaja; "user menu"
//      frente a "user settings" no, porque ninguno contiene al otro aunque
//      compartan "user". Es evidencia fuerte: dos nombres en relación de
//      contención no coinciden por casualidad.
//
//   2. Prosa del escenario. Si la afinidad no resuelve, se usa el texto del
//      paso (`action` y `expected`), que es lo único que describe el elemento
//      sin depender del selector. Un candidato encaja si alguno de sus tokens
//      aparece como palabra completa en la prosa. Se compara por tokens y no
//      por frase entera porque el inventario suele traer el handle decorado
//      ("btn-continuar" frente a "pulsa el botón Continuar").
//
// En las dos fuentes la regla es la MISMA y no se negocia: tiene que encajar
// exactamente UN candidato. Cero candidatos o dos descartan la propuesta. Una
// reparación equivocada es peor que ninguna, porque convierte un fallo honesto
// en un falso verde; que el inventario deduplique una línea por elemento
// (formatElementLine elige un solo selector por elemento) hace que dos
// candidatos signifiquen dos elementos distintos, no el mismo visto dos veces.
//
// Qué deja fuera a propósito:
//   - Testids en inglés contra casos escritos en castellano: sin tokens
//     compartidos no hay propuesta. Lo cubre la fuente 1 cuando el nombre se
//     redecora, y nada cuando el nombre cambia de idioma.
//   - Elementos que el inventario no vio (la exploración no llegó a esa
//     página, o el elemento solo aparece tras una interacción previa).
//   - Pasos cuyo verbo no resuelve a un elemento del inventario.
//   - En la fuente de prosa, los tokens de menos de 4 caracteres y las
//     palabras de mobiliario de UI ("boton", "campo", "input"...). Ver
//     proseTokens() para por qué ese filtro NO se aplica a la fuente 1.
import { FRAME_LOCATOR_OPERATIONS, generateSharedSteps, generateSpec, type GeneratorStep } from './playwright-generator';
import type { PreparedAutomation } from './automation-agent';
import { hasBlockingIssue, lintGeneratedCode, lintPreparedSteps } from './spec-linter';
import { inventoryCandidates, type InventoryCandidate } from '../automation/element-inventory';

// Verbos reparables, agrupados por operación. Un click sigue siendo un click:
// lo que cambia es la pista con la que se localiza el elemento, y el
// inventario puede preferir el texto visible (click-text) al selector CSS
// (click) porque su prioridad de estabilidad lo manda. Cambiar de click a
// fill sería cambiar lo que hace el paso, y eso no lo decide una reparación.
const CLICK_VERBS: ReadonlySet<string> = new Set(['click', 'click-text']);
const FILL_VERBS: ReadonlySet<string> = new Set(['fill', 'fill-label']);

// Mismo guardarraíl que isValidTarget() en automation-agent.ts, que no se
// exporta: un objetivo con caracteres de control o kilométrico no entra en el
// spec por esta puerta tampoco. Las clases Unicode cubren los controles C0 y
// C1 y los separadores de línea y de párrafo: el mismo conjunto de allí más
// los C1.
const UNSAFE_TARGET = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const MAX_TARGET_LENGTH = 1000;

const MIN_PROSE_TOKEN_LENGTH = 4;
// Mobiliario de UI: aparece en casi cualquier caso y no identifica elemento.
const GENERIC_TOKENS: ReadonlySet<string> = new Set([
  'boton', 'button', 'campo', 'field', 'input', 'enlace', 'link', 'texto',
  'text', 'valor', 'value', 'item', 'elemento', 'element', 'page', 'pagina',
  'formulario', 'form', 'label', 'etiqueta', 'click', 'pulsa', 'pulsar',
]);

const ATTRIBUTE_TARGET = /\[[A-Za-z-]+\s*[~^$*|]?=\s*"((?:[^"\\]|\\.)*)"\]/g;

const EVIDENCE_LABEL: Record<SelectorRepairEvidence, string> = {
  'selector-affinity': 'por afinidad con el selector que falló',
  'scenario-prose': 'por el texto del paso del escenario',
};

// De dónde sale el inventario. Obligatorio a propósito: sin esto una
// propuesta comprobada y una basada en un mapa obsoleto se ven idénticas.
//
//   live-page    El spec volcó los elementos de la página en el momento del
//                fallo y contó cuántos resuelve cada pista; solo entran los
//                que resolvían exactamente uno. Es lo que hace una persona
//                al abrir el inspector cuando una prueba falla.
//   exploration  El inventario de la última exploración COMPLETED del
//                entorno. No acota la antigüedad: filtra por proyecto,
//                entorno y estado, y ordena por finishedAt desc, así que una
//                exploración de hace meses entra igual. Poner un límite de
//                frescura es decisión de producto; decir de qué mapa viene la
//                propuesta, no.
export type ExplorationSource = {
  kind: 'exploration';
  id: string;
  finishedAt: Date | string | null;
};

export type LivePageSource = {
  kind: 'live-page';
  capturedAt?: Date | string | null;
};

export type InventorySource = ExplorationSource | LivePageSource;

// La procedencia ya normalizada, tal como se persiste y como la lee la
// interfaz: las fechas en ISO o null.
export type StoredSource =
  | { kind: 'exploration'; id: string; finishedAt: string | null }
  | { kind: 'live-page'; capturedAt: string | null };

export type SelectorRepairEvidence = 'selector-affinity' | 'scenario-prose';

export type SelectorRepairInput = {
  scenarioId: string;
  // La automatización que se ejecutó y falló.
  automation: PreparedAutomation;
  // Pasos del escenario en prosa, tal como los escribió el QA o el agente de
  // escenarios (readAutomationSteps sobre Scenario.steps). De aquí sale la
  // única descripción del elemento que no depende del selector.
  source: GeneratorStep[];
  // Ordinal del paso de la AUTOMATIZACIÓN que falló.
  failedOrdinal: number;
  // Inventario condensado, por cualquiera de los dos caminos
  // (buildLiveInventoryContext o buildElementInventoryContext). Sin
  // inventario no se propone nada.
  inventory: string | undefined;
  // De dónde salió ese inventario. Se llama así, y no `source`, porque
  // `source` ya son los pasos en prosa del escenario.
  inventorySource: InventorySource;
};

// Lo que se persiste de la propuesta, en TestResult.diagnosis.repair.selector.
// Sin los pasos: son recomputables a partir del ordinal y la acción nueva, y
// guardarlos duplicaría la automatización dentro del diagnóstico de cada
// fallo. Mismo criterio que frame-repair, que persiste {step, frames} y
// reconstruye el resto al aplicar.
export type SelectorRepairHint = {
  ordinal: number;
  previousAction: string;
  action: string;
  // Cuál de las dos fuentes resolvió el emparejamiento. Va en la propuesta
  // para que quien la revise sepa con qué evidencia se eligió.
  evidence: SelectorRepairEvidence;
  // Trazabilidad: de qué inventario salió el locator.
  source: StoredSource;
  rationale: string;
};

export type SelectorRepair = SelectorRepairHint & { steps: GeneratorStep[] };

// Tope del ordinal, el mismo que readFrameRepair: un paso fuera de ese rango
// no viene de una automatización que este producto genere.
const MAX_ORDINAL = 100;
const EVIDENCE_KINDS: ReadonlySet<string> = new Set<SelectorRepairEvidence>(['selector-affinity', 'scenario-prose']);
const MAX_RATIONALE_LENGTH = 1000;

// Lee la propuesta persistida. Viene de una columna Json que escribe el
// worker, así que se valida entera: forma, rango del ordinal, verbos
// reparables y caracteres del objetivo. Una propuesta que no valida se
// descarta —no se repara— porque aplicarla reescribe el código que corre
// contra el entorno del cliente.
export function readSelectorRepair(raw: unknown): SelectorRepairHint | null {
  if (!raw || typeof raw !== 'object') return null;
  const { ordinal, previousAction, action, evidence, rationale } = raw as Partial<SelectorRepairHint>;
  if (typeof ordinal !== 'number' || !Number.isInteger(ordinal) || ordinal < 1 || ordinal > MAX_ORDINAL) return null;
  if (!repairableAction(previousAction) || !repairableAction(action)) return null;
  if (previousAction === action) return null;
  if (typeof evidence !== 'string' || !EVIDENCE_KINDS.has(evidence)) return null;
  const stored = readStoredSource(raw);
  if (!stored) return null;
  return {
    ordinal,
    previousAction: previousAction as string,
    action: action as string,
    evidence: evidence as SelectorRepairEvidence,
    source: stored,
    rationale: typeof rationale === 'string' ? rationale.slice(0, MAX_RATIONALE_LENGTH) : '',
  };
}

// La procedencia, con retrocompatibilidad. Las propuestas que escribió la
// primera versión no llevaban `source`, solo `exploration`: se leen como lo
// que eran, una propuesta sacada del inventario de exploración.
function readStoredSource(raw: object): StoredSource | null {
  const { source, exploration } = raw as { source?: unknown; exploration?: unknown };
  const candidate = (source && typeof source === 'object' ? source : null) as Record<string, unknown> | null;
  const kind = candidate && typeof candidate.kind === 'string' ? candidate.kind : exploration ? 'exploration' : null;
  if (kind === 'live-page') {
    return { kind: 'live-page', capturedAt: isoString(candidate?.capturedAt) };
  }
  if (kind !== 'exploration') return null;
  const legacy = (exploration && typeof exploration === 'object' ? exploration : {}) as Record<string, unknown>;
  const from = candidate && typeof candidate.id === 'string' ? candidate : legacy;
  const id = typeof from.id === 'string' ? from.id.trim() : '';
  if (!id || id.length > 100) return null;
  return { kind: 'exploration', id, finishedAt: isoString(from.finishedAt) };
}

function isoString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 40) : null;
}

// `verbo: objetivo` con un verbo reparable y un objetivo utilizable.
function repairableAction(action: unknown): boolean {
  if (typeof action !== 'string') return false;
  const separator = action.indexOf(':');
  if (separator < 0) return false;
  const verb = action.slice(0, separator).trim().toLowerCase();
  const target = action.slice(separator + 1).trim();
  if (!CLICK_VERBS.has(verb) && !FILL_VERBS.has(verb)) return false;
  return !!target && target.length <= MAX_TARGET_LENGTH && !UNSAFE_TARGET.test(target);
}

export function serializeSelectorRepair(repair: SelectorRepair): Record<string, unknown> {
  return {
    ordinal: repair.ordinal,
    previousAction: repair.previousAction,
    action: repair.action,
    evidence: repair.evidence,
    source: repair.source,
    rationale: repair.rationale,
  };
}

// El paso que estaba en curso cuando el test falló, tal como lo escribe el
// spec (ver FAILED_STEP_FILENAME en frame-diagnostics-source.ts). Solo se usa
// el ordinal: el objetivo y el verbo se leen de la automatización ejecutada,
// que es la fuente de verdad de lo que corrió.
export function readFailedStep(raw: unknown): number | null {
  if (!raw || typeof raw !== 'object') return null;
  const { step } = raw as { step?: unknown };
  return typeof step === 'number' && Number.isInteger(step) && step >= 1 && step <= MAX_ORDINAL ? step : null;
}

export function proposeSelectorRepair(input: SelectorRepairInput): SelectorRepair | null {
  // Sin procedencia la propuesta no sería auditable, y una propuesta que no se
  // puede juzgar no se emite.
  const source = normalizeSource(input.inventorySource);
  if (!source) return null;

  const index = input.automation.steps.findIndex(step => step.ordinal === input.failedOrdinal);
  const failed = input.automation.steps[index];
  if (!failed) return null;

  const separator = failed.action.indexOf(':');
  if (separator < 0) return null;
  const verb = failed.action.slice(0, separator).trim().toLowerCase();
  const failedTarget = failed.action.slice(separator + 1).trim();
  const group = CLICK_VERBS.has(verb) ? CLICK_VERBS : FILL_VERBS.has(verb) ? FILL_VERBS : null;
  if (!group || !failedTarget) return null;

  const listed = inventoryCandidates(input.inventory);
  if (!listed.length) return null;
  // El inventario todavía lista ese mismo locator, así que no se propone
  // nada. Lo que eso significa depende de la procedencia, y por eso la
  // procedencia no es decorativa:
  //   live-page    el locator resolvía exactamente un elemento en la página
  //                cuando el test falló. Entonces el selector NO estaba
  //                equivocado y el fallo era otra cosa —render lento,
  //                elemento tapado, estado previo—, que es justo lo que un
  //                reintento con más margen puede resolver y una reparación
  //                de locator no.
  //   exploration  solo dice que ese mapa no tiene nada mejor que ofrecer
  //                para este paso. No prueba que el elemento siga en la
  //                página, porque el mapa puede ser viejo.
  if (listed.some(candidate => candidate.verb === verb && candidate.target === failedTarget)) return null;

  const candidates = listed.filter(candidate => group.has(candidate.verb));
  if (!candidates.length) return null;

  const picked = pickCandidate(candidates, targetHandle(verb, failedTarget), proseFor(input, index));
  if (!picked) return null;

  const action = picked.candidate.verb + ': ' + picked.candidate.target;
  const steps = rewriteLocator(input.scenarioId, input.automation, index, action);
  if (!steps) return null;

  return {
    ordinal: failed.ordinal,
    previousAction: failed.action,
    action,
    evidence: picked.evidence,
    source,
    rationale: rationaleFor(source, picked.evidence),
    steps,
  };
}

// La procedencia del inventario, normalizada; null si no es auditable.
function normalizeSource(source: InventorySource | undefined): StoredSource | null {
  if (source?.kind === 'live-page') {
    return { kind: 'live-page', capturedAt: isoDate(source.capturedAt ?? null) };
  }
  if (source?.kind !== 'exploration') return null;
  const id = source.id?.trim();
  if (!id) return null;
  return { kind: 'exploration', id, finishedAt: isoDate(source.finishedAt) };
}

// El motivo que se guarda y se muestra. Dice qué se comprobó y qué no, y los
// dos caminos no afirman lo mismo: uno vio la página, el otro leyó un mapa.
function rationaleFor(source: StoredSource, evidence: SelectorRepairEvidence): string {
  const matched = ', emparejado ' + EVIDENCE_LABEL[evidence] + '.';
  if (source.kind === 'live-page') {
    return 'Locator tomado de la página en el momento del fallo'
      + (source.capturedAt ? ' (' + source.capturedAt + ')' : '')
      + matched
      + ' Resolvía exactamente un elemento en esa página, así que el locator existe; lo que no prueba es que el paso deba actuar sobre ese elemento: eso lo decide quien revisa.';
  }
  return 'Locator tomado del inventario de la exploración ' + source.id
    + (source.finishedAt ? ', terminada el ' + source.finishedAt : ', sin fecha de fin registrada')
    + matched
    + ' El inventario no acota su antigüedad: comprobar que la exploración es suficientemente reciente antes de aplicar la propuesta.';
}

// Aplica una propuesta ya leída y validada sobre la automatización ACTUAL del
// escenario. Es el camino del botón de la interfaz, y pasa por las mismas
// guardas y el mismo linter que el proponedor —no da por bueno lo persistido—
// porque entre proponer y aplicar pudo cambiar el escenario.
//
// Exige que el paso siga teniendo la acción que falló: si ya no la tiene,
// alguien lo editó y aplicar pisaría ese cambio. La igualdad de firma que
// comprueba el llamador (runs.service) cubre el caso general; esto cubre el
// paso concreto y no depende de que el llamador lo haga.
export function applySelectorRepair(
  scenarioId: string, automation: PreparedAutomation, hint: SelectorRepairHint,
): GeneratorStep[] | null {
  const index = automation.steps.findIndex(step => step.ordinal === hint.ordinal);
  if (index < 0 || automation.steps[index].action !== hint.previousAction) return null;
  return rewriteLocator(scenarioId, automation, index, hint.action);
}

// Cambia SOLO el locator del paso `index` y devuelve los pasos nuevos, o null
// si la reescritura no es segura. Única puerta por la que pasan tanto la
// propuesta como su aplicación, para que las guardas no se separen.
function rewriteLocator(
  scenarioId: string, automation: PreparedAutomation, index: number, action: string,
): GeneratorStep[] | null {
  const failed = automation.steps[index];
  if (!failed || action === failed.action) return null;
  const separator = action.indexOf(':');
  if (separator < 0) return null;
  const verb = action.slice(0, separator).trim().toLowerCase();
  const target = action.slice(separator + 1).trim();
  if (!target || UNSAFE_TARGET.test(target) || target.length > MAX_TARGET_LENGTH) return null;

  // El verbo nuevo tiene que ser del mismo grupo que el viejo: un click sigue
  // siendo un click y un fill un fill. Lo que cambia es la pista con la que se
  // localiza el elemento (el inventario puede preferir el texto visible al
  // selector CSS), nunca lo que el paso hace.
  const previous = failed.action.slice(0, failed.action.indexOf(':')).trim().toLowerCase();
  const group = CLICK_VERBS.has(previous) ? CLICK_VERBS : FILL_VERBS.has(previous) ? FILL_VERBS : null;
  if (!group || !group.has(verb)) return null;
  // Un fallback tiene que llevar el mismo verbo que la acción principal
  // (readFallbacks lo exige para emitir locator.or()). Si el locator nuevo
  // cambia de verbo, los fallbacks del paso dejarían de corresponder, y
  // tocarlos sería cambiar más que el locator: no se reescribe.
  if (verb !== previous && failed.fallbacks?.length) return null;
  // Un paso dentro de un iframe solo se puede reescribir a un verbo que
  // acepte frameLocator. Hoy los cuatro verbos reparables están en la lista;
  // la guarda está para que ampliarla no abra un agujero en silencio.
  if (failed.frames?.length && !FRAME_LOCATOR_OPERATIONS.includes(verb)) return null;

  // Solo cambia el locator. Los datos, el texto esperado, la ruta del iframe,
  // los fallbacks, el ámbito de pestaña y los demás pasos se conservan
  // exactamente como en la automatización que se ejecutó.
  const steps = automation.steps.map((step, position) => position === index ? { ...step, action } : step);
  const spec = generateSpec({ id: scenarioId, title: automation.title, steps }, true);
  const issues = [
    ...lintPreparedSteps(steps),
    ...lintGeneratedCode(spec, steps.some(step => step.action.startsWith('expect-'))),
    ...lintGeneratedCode(generateSharedSteps(steps)),
  ];
  return hasBlockingIssue(issues) ? null : steps;
}

// Las dos fuentes de evidencia, en orden. La afinidad de selector gana cuando
// resuelve sola; si es ambigua (dos candidatos) NO se cae a la prosa, porque
// dos nombres parecidos significan que hay dos elementos candidatos reales y
// elegir uno por otra vía sería adivinar.
function pickCandidate(
  candidates: InventoryCandidate[], failedHandle: string, prose: string,
): { candidate: InventoryCandidate; evidence: SelectorRepairEvidence } | null {
  const failed = tokensOf(failedHandle);
  const byAffinity = candidates.filter(candidate => contained(failed, tokensOf(handleOf(candidate))));
  if (byAffinity.length === 1) return { candidate: byAffinity[0], evidence: 'selector-affinity' };
  if (byAffinity.length > 1) return null;
  const byProse = candidates.filter(candidate => mentions(prose, proseTokens(handleOf(candidate))));
  return byProse.length === 1 ? { candidate: byProse[0], evidence: 'scenario-prose' } : null;
}

// Alcance de la prosa. translateAgentActions permite que un paso del escenario
// produzca varias acciones y renumera por posición al compilar, así que el
// número del paso de origen NO queda guardado en la automatización. Cuando
// hay tantas acciones como pasos de origen el mapeo sí es recuperable y es
// 1:1: la validación exige cubrir todos los pasos avanzando de uno en uno, y
// con longitudes iguales la acción i solo puede venir del paso i. Ahí se usa
// la prosa de ESE paso, que es la evidencia precisa.
//
// Si el agente expandió algún paso, el mapeo está perdido y se cae al texto
// completo del caso. Es evidencia más débil, pero el error va en la dirección
// segura: con más texto encajan más candidatos y la regla de unicidad acaba
// descartando la propuesta en vez de inventarla. Guardar el ordinal de origen
// en la automatización sería el arreglo de fondo, pero cambia la forma de lo
// que se persiste y es otra tarea.
function proseFor(input: SelectorRepairInput, index: number): string {
  const matched = input.automation.steps.length === input.source.length ? input.source[index] : null;
  if (matched) return [matched.action, matched.expected ?? ''].join(' ');
  return [input.automation.title, ...input.source.flatMap(step => [step.action, step.expected ?? ''])].join(' ');
}

function handleOf(candidate: InventoryCandidate): string {
  return targetHandle(candidate.verb, candidate.target);
}

// El texto humano que identifica un objetivo DSL: el valor de los atributos
// en [attr="valor"], el id en #id, o el propio objetivo cuando el verbo ya es
// accesible (click-text/fill-label) y por tanto ES texto visible o etiqueta.
function targetHandle(verb: string, target: string): string {
  if (verb === 'click-text' || verb === 'fill-label') return target;
  const attributes = [...target.matchAll(ATTRIBUTE_TARGET)].map(match => unescapeSelector(match[1]));
  if (attributes.length) return attributes.join(' ');
  const trimmed = target.trim();
  return trimmed.startsWith('#') ? unescapeSelector(trimmed.slice(1)) : trimmed;
}

function unescapeSelector(value: string): string {
  return value.replace(/\\(.)/g, '$1');
}

// Todos los tokens del handle, sin filtrar. Es lo que usa la afinidad de
// selector.
function tokensOf(text: string): Set<string> {
  return new Set(normalize(text).split(' ').filter(Boolean));
}

// Tokens para la fuente de PROSA, con filtro. Ahí basta que UN token aparezca
// en el texto, así que una pieza corta o una palabra de mobiliario de UI
// engancharía con casi cualquier caso y no identificaría nada.
//
// El filtro NO se aplica a la afinidad de selector, y es deliberado: esa regla
// exige contención del conjunto COMPLETO, que ya es exigente por sí misma, y
// añadirle una longitud mínima rompía justo el caso que la motiva — los tokens
// de "pay-now" son {pay, now}, los dos de 3 caracteres, y filtrarlos deja el
// conjunto vacío y sin emparejar con "pay-now-button".
function proseTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const token of normalize(text).split(' ')) {
    if (token.length >= MIN_PROSE_TOKEN_LENGTH && !GENERIC_TOKENS.has(token)) tokens.add(token);
  }
  return tokens;
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim();
}

// Relación de contención entre dos conjuntos no vacíos: uno contiene al otro.
// Implica compartir al menos un token, así que no hace falta pedirlo aparte.
function contained(a: Set<string>, b: Set<string>): boolean {
  if (!a.size || !b.size) return false;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (!big.has(token)) return false;
  return true;
}

// ¿Alguno de los tokens aparece como palabra completa en la prosa?
function mentions(prose: string, tokens: Set<string>): boolean {
  if (!tokens.size) return false;
  const haystack = ' ' + normalize(prose) + ' ';
  for (const token of tokens) if (haystack.includes(' ' + token + ' ')) return true;
  return false;
}

function isoDate(value: Date | string | null): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
