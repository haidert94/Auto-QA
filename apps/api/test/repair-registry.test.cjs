// Registry de reparación. Puro: diagnóstico -> estrategia. Sin BD ni red.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  recommendRepair, serializeRepair, repairForCategory, REPAIR_ENGINE,
  isStrategyAutomatable, AUTO_REPAIR_ENV_FLAG, diagnosisSuggestsSelectorRepair,
} = require('../dist/runs/repair-registry');
const { FAILURE_DIAGNOSIS_ENGINE } = require('../dist/runs/failure-diagnosis');

function diag(category, confidence, signalCodes = []) {
  return {
    engine: FAILURE_DIAGNOSIS_ENGINE,
    category, confidence,
    suggestedAction: '',
    signals: signalCodes.map(code => ({ code, category, weight: 3 })),
  };
}

test('confidence < 0.4 cae a manual-review aunque haya categoría', () => {
  const strategy = recommendRepair(diag('test', 0.3, ['selector-not-found']));
  assert.equal(strategy.strategy, 'manual-review');
  assert.equal(strategy.executor, 'human');
  assert.equal(strategy.maxRetries, 0);
});

test('unknown siempre devuelve manual-review', () => {
  const strategy = recommendRepair(diag('unknown', 0.9));
  assert.equal(strategy.strategy, 'manual-review');
});

test('test + selector-not-found sin inventario sigue en retry con timeout mayor', () => {
  const strategy = recommendRepair(diag('test', 0.8, ['selector-not-found']));
  assert.equal(strategy.strategy, 'retry-with-longer-timeout');
  assert.equal(strategy.executor, 'runner');
  assert.equal(strategy.maxRetries, 1);
  assert.ok(strategy.backoffMs > 0);
});

test('test + strict-mode sin inventario también va a retry con timeout', () => {
  const strategy = recommendRepair(diag('test', 0.7, ['strict-mode']));
  assert.equal(strategy.strategy, 'retry-with-longer-timeout');
});

test('test + page-closed propone dismiss-dialogs', () => {
  const strategy = recommendRepair(diag('test', 0.8, ['page-closed']));
  assert.equal(strategy.strategy, 'dismiss-dialogs-and-retry');
});

test('environment propone retry con backoff grande', () => {
  const strategy = recommendRepair(diag('environment', 0.9, ['http-5xx']));
  assert.equal(strategy.strategy, 'retry-with-backoff');
  assert.equal(strategy.maxRetries, 2);
  assert.ok(strategy.backoffMs >= 30000);
});

test('infra + worker-crashed propone fresh worker', () => {
  const strategy = recommendRepair(diag('infra', 0.9, ['errorcode-worker-crashed']));
  assert.equal(strategy.strategy, 'retry-once-fresh-worker');
});

test('data + duplicate-data pide regenerar al data-factory', () => {
  const strategy = recommendRepair(diag('data', 0.8, ['duplicate-data']));
  assert.equal(strategy.strategy, 'regenerate-data');
  assert.equal(strategy.executor, 'data-factory');
});

test('data sin señal específica cae a manual-review', () => {
  const strategy = recommendRepair(diag('data', 0.7, []));
  assert.equal(strategy.strategy, 'manual-review');
});

test('product siempre va a open-bug', () => {
  const strategy = recommendRepair(diag('product', 0.9, ['assertion-text']));
  assert.equal(strategy.strategy, 'open-bug');
  assert.equal(strategy.executor, 'human');
  assert.equal(strategy.maxRetries, 0);
});

test('automatable es false en @2 para todas las estrategias', () => {
  const categories = ['test', 'environment', 'infra', 'data', 'product', 'unknown'];
  for (const category of categories) {
    const strategy = recommendRepair(diag(category, 0.9, ['selector-not-found', 'http-5xx', 'worker-crashed', 'duplicate-data']));
    assert.equal(strategy.automatable, false, 'automatable debería ser false para ' + category);
  }
});

test('serializeRepair preserva campos esperados', () => {
  const strategy = recommendRepair(diag('environment', 0.9, ['http-5xx']));
  const serialized = serializeRepair(strategy);
  assert.equal(serialized.engine, REPAIR_ENGINE);
  assert.equal(serialized.strategy, 'retry-with-backoff');
  assert.equal(serialized.executor, 'runner');
  assert.equal(typeof serialized.rationale, 'string');
});

test('isStrategyAutomatable requiere el flag AUTOQA_AUTO_RETRY=1', () => {
  assert.equal(isStrategyAutomatable('retry-with-longer-timeout', {}), false);
  assert.equal(isStrategyAutomatable('retry-with-longer-timeout', { [AUTO_REPAIR_ENV_FLAG]: '0' }), false);
  assert.equal(isStrategyAutomatable('retry-with-longer-timeout', { [AUTO_REPAIR_ENV_FLAG]: '1' }), true);
});

test('isStrategyAutomatable admite las estrategias ejecutables por runner', () => {
  const env = { [AUTO_REPAIR_ENV_FLAG]: '1' };
  assert.equal(isStrategyAutomatable('retry-with-longer-timeout', env), true);
  assert.equal(isStrategyAutomatable('retry-with-backoff', env), true);
  assert.equal(isStrategyAutomatable('retry-once-fresh-worker', env), true);
  assert.equal(isStrategyAutomatable('dismiss-dialogs-and-retry', env), true);
  // regenerate-data entra al set porque el runner delega a la fábrica de datos;
  // si no hay DataFixture asociado, degrada en caliente.
  assert.equal(isStrategyAutomatable('regenerate-data', env), true);
  assert.equal(isStrategyAutomatable('open-bug', env), false);
  assert.equal(isStrategyAutomatable('manual-review', env), false);
});

test('repairForCategory devuelve la estrategia nominal', () => {
  assert.equal(repairForCategory('test'), 'retry-with-longer-timeout');
  assert.equal(repairForCategory('environment'), 'retry-with-backoff');
  assert.equal(repairForCategory('infra'), 'retry-once-fresh-worker');
  assert.equal(repairForCategory('data'), 'regenerate-data');
  assert.equal(repairForCategory('product'), 'open-bug');
  assert.equal(repairForCategory('unknown'), 'manual-review');
});

// --- @2: reparación de selector -------------------------------------------

test('REPAIR_ENGINE lleva el bump que exige el cambio del mapa', () => {
  assert.equal(REPAIR_ENGINE, 'autoqa-repair@2');
});

test('selector-not-found con locator alternativo propone repair-selector', () => {
  const strategy = recommendRepair(diag('test', 0.8, ['selector-not-found']), { selectorRepairAvailable: true });
  assert.equal(strategy.strategy, 'repair-selector');
  assert.equal(strategy.executor, 'human');
  assert.equal(strategy.automatable, false);
  assert.match(strategy.rationale, /inventario/i);
});

test('strict-mode con locator alternativo también propone repair-selector', () => {
  const strategy = recommendRepair(diag('test', 0.7, ['strict-mode']), { selectorRepairAvailable: true });
  assert.equal(strategy.strategy, 'repair-selector');
});

test('sin locator alternativo el motivo dice qué cubre el reintento', () => {
  const strategy = recommendRepair(diag('test', 0.8, ['selector-not-found']), { selectorRepairAvailable: false });
  assert.equal(strategy.strategy, 'retry-with-longer-timeout');
  assert.match(strategy.rationale, /render lento/i);
});

test('el contexto no altera las decisiones que no son de selector', () => {
  const context = { selectorRepairAvailable: true };
  assert.equal(recommendRepair(diag('test', 0.8, ['page-closed']), context).strategy, 'dismiss-dialogs-and-retry');
  assert.equal(recommendRepair(diag('environment', 0.9, ['http-5xx']), context).strategy, 'retry-with-backoff');
  assert.equal(recommendRepair(diag('data', 0.8, ['duplicate-data']), context).strategy, 'regenerate-data');
  assert.equal(recommendRepair(diag('product', 0.9, ['assertion-text']), context).strategy, 'open-bug');
  // Confianza baja sigue mandando por encima de todo.
  assert.equal(recommendRepair(diag('test', 0.3, ['selector-not-found']), context).strategy, 'manual-review');
  // Y un fallo de timing sin señal de selector no se convierte en reparación.
  assert.equal(recommendRepair(diag('test', 0.8, ['navigation-404']), context).strategy, 'retry-with-longer-timeout');
});

test('repair-selector no la ejecuta el runner ni con el flag encendido', () => {
  assert.equal(isStrategyAutomatable('repair-selector', { [AUTO_REPAIR_ENV_FLAG]: '1' }), false);
  assert.equal(isStrategyAutomatable('repair-selector', {}), false);
});

test('repair-selector nunca sale automatable', () => {
  const strategy = recommendRepair(diag('test', 0.9, ['selector-not-found']), { selectorRepairAvailable: true });
  assert.equal(strategy.automatable, false);
});

test('diagnosisSuggestsSelectorRepair replica la precedencia de recommendRepair', () => {
  assert.equal(diagnosisSuggestsSelectorRepair(diag('test', 0.8, ['selector-not-found'])), true);
  assert.equal(diagnosisSuggestsSelectorRepair(diag('test', 0.7, ['strict-mode'])), true);
  // El diálogo gana al selector en recommendRepair, así que aquí también: no
  // tiene sentido pagar la consulta del inventario para un page-closed.
  assert.equal(diagnosisSuggestsSelectorRepair(diag('test', 0.8, ['page-closed', 'selector-not-found'])), false);
  assert.equal(diagnosisSuggestsSelectorRepair(diag('test', 0.3, ['selector-not-found'])), false);
  assert.equal(diagnosisSuggestsSelectorRepair(diag('test', 0.8, [])), false);
  assert.equal(diagnosisSuggestsSelectorRepair(diag('product', 0.9, ['assertion-text'])), false);
  assert.equal(diagnosisSuggestsSelectorRepair(diag('environment', 0.9, ['http-5xx'])), false);
});
