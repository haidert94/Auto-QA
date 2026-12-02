const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { exportWorkGraph } = require('../dist/reports/work-graph');

test('exports only scoped project records and preserves observed traceability', async () => {
  const [projectId, org, user, requirementId, scenarioId, pageId, resultId] = Array.from({ length: 7 }, randomUUID);
  const now = new Date('2026-11-30T16:00:00Z');
  const scoped = { organizationId: org, role: 'VIEWER', userId: user };
  const prisma = {
    project: { async findFirst({ where }) {
      assert.equal(where.id, projectId);
      assert.equal(where.organizationId, org);
      assert.deepEqual(where.OR, [{ ownerId: user }, { members: { some: { userId: user } } }]);
      return { id: projectId, name: 'Proyecto de prueba' };
    } },
    requirement: { async findMany({ where }) {
      assert.equal(where.projectId, projectId);
      return [{ id: requirementId, title: 'Consultar catálogo', externalKey: 'REQ-01' }];
    } },
    testScenario: { async findMany({ where }) {
      assert.equal(where.projectId, projectId);
      return [{ id: scenarioId, title: 'Abrir catálogo', caseCode: 'SC-01', requirementId }];
    } },
    explorationPage: { async findMany({ where }) {
      assert.equal(where.exploration.projectId, projectId);
      return [{ id: pageId, url: 'https://qa.example/catalogo?marcador=demo#detalle', title: 'Catálogo', visitedAt: now, httpStatus: 200 }];
    } },
    testResult: { async findMany({ where }) {
      assert.equal(where.run.projectId, projectId);
      return [{ id: resultId, scenarioId, status: 'PASSED', durationMs: 112, run: { createdAt: now },
        scenario: { title: 'Abrir catálogo', caseCode: 'SC-01' } }];
    } },
  };
  const snapshot = await exportWorkGraph(prisma, projectId, scoped);
  assert.equal(snapshot.format, 'autoqa-work-graph-v1');
  assert.equal(snapshot.nodes.length, 4);
  assert.equal(snapshot.nodes.find((node) => node.kind === 'route').title, '/catalogo');
  assert.doesNotMatch(JSON.stringify(snapshot), /qa\.example|marcador|#detalle/);
  assert.deepEqual(snapshot.links, [
    { from: 'requirement:' + requirementId, to: 'scenario:' + scenarioId },
    { from: 'scenario:' + scenarioId, to: 'result:' + resultId },
  ]);
  await assert.rejects(exportWorkGraph({ project: { findFirst: async () => null } }, projectId, scoped),
    { message: 'Proyecto no encontrado.' });
});
