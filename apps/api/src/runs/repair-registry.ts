// Registry determinista de estrategias de reparación a partir del diagnóstico.
// Entrada: FailureDiagnosis (ver failure-diagnosis.ts). Salida: una estrategia
// con cuánto reintentar, cómo, quién la ejecuta y por qué.
//
// Este motor NO corre el reintento: decide. El runtime de reintento vive en
// el runner y hoy sigue ejecutando un único intento. Esta pieza publica la
// recomendación en TestResult.diagnosis.repair para que:
//   - la UI la muestre junto al resultado,
//   - un orquestador futuro re-encole con los parámetros sugeridos,
//   - una fábrica de datos pueda disparar regeneración cuando aplique.
//
// Determinismo: las reglas son explícitas, versionadas con REPAIR_ENGINE.
// Cambios al mapa deben acompañarse de un bump del número de motor.

import type { FailureDiagnosis, FailureCategory } from './failure-diagnosis';

// @2: las señales de selector dejan de caer siempre en
// retry-with-longer-timeout y pueden resolverse con repair-selector cuando el
// llamador aporta un locator alternativo verificado (ver RepairContext).
// Cambia también el motivo del brazo sin inventario, que antes afirmaba que
// "el selector no apareció a tiempo" como si fuera la única lectura posible.
export const REPAIR_ENGINE = 'autoqa-repair@2';

// Nombre del flag que el runner lee para habilitar reintentos automáticos.
// Por defecto OFF para no cambiar el comportamiento histórico.
export const AUTO_REPAIR_ENV_FLAG = 'AUTOQA_AUTO_RETRY';

// Estrategias que el runner sabe ejecutar inline hoy. Cualquier cambio aquí
// debe venir con un bump de REPAIR_ENGINE. regenerate-data solo se ejecuta
// si el escenario tiene un DataFixture asociado; el runner comprueba eso en
// caliente y degrada a manual-review cuando no lo hay.
//
// repair-selector NO entra a propósito: reescribir el locator de un paso
// cambia el código que se ejecuta contra el entorno del cliente, y aplicarlo
// sin que nadie lo mire es exactamente la promesa de autoreparación que este
// fichero evita hacer. El proponedor (scenarios/selector-repair-agent.ts)
// deja la propuesta lista y validada por el linter; aplicarla es una decisión
// aparte, con su propia entrega.
const RUNNER_EXECUTABLE: ReadonlySet<string> = new Set([
  'retry-with-longer-timeout',
  'retry-with-backoff',
  'retry-once-fresh-worker',
  'dismiss-dialogs-and-retry',
  'regenerate-data',
]);

export type RepairStrategyKind =
  | 'retry-with-longer-timeout'
  | 'retry-with-backoff'
  | 'retry-once-fresh-worker'
  | 'dismiss-dialogs-and-retry'
  | 'regenerate-data'
  | 'repair-selector'
  | 'open-bug'
  | 'manual-review';

export type RepairExecutor = 'runner' | 'data-factory' | 'human';

export type RepairStrategy = {
  strategy: RepairStrategyKind;
  maxRetries: number;
  backoffMs: number;
  // Quién debe ejecutar la estrategia. 'runner' = el worker puede re-encolar
  // y reintentar sin intervención. 'data-factory' = pedir datos a un servicio
  // dedicado (aún por implementar). 'human' = requiere decisión manual.
  executor: RepairExecutor;
  // Verdadero solo si la estrategia es ejecutable hoy por el runner sin
  // dependencias externas. Hoy ninguna lo es; queda en false para no
  // prometer autoreparación que no corre.
  automatable: boolean;
  rationale: string;
  engine: typeof REPAIR_ENGINE;
};

// Lo que el registry no puede averiguar por sí mismo. Este motor es puro (sin
// BD ni red) para ser revisable y re-ejecutable sobre runs antiguos, así que
// cualquier hecho que exija I/O entra por parámetro o no entra.
export type RepairContext = {
  // ¿Hay un locator alternativo verificado para el paso que falló? Lo
  // resuelve proposeSelectorRepair() en scenarios/selector-repair-agent.ts,
  // que lee el inventario de la última exploración y pasa el spec por el
  // linter completo.
  //   true      -> hay propuesta: repair-selector.
  //   false     -> se buscó y no hay (sin exploración, o sin correspondencia
  //                clara): la salida sigue siendo el reintento.
  //   undefined -> el llamador no lo comprobó. Es el camino del runner de
  //                hoy, que recomienda sin consultar el inventario, y por eso
  //                el valor por omisión conserva el comportamiento histórico.
  selectorRepairAvailable?: boolean;
};

// Patrones breves para enriquecer la decisión más allá de la categoría. Un
// signal con este code refuerza la elección de estrategia.
const POPUP_SIGNAL_CODES = new Set<string>(['page-closed']); // los diálogos aparecen hoy como page-closed o selector-not-found; dejamos hook para añadir 'dialog-opened' cuando exista
const SELECTOR_SIGNAL_CODES = new Set<string>(['selector-not-found', 'strict-mode']);
const DATA_SIGNAL_CODES = new Set<string>(['duplicate-data', 'missing-data', 'empty-count']);
const WORKER_SIGNAL_CODES = new Set<string>(['worker-crashed', 'errorcode-worker-crashed']);

export function recommendRepair(diagnosis: FailureDiagnosis, context: RepairContext = {}): RepairStrategy {
  const signalCodes = new Set(diagnosis.signals.map(s => s.code));
  const { category } = diagnosis;

  // Confianza baja: no inventamos reparación.
  if (diagnosis.confidence < 0.4 || category === 'unknown') {
    return makeStrategy('manual-review', {
      maxRetries: 0, backoffMs: 0, executor: 'human', automatable: false,
      rationale: 'No hay señales suficientes para decidir una reparación.',
    });
  }

  switch (category) {
    case 'test': {
      if (hasAny(signalCodes, POPUP_SIGNAL_CODES)) {
        return makeStrategy('dismiss-dialogs-and-retry', {
          maxRetries: 1, backoffMs: 0, executor: 'runner', automatable: false,
          rationale: 'La página se cerró inesperadamente; probar con page.on("dialog", d => d.dismiss()) antes del paso.',
        });
      }
      if (hasAny(signalCodes, SELECTOR_SIGNAL_CODES)) {
        // selector-not-found y strict-mode no distinguen entre dos fallos muy
        // distintos: un elemento que tarda en aparecer y un selector que no
        // corresponde a ningún elemento de la página. Para el primero un
        // timeout mayor es la reparación correcta; para el segundo no hay
        // timeout que lo arregle, y es justo el fallo más probable del código
        // generado por IA, porque el selector es lo único que el modelo no
        // puede deducir con certeza del texto del caso.
        //
        // Quien decide entre los dos es el inventario de la exploración: si
        // ofrece un locator alternativo para ese paso, el selector estaba
        // equivocado y lo que toca es cambiarlo.
        if (context.selectorRepairAvailable) {
          return makeStrategy('repair-selector', {
            maxRetries: 1, backoffMs: 0, executor: 'human', automatable: false,
            rationale: 'El selector del paso no resuelve ningún elemento y el inventario de la última exploración ofrece un locator alternativo; la propuesta indica de qué exploración sale y con qué evidencia. Revisarla antes de aplicarla.',
          });
        }
        // Sin locator alternativo el reintento sigue siendo la salida, y a
        // propósito: cubre el caso de render lento, que es el único de los
        // dos que un timeout mayor puede resolver. El motivo lo dice en vez
        // de dar por hecho que el elemento existía, que era lo que afirmaba
        // @1 y lo que hacía parecer resuelto un fallo que no lo estaba.
        return makeStrategy('retry-with-longer-timeout', {
          maxRetries: 1, backoffMs: 1000, executor: 'runner', automatable: false,
          rationale: 'El selector no resolvió ningún elemento y no hay inventario de exploración que ofrezca uno alternativo; reintentar con timeout mayor cubre el render lento, no un selector equivocado.',
        });
      }
      return makeStrategy('retry-with-longer-timeout', {
        maxRetries: 1, backoffMs: 1000, executor: 'runner', automatable: false,
        rationale: 'El caso parece dependiente de timing; un reintento con más margen puede resolverlo.',
      });
    }
    case 'environment':
      return makeStrategy('retry-with-backoff', {
        maxRetries: 2, backoffMs: 30000, executor: 'runner', automatable: false,
        rationale: 'El entorno respondió mal (DNS, TLS o 5xx); reintentar tras una pausa para dar tiempo a la recuperación.',
      });
    case 'infra':
      if (hasAny(signalCodes, WORKER_SIGNAL_CODES)) {
        return makeStrategy('retry-once-fresh-worker', {
          maxRetries: 1, backoffMs: 5000, executor: 'runner', automatable: false,
          rationale: 'El worker o el navegador murió; un reintento con proceso nuevo suele bastar.',
        });
      }
      return makeStrategy('retry-with-backoff', {
        maxRetries: 1, backoffMs: 5000, executor: 'runner', automatable: false,
        rationale: 'Infraestructura del runner inestable; un reintento tras pausa corta.',
      });
    case 'data':
      if (hasAny(signalCodes, DATA_SIGNAL_CODES)) {
        return makeStrategy('regenerate-data', {
          maxRetries: 1, backoffMs: 0, executor: 'data-factory', automatable: false,
          rationale: 'Los datos de prueba están duplicados o faltan; regenerarlos antes de reintentar.',
        });
      }
      return makeStrategy('manual-review', {
        maxRetries: 0, backoffMs: 0, executor: 'human', automatable: false,
        rationale: 'Posible problema de datos sin señal específica; revisar el dataset.',
      });
    case 'product':
      return makeStrategy('open-bug', {
        maxRetries: 0, backoffMs: 0, executor: 'human', automatable: false,
        rationale: 'La aserción parece correcta y el producto responde distinto; abrir bug con la evidencia.',
      });
    default:
      return makeStrategy('manual-review', {
        maxRetries: 0, backoffMs: 0, executor: 'human', automatable: false,
        rationale: 'Categoría no mapeada; revisar la evidencia manualmente.',
      });
  }
}

// ¿Merece la pena buscar un locator alternativo para este fallo? Replica la
// precedencia de recommendRepair (confianza, categoría y el diálogo antes que
// el selector) para que el gate y la decisión no se separen: quien quiera
// rellenar RepairContext.selectorRepairAvailable pregunta aquí primero y solo
// paga la consulta del inventario cuando la respuesta es sí.
export function diagnosisSuggestsSelectorRepair(diagnosis: FailureDiagnosis): boolean {
  if (diagnosis.category !== 'test' || diagnosis.confidence < 0.4) return false;
  const signalCodes = new Set(diagnosis.signals.map(s => s.code));
  if (hasAny(signalCodes, POPUP_SIGNAL_CODES)) return false;
  return hasAny(signalCodes, SELECTOR_SIGNAL_CODES);
}

export function serializeRepair(strategy: RepairStrategy): Record<string, unknown> {
  return {
    engine: strategy.engine,
    strategy: strategy.strategy,
    maxRetries: strategy.maxRetries,
    backoffMs: strategy.backoffMs,
    executor: strategy.executor,
    automatable: strategy.automatable,
    rationale: strategy.rationale,
  };
}

function makeStrategy(kind: RepairStrategyKind, rest: Omit<RepairStrategy, 'strategy' | 'engine'>): RepairStrategy {
  return { strategy: kind, engine: REPAIR_ENGINE, ...rest };
}

function hasAny(set: Set<string>, probe: Set<string>): boolean {
  for (const code of probe) if (set.has(code)) return true;
  return false;
}

// Devuelve true solo si la estrategia es ejecutable por el runner hoy y si
// AUTO_REPAIR_ENV_FLAG está activo. Sin el flag, cualquier reparación queda
// como recomendación (automatable=false).
export function isStrategyAutomatable(kind: RepairStrategyKind, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[AUTO_REPAIR_ENV_FLAG] !== '1') return false;
  return RUNNER_EXECUTABLE.has(kind);
}

// Estrategia nominal de una categoría, sin mirar señales. 'test' se queda en
// retry-with-longer-timeout: sin señal de selector el fallo es de timing, y
// repair-selector no es la salida nominal de la categoría sino la de una
// señal concreta con inventario detrás.
export function repairForCategory(category: FailureCategory): RepairStrategyKind {
  switch (category) {
    case 'test': return 'retry-with-longer-timeout';
    case 'environment': return 'retry-with-backoff';
    case 'infra': return 'retry-once-fresh-worker';
    case 'data': return 'regenerate-data';
    case 'product': return 'open-bug';
    default: return 'manual-review';
  }
}
