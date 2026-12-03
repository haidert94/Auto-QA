// Agregador axe. Sin BD: Prisma mock que simula testResult.findMany.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { readAccessibilityOverview } = require('../dist/reports/accessibility-overview');

function makePrisma(results, ignored = []) {
  return {
    testResult: { findMany: async () => results },
    projectAxeIgnore: { findMany: async () => ignored },
  };
}

function violation(id, impact, nodes = 1, help = '') {
  return { id, impact, help, nodes: Array.from({ length: nodes }, () => ({ target: ['x'], failureSummary: null })) };
}

function withAxe(scenario, violations) {
  return { scenario, evidence: { axe: { engine: 'autoqa-axe@1', violations } } };
}

test('resultado sin axe no cuenta', async () => {
  const prisma = makePrisma([{ scenario: { id: 's1', title: 'A', caseCode: null }, evidence: {} }]);
  const overview = await readAccessibilityOverview(prisma, 'p1');
  assert.equal(overview.resultsWithAxe, 0);
  assert.equal(overview.rules.length, 0);
});

test('agrupa violaciones por regla y suma nodos', async () => {
  const prisma = makePrisma([
    withAxe({ id: 's1', title: 'Login', caseCode: 'TC-ACC-001' }, [
      violation('color-contrast', 'serious', 3),
      violation('label', 'critical', 1),
    ]),
    withAxe({ id: 's2', title: 'Catálogo', caseCode: 'TC-CKT-001' }, [
      violation('color-contrast', 'moderate', 2),
    ]),
  ]);
  const overview = await readAccessibilityOverview(prisma, 'p1');
  assert.equal(overview.resultsWithAxe, 2);
  const cc = overview.rules.find(r => r.id === 'color-contrast');
  assert.equal(cc.occurrences, 2);
  assert.equal(cc.totalNodes, 5);
  // peor impacto gana entre 'serious' y 'moderate'.
  assert.equal(cc.impact, 'serious');
  assert.equal(cc.scenarios.length, 2);
});

test('orden: critical antes que serious, luego por occurrences', async () => {
  const prisma = makePrisma([
    withAxe({ id: 's1', title: 'A', caseCode: null }, [
      violation('rule-a', 'serious'), violation('rule-a', 'serious'), violation('rule-a', 'serious'),
      violation('rule-b', 'critical'),
    ]),
  ]);
  const overview = await readAccessibilityOverview(prisma, 'p1');
  assert.equal(overview.rules[0].id, 'rule-b');
  assert.equal(overview.rules[1].id, 'rule-a');
});

test('summary cuenta scenarios únicos afectados', async () => {
  const prisma = makePrisma([
    withAxe({ id: 's1', title: 'A', caseCode: null }, [violation('r', 'minor')]),
    withAxe({ id: 's1', title: 'A', caseCode: null }, [violation('r', 'minor')]),
    withAxe({ id: 's2', title: 'B', caseCode: null }, [violation('r', 'minor')]),
  ]);
  const overview = await readAccessibilityOverview(prisma, 'p1');
  assert.equal(overview.summary.scenariosAffected, 2);
});

test('reglas en la lista de ignores quedan fuera del ranking', async () => {
  const prisma = makePrisma([
    withAxe({ id: 's1', title: 'A', caseCode: null }, [
      violation('color-contrast', 'serious'),
      violation('label', 'critical'),
    ]),
  ], [{ ruleId: 'color-contrast', reason: 'conocido', createdAt: new Date('2026-12-01') }]);
  const overview = await readAccessibilityOverview(prisma, 'p1');
  assert.equal(overview.rules.length, 1);
  assert.equal(overview.rules[0].id, 'label');
  assert.equal(overview.ignored.length, 1);
  assert.equal(overview.ignored[0].ruleId, 'color-contrast');
});

test('rule sin impact válido queda con impact null', async () => {
  const prisma = makePrisma([
    withAxe({ id: 's1', title: 'A', caseCode: null }, [{ id: 'weird', impact: 'bogus', help: '', nodes: [] }]),
  ]);
  const overview = await readAccessibilityOverview(prisma, 'p1');
  assert.equal(overview.rules[0].impact, null);
});
