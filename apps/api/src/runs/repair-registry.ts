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

export const REPAIR_ENGINE = 'autoqa-repair@1';

// Nombre del flag que el runner lee para habilitar reintentos automáticos.
// Por defecto OFF para no cambiar el comportamiento histórico.
export const AUTO_REPAIR_ENV_FLAG = 'AUTOQA_AUTO_RETRY';

// Estrategias que el runner sabe ejecutar inline hoy. Cualquier cambio aquí
// debe venir con un bump de REPAIR_ENGINE. regenerate-data solo se ejecuta
// si el escenario tiene un DataFixture asociado; el runner comprueba eso en
// caliente y degrada a manual-review cuando no lo hay.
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

// Patrones breves para enriquecer la decisión más allá de la categoría. Un
// signal con este code refuerza la elección de estrategia.
const POPUP_SIGNAL_CODES = new Set<string>(['page-closed']); // los diálogos aparecen hoy como page-closed o selector-not-found; dejamos hook para añadir 'dialog-opened' cuando exista
const SELECTOR_SIGNAL_CODES = new Set<string>(['selector-not-found', 'strict-mode']);
const DATA_SIGNAL_CODES = new Set<string>(['duplicate-data', 'missing-data', 'empty-count']);
const WORKER_SIGNAL_CODES = new Set<string>(['worker-crashed', 'errorcode-worker-crashed']);

export function recommendRepair(diagnosis: FailureDiagnosis): RepairStrategy {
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
        return makeStrategy('retry-with-longer-timeout', {
          maxRetries: 1, backoffMs: 1000, executor: 'runner', automatable: false,
          rationale: 'El selector no apareció a tiempo; reintentar con timeout mayor y las alternativas de locator.or().',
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
        rationale: 'Categoría no mapeada; revisar manualmente.',
      });
  }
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
