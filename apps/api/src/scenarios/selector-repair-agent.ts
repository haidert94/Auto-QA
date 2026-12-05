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
// NO aplica nada: devuelve la propuesta. Quién la ejecuta lo decide
// repair-registry.ts, donde repair-selector queda fuera de RUNNER_EXECUTABLE.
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
// reparación correcta y una basada en un mapa obsoleto se ven idénticas.
// latestExplorationInventory no acota la antigüedad —filtra por proyecto,
// entorno y COMPLETED, y ordena por finishedAt desc, así que una exploración
// de hace meses entra igual—, y poner un límite de frescura es decisión de
// producto. Que la propuesta diga de qué mapa viene, no: va en el motivo para
// que quien la lea pueda juzgarla.
export type ExplorationSource = {
  id: string;
  finishedAt: Date | string | null;
};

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
  // Inventario condensado de la exploración más reciente del entorno
  // (buildElementInventoryContext). Sin inventario no se propone nada.
  inventory: string | undefined;
  exploration: ExplorationSource;
};

export type SelectorRepair = {
  ordinal: number;
  previousAction: string;
  action: string;
  // Cuál de las dos fuentes resolvió el emparejamiento. Va en la propuesta
  // para que quien la revise sepa con qué evidencia se eligió.
  evidence: SelectorRepairEvidence;
  // Trazabilidad del mapa, normalizada: la fecha en ISO o null.
  exploration: { id: string; finishedAt: string | null };
  rationale: string;
  steps: GeneratorStep[];
};

export function proposeSelectorRepair(input: SelectorRepairInput): SelectorRepair | null {
  // Sin identificador de exploración la propuesta no sería auditable, y una
  // propuesta que no se puede juzgar no se emite.
  const explorationId = input.exploration?.id?.trim();
  if (!explorationId) return null;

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
  // El inventario más reciente todavía lista ese mismo locator. De aquí NO se
  // puede concluir que el elemento siga en la página: el inventario sale de la
  // última exploración COMPLETED, que puede ser vieja, y un selector listado
  // puede haber desaparecido de la aplicación desde entonces. Lo que sí
  // demuestra es que este mapa no tiene nada mejor que ofrecer para este paso,
  // y eso basta para no proponer: cualquier alternativa sería elegir entre dos
  // entradas que el propio inventario no sabe distinguir.
  if (listed.some(candidate => candidate.verb === verb && candidate.target === failedTarget)) return null;

  const candidates = listed.filter(candidate => group.has(candidate.verb));
  if (!candidates.length) return null;

  const picked = pickCandidate(candidates, targetHandle(verb, failedTarget), proseFor(input, index));
  if (!picked) return null;

  const action = picked.candidate.verb + ': ' + picked.candidate.target;
  if (action === failed.action) return null;
  if (UNSAFE_TARGET.test(picked.candidate.target) || picked.candidate.target.length > MAX_TARGET_LENGTH) return null;
  // Un fallback tiene que llevar el mismo verbo que la acción principal
  // (readFallbacks lo exige para emitir locator.or()). Si el locator nuevo
  // cambia de verbo, los fallbacks del paso dejarían de corresponder, y
  // tocarlos sería cambiar más que el locator: no se propone.
  if (picked.candidate.verb !== verb && failed.fallbacks?.length) return null;
  // Un paso dentro de un iframe solo se puede reescribir a un verbo que
  // acepte frameLocator. Hoy los cuatro verbos reparables están en la lista;
  // la guarda está para que ampliarla no abra un agujero en silencio.
  if (failed.frames?.length && !FRAME_LOCATOR_OPERATIONS.includes(picked.candidate.verb)) return null;

  // Solo cambia el locator. Los datos, el texto esperado, la ruta del iframe,
  // los fallbacks, el ámbito de pestaña y los demás pasos se conservan
  // exactamente como en la automatización que se ejecutó.
  const steps = input.automation.steps.map((step, position) => position === index ? { ...step, action } : step);
  const spec = generateSpec({ id: input.scenarioId, title: input.automation.title, steps }, true);
  const issues = [
    ...lintPreparedSteps(steps),
    ...lintGeneratedCode(spec, steps.some(step => step.action.startsWith('expect-'))),
    ...lintGeneratedCode(generateSharedSteps(steps)),
  ];
  if (hasBlockingIssue(issues)) return null;

  const exploration = { id: explorationId, finishedAt: isoDate(input.exploration.finishedAt) };
  return {
    ordinal: failed.ordinal,
    previousAction: failed.action,
    action,
    evidence: picked.evidence,
    exploration,
    rationale: 'Locator tomado del inventario de la exploración ' + exploration.id
      + (exploration.finishedAt ? ', terminada el ' + exploration.finishedAt : ', sin fecha de fin registrada')
      + ', emparejado ' + EVIDENCE_LABEL[picked.evidence]
      + '. El inventario no acota su antigüedad: comprobar que la exploración es suficientemente reciente antes de aplicar la propuesta.',
    steps,
  };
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
