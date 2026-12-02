// Agregador de riesgo por módulo. Sin BD: Prisma mock con listas sintéticas.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { readRiskOverview } = require('../dist/reports/risk-overview');
const { FAILURE_DIAGNOSIS_ENGINE } = require('../dist/runs/failure-diagnosis');

function diag(category) {
  return { engine: FAILURE_DIAGNOSIS_ENGINE, category, confidence: 0.9, suggestedAction: '', signals: [] };
}

function makePrisma({ scenarios = [], requirements = [] }) {
  return {
    testScenario: { findMany: async () => scenarios },
    requirement: { findMany: async () => requirements },
  };
}

test('un módulo con fallos propios tiene failureRate alto', async () => {
  const prisma = makePrisma({
    scenarios: [
      {
        id: 's1', caseCode: 'TC-ACC-001',
        flakiness: null,
        results: [
          { status: 'FAILED', diagnosis: diag('test') },
          { status: 'FAILED', diagnosis: diag('product') },
          { status: 'PASSED', diagnosis: null },
        ],
      },
    ],
    requirements: [],
  });
  const overview = await readRiskOverview(prisma, 'p1');
  const row = overview.rows[0];
  assert.equal(row.module, 'ACC');
  assert.equal(row.recentFailures, 2);
  assert.equal(row.recentResults, 3);
  assert.ok(row.failureRate >= 0.66);
  assert.ok(row.score > 0);
});

test('fallos environment/infra no cuentan como propios', async () => {
  const prisma = makePrisma({
    scenarios: [
      {
        id: 's1', caseCode: 'TC-CKT-001', flakiness: null,
        results: [
          { status: 'FAILED', diagnosis: diag('environment') },
          { status: 'FAILED', diagnosis: diag('infra') },
          { status: 'FAILED', diagnosis: diag('test') },
          { status: 'PASSED', diagnosis: null },
        ],
      },
    ],
    requirements: [],
  });
  const overview = await readRiskOverview(prisma, 'p1');
  assert.equal(overview.rows[0].recentFailures, 1);
});

test('escenarios en cuarentena suben el score', async () => {
  const prisma = makePrisma({
    scenarios: [
      { id: 'a', caseCode: 'TC-ACC-001', flakiness: { state: 'QUARANTINED' }, results: [] },
      { id: 'b', caseCode: 'TC-ACC-002', flakiness: null, results: [] },
      { id: 'c', caseCode: 'TC-RPT-001', flakiness: null, results: [] },
    ],
    requirements: [],
  });
  const overview = await readRiskOverview(prisma, 'p1');
  const acc = overview.rows.find(r => r.module === 'ACC');
  const rpt = overview.rows.find(r => r.module === 'RPT');
  assert.ok(acc.score > rpt.score, 'ACC con cuarentena debe estar más arriba');
});

test('requisitos sin escenarios suben uncoveredRequirements', async () => {
  const prisma = makePrisma({
    scenarios: [{ id: 'a', caseCode: 'TC-ACC-001', flakiness: null, results: [] }],
    requirements: [
      { id: 'r1', externalKey: 'TC-ACC-010', scenarios: [] },
      { id: 'r2', externalKey: 'TC-ACC-020', scenarios: [{ id: 'a' }] },
      { id: 'r3', externalKey: null, scenarios: [] },
    ],
  });
  const overview = await readRiskOverview(prisma, 'p1');
  const acc = overview.rows.find(r => r.module === 'ACC');
  const noMod = overview.rows.find(r => r.label === 'Sin módulo');
  assert.equal(acc.uncoveredRequirements, 1);
  assert.equal(noMod.uncoveredRequirements, 1);
  assert.equal(overview.summary.uncoveredRequirements, 2);
});

test('rows se ordenan por score descendente y summary nombra el top-3', async () => {
  const prisma = makePrisma({
    scenarios: [
      { id: 'a', caseCode: 'TC-AAA-001', flakiness: { state: 'QUARANTINED' }, results: [{ status: 'FAILED', diagnosis: diag('product') }] },
      { id: 'b', caseCode: 'TC-BBB-001', flakiness: null, results: [{ status: 'PASSED', diagnosis: null }] },
      { id: 'c', caseCode: 'TC-CCC-001', flakiness: { state: 'QUARANTINED' }, results: [] },
    ],
    requirements: [],
  });
  const overview = await readRiskOverview(prisma, 'p1');
  assert.equal(overview.rows[0].label, 'AAA');
  assert.ok(overview.summary.topModules.includes('AAA'));
  assert.ok(overview.summary.topModules.length <= 3);
});

test('escenario sin caseCode cae en Sin módulo', async () => {
  const prisma = makePrisma({
    scenarios: [{ id: 'z', caseCode: null, flakiness: null, results: [] }],
    requirements: [],
  });
  const overview = await readRiskOverview(prisma, 'p1');
  assert.equal(overview.rows[0].label, 'Sin módulo');
});
