// Agregador del panel de autoreparación. Usa un Prisma mock mínimo que
// devuelve escenarios con resultados, flakiness y snapshot. Valida que los
// contadores del summary y el shape por fila sean correctos.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { readAutorepairOverview } = require('../dist/reports/autorepair-overview');
const { FAILURE_DIAGNOSIS_ENGINE } = require('../dist/runs/failure-diagnosis');

function makeDiagnosis(category, confidence = 0.9, strategy = 'retry-with-longer-timeout') {
  return {
    engine: FAILURE_DIAGNOSIS_ENGINE,
    category, confidence,
    suggestedAction: 'acción sugerida',
    signals: [{ code: 'x', category, weight: 3 }],
    repair: { strategy, executor: 'runner', rationale: 'razón', automatable: false, attempts: [{ attempt: 1 }, { attempt: 2 }] },
  };
}

function makePrisma(scenarios) {
  return {
    testScenario: {
      findMany: async () => scenarios,
    },
  };
}

test('agrega el summary por categoría y cuarentena', async () => {
  const prisma = makePrisma([
    { id: 's1', title: 'Login', tags: ['@smoke'],
      results: [{ status: 'FAILED', diagnosis: makeDiagnosis('product', 0.9, 'open-bug'),
        run: { createdAt: new Date('2026-11-30T10:00:00Z') } }],
      flakiness: { state: 'QUARANTINED', score: 0.4, consecutivePasses: 0, windowSize: 20 },
      semanticSnapshots: [{ capturedAt: new Date('2026-11-30T10:01:00Z'), diffScore: 0.2, affectedSteps: [2, 3] }],
    },
    { id: 's2', title: 'Checkout', tags: [],
      results: [{ status: 'PASSED', diagnosis: null, run: { createdAt: new Date('2026-11-29T09:00:00Z') } }],
      flakiness: null,
      semanticSnapshots: [],
    },
    { id: 's3', title: 'Reporte', tags: [],
      results: [{ status: 'FAILED', diagnosis: makeDiagnosis('environment'),
        run: { createdAt: new Date() } }],
      flakiness: { state: 'RECOVERING', score: 0.1, consecutivePasses: 4, windowSize: 20 },
      semanticSnapshots: [],
    },
  ]);
  const overview = await readAutorepairOverview(prisma, 'p1');
  assert.equal(overview.rows.length, 3);
  assert.equal(overview.summary.byCategory.product, 1);
  assert.equal(overview.summary.byCategory.environment, 1);
  assert.equal(overview.summary.byCategory.unknown, 0);
  assert.equal(overview.summary.byFlakiness.QUARANTINED, 1);
  assert.equal(overview.summary.byFlakiness.RECOVERING, 1);
  assert.equal(overview.summary.byFlakiness.ACTIVE, 1); // s2 sin fila -> default
  assert.equal(overview.summary.scenariosWithAffectedSteps, 1);
});

test('expone la estrategia y los intentos del repair', async () => {
  const prisma = makePrisma([
    { id: 'x', title: 'X', tags: [],
      results: [{ status: 'FAILED', diagnosis: makeDiagnosis('test', 0.8, 'retry-with-longer-timeout'),
        run: { createdAt: new Date() } }],
      flakiness: null,
      semanticSnapshots: [],
    },
  ]);
  const overview = await readAutorepairOverview(prisma, 'p1');
  const row = overview.rows[0];
  assert.equal(row.lastResult.diagnosis.category, 'test');
  assert.equal(row.lastResult.diagnosis.repair.strategy, 'retry-with-longer-timeout');
  assert.equal(row.lastResult.diagnosis.repair.attempts, 2);
});

test('escenario sin resultados devuelve lastResult vacío sin reventar', async () => {
  const prisma = makePrisma([
    { id: 'empty', title: 'Nuevo', tags: [], results: [], flakiness: null, semanticSnapshots: [] },
  ]);
  const overview = await readAutorepairOverview(prisma, 'p1');
  assert.equal(overview.rows[0].lastResult.status, null);
  assert.equal(overview.rows[0].lastResult.diagnosis, null);
});

test('pasos afectados del último snapshot semántico aparecen en la fila', async () => {
  const prisma = makePrisma([
    { id: 'x', title: 'X', tags: [],
      results: [],
      flakiness: null,
      semanticSnapshots: [{ capturedAt: new Date('2026-12-01T00:00:00Z'), diffScore: 0.3, affectedSteps: [5] }],
    },
  ]);
  const overview = await readAutorepairOverview(prisma, 'p1');
  assert.deepEqual(overview.rows[0].semantic.affectedSteps, [5]);
  assert.equal(overview.rows[0].semantic.diffScore, 0.3);
});
