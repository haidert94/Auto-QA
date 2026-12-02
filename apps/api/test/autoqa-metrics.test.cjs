// Observabilidad del loop de autoreparación. Sin BD, Prisma mock.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { readAutoqaMetrics } = require('../dist/reports/autoqa-metrics');
const { FAILURE_DIAGNOSIS_ENGINE } = require('../dist/runs/failure-diagnosis');

function diagnosis(category, confidence, repair) {
  return {
    engine: FAILURE_DIAGNOSIS_ENGINE,
    category, confidence, suggestedAction: '',
    signals: [{ code: 'x', category, weight: 3 }],
    repair,
  };
}

function makePrisma({ results = [], flakiness = [] } = {}) {
  return {
    testResult: { findMany: async () => results },
    scenarioFlakiness: { groupBy: async () => flakiness },
  };
}

test('sin datos devuelve ceros y confianza null', async () => {
  const metrics = await readAutoqaMetrics(makePrisma(), 'p1');
  assert.equal(metrics.diagnosed.total, 0);
  assert.equal(metrics.diagnosed.averageConfidence, null);
  assert.equal(metrics.repairs.attemptsMade, 0);
});

test('agrega conteo por categoría y promedio de confianza', async () => {
  const prisma = makePrisma({
    results: [
      { status: 'FAILED', diagnosis: diagnosis('test', 0.8, null) },
      { status: 'FAILED', diagnosis: diagnosis('product', 0.6, null) },
      { status: 'FAILED', diagnosis: diagnosis('test', 0.9, null) },
    ],
  });
  const metrics = await readAutoqaMetrics(prisma, 'p1');
  assert.equal(metrics.diagnosed.total, 3);
  assert.equal(metrics.diagnosed.byCategory.test, 2);
  assert.equal(metrics.diagnosed.byCategory.product, 1);
  // 0.8 + 0.6 + 0.9 = 2.3 / 3 ≈ 0.77
  assert.ok(metrics.diagnosed.averageConfidence >= 0.76 && metrics.diagnosed.averageConfidence <= 0.78);
});

test('cuenta reintentos y promociones (PASSED tras retry)', async () => {
  const prisma = makePrisma({
    results: [
      { status: 'PASSED', diagnosis: diagnosis('test', 0.8, { strategy: 'retry-with-longer-timeout', attempts: [{}, {}] }) },
      { status: 'FAILED', diagnosis: diagnosis('test', 0.8, { strategy: 'retry-with-longer-timeout', attempts: [{}, {}] }) },
      { status: 'FAILED', diagnosis: diagnosis('product', 0.9, { strategy: 'open-bug', attempts: [{}] }) },
    ],
  });
  const metrics = await readAutoqaMetrics(prisma, 'p1');
  assert.equal(metrics.repairs.resultsWithRetry, 2);
  assert.equal(metrics.repairs.recoveredByRetry, 1);
  assert.equal(metrics.repairs.attemptsMade, 2);
  assert.equal(metrics.repairs.byStrategy['retry-with-longer-timeout'], 2);
  assert.equal(metrics.repairs.byStrategy['open-bug'], 1);
});

test('mapea flakiness.groupBy a contadores por estado', async () => {
  const prisma = makePrisma({
    flakiness: [
      { state: 'ACTIVE', _count: { _all: 12 } },
      { state: 'QUARANTINED', _count: { _all: 3 } },
      { state: 'RECOVERING', _count: { _all: 1 } },
    ],
  });
  const metrics = await readAutoqaMetrics(prisma, 'p1');
  assert.equal(metrics.flakiness.active, 12);
  assert.equal(metrics.flakiness.quarantined, 3);
  assert.equal(metrics.flakiness.recovering, 1);
});

test('tolerante a Prisma mock sin scenarioFlakiness.groupBy', async () => {
  const prisma = { testResult: { findMany: async () => [] } };
  const metrics = await readAutoqaMetrics(prisma, 'p1');
  assert.equal(metrics.flakiness.active, 0);
  assert.equal(metrics.flakiness.quarantined, 0);
});
