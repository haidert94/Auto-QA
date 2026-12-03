// Agregador PR impact. Sin BD: Prisma mock que simula testScenario.findMany.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { readPrImpact, resolveModules } = require('../dist/reports/pr-impact');

function makePrisma(scenarios) {
  return { testScenario: { findMany: async () => scenarios } };
}

test('resolveModules normaliza y deduplica', () => {
  const resolved = resolveModules({ modules: ['acc', 'ACC', ' CKT '] });
  assert.deepEqual(resolved, ['ACC', 'CKT']);
});

test('resolveModules infiere módulos desde changedPaths con prefix match', () => {
  const resolved = resolveModules({
    changedPaths: ['src/modules/acc/service.ts', 'docs/readme.md', '/src/modules/ckt/view.tsx'],
    modulePathPatterns: [
      { code: 'ACC', prefix: 'src/modules/acc' },
      { code: 'CKT', prefix: 'src/modules/ckt' },
    ],
  });
  assert.deepEqual(resolved, ['ACC', 'CKT']);
});

test('resolveModules combina modules explícitos y patrones', () => {
  const resolved = resolveModules({
    modules: ['RPT'],
    changedPaths: ['src/modules/acc/foo.ts'],
    modulePathPatterns: [{ code: 'ACC', prefix: 'src/modules/acc' }],
  });
  assert.deepEqual(resolved, ['ACC', 'RPT']);
});

test('impact marca module-match por caseCode', async () => {
  const prisma = makePrisma([
    { id: 's1', caseCode: 'TC-ACC-001', title: 'Login', semanticSnapshots: [] },
    { id: 's2', caseCode: 'TC-RPT-002', title: 'Reporte', semanticSnapshots: [] },
  ]);
  const report = await readPrImpact(prisma, 'p1', { modules: ['ACC'] });
  assert.equal(report.scenarios.length, 1);
  assert.equal(report.scenarios[0].scenarioId, 's1');
  assert.deepEqual(report.scenarios[0].reasons, ['module-match']);
  assert.equal(report.summary.byReason['module-match'], 1);
});

test('impact marca semantic-diff cuando hay affectedSteps', async () => {
  const prisma = makePrisma([
    { id: 's1', caseCode: 'TC-ACC-001', title: 'Login',
      semanticSnapshots: [{ affectedSteps: [2, 3] }] },
    { id: 's2', caseCode: 'TC-RPT-001', title: 'Reporte',
      semanticSnapshots: [{ affectedSteps: [] }] },
  ]);
  const report = await readPrImpact(prisma, 'p1', {});
  assert.equal(report.scenarios.length, 1);
  assert.equal(report.scenarios[0].scenarioId, 's1');
  assert.deepEqual(report.scenarios[0].reasons, ['semantic-diff']);
  assert.deepEqual(report.scenarios[0].affectedSteps, [2, 3]);
});

test('impact acumula ambas razones cuando aplican', async () => {
  const prisma = makePrisma([
    { id: 's1', caseCode: 'TC-ACC-001', title: 'Login',
      semanticSnapshots: [{ affectedSteps: [1] }] },
  ]);
  const report = await readPrImpact(prisma, 'p1', { modules: ['ACC'] });
  assert.equal(report.scenarios.length, 1);
  assert.deepEqual(report.scenarios[0].reasons, ['module-match', 'semantic-diff']);
});

test('escenarios sin razones quedan fuera', async () => {
  const prisma = makePrisma([
    { id: 's', caseCode: 'TC-ZZ-001', title: 'Otro', semanticSnapshots: [] },
  ]);
  const report = await readPrImpact(prisma, 'p1', { modules: ['AAA'] });
  assert.equal(report.scenarios.length, 0);
  assert.equal(report.summary.total, 0);
});
