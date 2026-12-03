// Registry de reparación. Puro: diagnóstico -> estrategia. Sin BD ni red.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  recommendRepair, serializeRepair, repairForCategory, REPAIR_ENGINE,
  isStrategyAutomatable, AUTO_REPAIR_ENV_FLAG,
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

test('test + selector-not-found propone retry con timeout mayor', () => {
  const strategy = recommendRepair(diag('test', 0.8, ['selector-not-found']));
  assert.equal(strategy.strategy, 'retry-with-longer-timeout');
  assert.equal(strategy.executor, 'runner');
  assert.equal(strategy.maxRetries, 1);
  assert.ok(strategy.backoffMs > 0);
});

test('test + strict-mode también va a retry con timeout', () => {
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

test('automatable es false en v1 para todas las estrategias', () => {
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
