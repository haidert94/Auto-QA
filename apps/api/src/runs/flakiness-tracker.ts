// Tracker determinista de flakiness por escenario.
//
// Entrada: estado previo y las N ejecuciones más recientes del escenario,
// ordenadas por createdAt ASC (la última es la que acaba de cerrarse).
// Salida: nuevo estado persistible en ScenarioFlakiness.
//
// Los fallos clasificados como environment/infra (ver failure-diagnosis.ts) se
// consideran ruido externo y NO cuentan como flip ni resetean la racha de
// verdes del escenario. Así el tracker solo reacciona a inestabilidad propia
// del caso y no se contamina con caídas del SUT o del worker.
//
// Sin IA ni I/O: función pura. El acceso a BD lo hace quien llame al tracker
// (hoy el execution-runner del Explorer).

import type { FailureCategory } from './failure-diagnosis';

export type FlakinessState = 'ACTIVE' | 'QUARANTINED' | 'RECOVERING';

export const FLAKINESS_STATES: ReadonlyArray<FlakinessState> = ['ACTIVE', 'QUARANTINED', 'RECOVERING'];

export const FLAKINESS_ENGINE = 'autoqa-flakiness@1';

export type FlakinessConfig = {
  // Tamaño máximo de la ventana de resultados recientes. Más allá se ignora.
  windowSize: number;
  // Umbral de score para entrar en cuarentena. 0..1.
  quarantineThreshold: number;
  // Score bajo el cual un escenario en RECOVERING vuelve a ACTIVE.
  recoverThreshold: number;
  // Pases consecutivos para pasar de QUARANTINED a RECOVERING.
  recoverPasses: number;
  // Pases consecutivos adicionales para pasar de RECOVERING a ACTIVE.
  promotePasses: number;
};

export const DEFAULT_FLAKINESS_CONFIG: FlakinessConfig = {
  windowSize: 20,
  quarantineThreshold: 0.3,
  recoverThreshold: 0.15,
  recoverPasses: 3,
  promotePasses: 5,
};

export type FlakinessResultSample = {
  // Resultado tal como se persiste en TestResult.status.
  status: 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED';
  // Categoría de diagnosis, cuando existe. Null si no hubo diagnóstico o si el
  // resultado fue PASSED/SKIPPED.
  diagnosisCategory: FailureCategory | null;
};

export type FlakinessSnapshot = {
  state: FlakinessState;
  score: number;             // 0..1 con dos decimales
  consecutivePasses: number; // dentro de la ventana, pases reales (no env/infra)
  windowSize: number;        // tamaño efectivo evaluado
  flips: number;             // cambios pass<->fail en la ventana
  engine: typeof FLAKINESS_ENGINE;
};

// Un resultado se considera "fallo propio del escenario" solo si su categoría
// no es environment ni infra. Un BLOCKED sin diagnosis cuenta como fallo
// propio (prudencia: si no sabemos la causa, lo tratamos como ruido del caso).
export function isScenarioFailure(sample: FlakinessResultSample): boolean {
  if (sample.status === 'PASSED' || sample.status === 'SKIPPED') return false;
  return sample.diagnosisCategory !== 'environment' && sample.diagnosisCategory !== 'infra';
}

// Reduce la ventana a resultados que cuentan (ni environment ni infra). Los
// descartados no contribuyen ni a flips ni a la racha de verdes.
function effectiveWindow(samples: ReadonlyArray<FlakinessResultSample>): Array<'pass' | 'fail'> {
  const effective: Array<'pass' | 'fail'> = [];
  for (const sample of samples) {
    if (sample.status === 'SKIPPED') continue;
    if (sample.status === 'PASSED') {
      effective.push('pass');
      continue;
    }
    if (sample.diagnosisCategory === 'environment' || sample.diagnosisCategory === 'infra') continue;
    effective.push('fail');
  }
  return effective;
}

export function computeFlakinessSnapshot(
  samples: ReadonlyArray<FlakinessResultSample>,
  config: FlakinessConfig = DEFAULT_FLAKINESS_CONFIG,
): { score: number; flips: number; consecutivePasses: number; windowSize: number } {
  const effective = effectiveWindow(samples.slice(-config.windowSize));
  if (effective.length === 0) {
    return { score: 0, flips: 0, consecutivePasses: 0, windowSize: 0 };
  }
  let flips = 0;
  for (let i = 1; i < effective.length; i++) {
    if (effective[i] !== effective[i - 1]) flips++;
  }
  // Racha final de pases desde el extremo derecho (los más recientes).
  let consecutivePasses = 0;
  for (let i = effective.length - 1; i >= 0; i--) {
    if (effective[i] === 'pass') consecutivePasses++;
    else break;
  }
  const denominator = Math.max(1, effective.length - 1);
  const score = Math.round((flips / denominator) * 100) / 100;
  return { score, flips, consecutivePasses, windowSize: effective.length };
}

export function decideNextState(
  previousState: FlakinessState,
  snapshot: { score: number; consecutivePasses: number; windowSize: number },
  config: FlakinessConfig = DEFAULT_FLAKINESS_CONFIG,
): FlakinessState {
  const { score, consecutivePasses, windowSize } = snapshot;
  // Sin señales suficientes, conservamos el estado anterior.
  if (windowSize === 0) return previousState;

  switch (previousState) {
    case 'ACTIVE':
      return score >= config.quarantineThreshold ? 'QUARANTINED' : 'ACTIVE';
    case 'QUARANTINED':
      if (consecutivePasses >= config.recoverPasses && score < config.quarantineThreshold) {
        return 'RECOVERING';
      }
      return 'QUARANTINED';
    case 'RECOVERING':
      // Un fallo "propio" en recovering devuelve a cuarentena.
      if (consecutivePasses === 0) return 'QUARANTINED';
      if (consecutivePasses >= config.recoverPasses + config.promotePasses && score < config.recoverThreshold) {
        return 'ACTIVE';
      }
      return 'RECOVERING';
    default:
      return previousState;
  }
}

export function applyFlakiness(
  previousState: FlakinessState,
  samples: ReadonlyArray<FlakinessResultSample>,
  config: FlakinessConfig = DEFAULT_FLAKINESS_CONFIG,
): FlakinessSnapshot {
  const metrics = computeFlakinessSnapshot(samples, config);
  const state = decideNextState(previousState, metrics, config);
  return {
    state,
    score: metrics.score,
    consecutivePasses: metrics.consecutivePasses,
    windowSize: metrics.windowSize,
    flips: metrics.flips,
    engine: FLAKINESS_ENGINE,
  };
}

export function isBlockingState(state: FlakinessState): boolean {
  return state === 'QUARANTINED';
}
