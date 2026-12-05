const assert = require('node:assert/strict');
const { test } = require('node:test');
const ts = require('typescript');
const { ScenariosService } = require('../dist/scenarios/scenarios.service');
const { RunsService } = require('../dist/runs/runs.service');
const { RunsController } = require('../dist/runs/runs.controller');
const { UsageService } = require('../dist/commerce/usage.service');
const { assertRunQuota } = require('../dist/commerce/usage-quotas');
const { IcspService } = require('../dist/icsp/icsp.service');
const { ReportsService } = require('../dist/reports/reports.service');
const { REPORT_SCENARIO_SCOPE } = require('../dist/runs/run-report-policy');
const { automationSignature, translateAgentActions, readPreparedAutomation } = require('../dist/scenarios/automation-agent');
const { findReusableAutomation } = require('../dist/scenarios/scenario-prelude');
const { generateHarnessedSpec, generateSharedSteps, generateSpec, readAutomationSteps, readGeneratorSteps } = require('../dist/scenarios/playwright-generator');

const workspace = { organizationId: 'test-org' };
const sample = {
  id: 'scenario', projectId: 'project', tags: [],
  title: 'Buscar un producto',
  expectedResult: 'Se muestra el encabezado de resultados',
  steps: [
    { ordinal: 1, action: 'Abre la página de inicio' },
    { ordinal: 2, action: 'Escribe fixture-input en el campo Buscar', data: 'fixture-input' },
    { ordinal: 3, action: 'Pulsa el botón Buscar y comprueba el encabezado Resultados' },
  ],
  automation: null,
};
const actions = [
  { step: 1, kind: 'navigate', target: '/' },
  { step: 2, kind: 'fill-label', target: 'Buscar' },
  { step: 3, kind: 'click-text', target: 'Buscar' },
  { step: 3, kind: 'expect-text', target: 'Resultados' },
];

// Inventario tal y como lo guarda la Exploración en ExplorationPage.elements:
// solo atributos estructurales. El crawler nunca lee .value, así que un dato
// del escenario no puede llegar al prompt por esta vía.
const explorationElements = [
  { tag: 'input', name: 'q' },
  { tag: 'button', testid: 'buscar', testidAttr: 'data-testid', text: 'Buscar' },
];
const inventoryActions = [
  { step: 1, kind: 'navigate', target: '/' },
  { step: 2, kind: 'fill', target: '[name="q"]' },
  { step: 3, kind: 'click', target: '[data-testid="buscar"]' },
  { step: 3, kind: 'expect-text', target: 'Resultados' },
];

function fixture(
  dispatch, row = { ...sample }, environment = { id: 'qa', authorizationConfirmed: true, readOnly: true },
  explorationPages = null,
) {
  const prisma = {
    async $transaction(callback) { return callback(prisma); },
    async $queryRaw() { return [{ id: row.id }]; },
    project: { async findFirst() { return { id: 'project' }; } },
    environment: { async findFirst() { return environment; } },
    exploration: { async findFirst({ where }) {
      assert.equal(where.status, 'COMPLETED');
      assert.equal(where.projectId, 'project');
      return explorationPages ? { pages: explorationPages } : null;
    } },
    testScenario: {
      async findFirst() { return { ...row }; },
      async findMany() { return [{ ...row }]; },
      async updateMany({ where, data }) {
        if (row.title !== where.title) return { count: 0 };
        row.automation = JSON.parse(JSON.stringify(data.automation));
        return { count: 1 };
      },
    },
    testRun: {
      async create({ data }) { return JSON.parse(JSON.stringify(data)); },
    },
  };
  const reservations = [];
  const usage = { async reserveRun(_organization, _project, _key, request, transaction) {
    assert.equal(transaction, prisma);
    reservations.push(request);
  } };
  return { row, reservations, service: new ScenariosService(prisma, { dispatch }), runs: new RunsService(prisma, usage, {}, {}) };
}

test('prepara un escenario en lenguaje natural, guarda la versión y reutiliza sus acciones al encolar', async () => {
  let calls = 0;
  const { row, service, runs } = fixture(async ({ operation, prompt, organizationId }) => {
    calls++;
    assert.equal(operation, 'automation-codegen');
    assert.equal(organizationId, workspace.organizationId);
    assert.match(prompt, /Abre la página de inicio/);
    assert.ok(!prompt.includes('fixture-input'));
    return { model: 'model-test', text: JSON.stringify({ actions }) };
  });
  const list = async () => (await service.list('project', workspace))[0];
  assert.equal((await list()).playwright, null);
  const preview = await service.generatePlaywright('project', 'scenario', workspace);
  assert.equal(preview.automationId, null);
  assert.equal(calls, 0);
  const prepared = await service.preparePlaywright('project', 'scenario', workspace);
  assert.equal(calls, 1);
  assert.equal(prepared.automationId, row.automation.id);
  const listed = await list();
  assert.deepEqual(listed.playwright, { automationId: prepared.automationId, filename: prepared.filename });
  assert.ok(!Object.hasOwn(listed, 'automation'));
  assert.match(prepared.code, /import \* as steps from '\.\/autoqa-steps'/);
  assert.match(prepared.code, /await steps\.step_fill_label_[a-f0-9]+\(page, 'fixture-input'\)/);
  assert.equal(prepared.hasAssertions, true);
  const shared = await service.sharedPlaywrightSteps('project', workspace);
  assert.equal(shared.filename, prepared.sharedStepsFilename);
  assert.match(shared.code, /page\.getByLabel\('Buscar', \{ exact: true \}\)\.fill\(data\)/);
  assert.match(shared.code, /expect\(page\.getByText\('Resultados'\)\)\.toBeVisible/);
  assert.ok(!shared.code.includes('fixture-input'));
  assert.equal((await service.generatePlaywright('project', 'scenario', workspace)).code, prepared.code);
  assert.equal((await service.preparePlaywright('project', 'scenario', workspace)).automationId, prepared.automationId);
  assert.equal(calls, 1);

  const queued = await runs.create('project', 'scenario', { environmentId: 'qa', automationId: prepared.automationId }, workspace);
  const snapshot = readPreparedAutomation(queued.automation);
  assert.deepEqual(snapshot.steps.map(step => step.action), ['navigate: /', 'fill-label: Buscar', 'click-text: Buscar', 'expect-text: Resultados']);
  const workerSpec = generateHarnessedSpec({ id: 'scenario', title: snapshot.title, steps: snapshot.steps }, {
    baseUrl: 'https://example.test', allowedHosts: ['example.test'], allowedPaths: [], excludedPaths: [],
  }, { sharedSteps: true });
  for (const line of prepared.code.split('\n').filter(line => line.trim().startsWith('await '))) {
    assert.ok(workerSpec.includes(line), 'El worker usa las acciones del archivo revisado');
  }
  for (const spec of [prepared.code, workerSpec, shared.code]) {
    const compiled = ts.transpileModule(spec, { reportDiagnostics: true });
    assert.deepEqual(compiled.diagnostics, []);
  }

  row.tags = ['@manual'];
  assert.equal((await list()).playwright, null);
  row.tags = [];
  row.title = 'Escenario editado';
  assert.equal((await list()).playwright, null);
  assert.equal((await service.generatePlaywright('project', 'scenario', workspace)).automationId, null);
  await assert.rejects(runs.create('project', 'scenario', { environmentId: 'qa', automationId: prepared.automationId }, workspace), /automatización cambió/);
  assert.equal(snapshot.title, sample.title);
  assert.notEqual((await service.preparePlaywright('project', 'scenario', workspace)).automationId, prepared.automationId);
  assert.equal(calls, 2);
});

test('separa datos en pasos de formulario y comparte acciones y aserciones entre escenarios', async () => {
  const rows = ['fixture-alpha', 'fixture-beta', 'fixture-gamma'].map((input, index) => ({
    ...sample,
    id: 'mobile-' + index,
    title: '[COMPAT:CHROMIUM] [MOBILE] Completar compra ' + index,
    steps: [
      { ordinal: 1, action: 'navigate: /' },
      { ordinal: 2, action: 'fill: input[lang|=en] | ' + input },
      { ordinal: 3, action: 'fill-label: Código postal | 10000' },
      { ordinal: 4, action: 'expect-text: Payment Information' },
    ],
  }));
  const service = new ScenariosService({
    project: { async findFirst() { return { id: 'project' }; } },
    testScenario: {
      async findFirst({ where }) { return rows.find(row => row.id === where.id); },
      async findMany() { return rows; },
      async updateMany({ where, data }) {
        const row = rows.find(row => row.id === where.id);
        row.automation = JSON.parse(JSON.stringify(data.automation));
        return { count: 1 };
      },
    },
  }, { async dispatch() { assert.fail('Los pasos estructurados ya contienen las acciones y aserciones'); } });
  const before = await service.insights('project', workspace);
  assert.equal(before.preparedScenarios, 0);
  assert.equal(before.deviationGroups, 4);
  for (const row of rows) {
    const prepared = await service.preparePlaywright('project', row.id, workspace);
    assert.ok(prepared.automationId);
    assert.equal(prepared.hasAssertions, true);
    assert.equal(row.automation.steps[1].action, 'fill: input[lang|=en]');
    assert.equal(row.automation.steps[1].data, row.steps[1].action.split(' | ')[1]);
    assert.match(prepared.code, /await steps\.step_fill_[a-f0-9]+\(page, 'fixture-\w+'\)/);
    assert.match(prepared.code, /await steps\.step_expect_text_[a-f0-9]+\(page\)/);
  }
  const artifact = await service.sharedPlaywrightSteps('project', workspace);
  assert.equal(artifact.code.split("locator('input[lang|=en]')").length - 1, 1);
  assert.equal(artifact.code.split("'Payment Information'").length - 1, 1);
  assert.ok(!artifact.code.includes('10000'));
  assert.ok(!artifact.code.includes('fixture-'));
  const after = await service.insights('project', workspace);
  assert.equal(after.preparedScenarios, 3);
  assert.equal(after.sharedSteps, 4);
  assert.equal(after.deviationGroups, 0);
  assert.deepEqual(after.groups, []);
  assert.deepEqual(readAutomationSteps([{ ordinal: 1, action: 'fill: input[lang|=en]', data: 'x' }])[0],
    { ordinal: 1, action: 'fill: input[lang|=en]', data: 'x', expected: undefined });
});

test('indica qué paso de formulario carece de datos', async () => {
  const row = { ...sample, steps: [{ ordinal: 1, action: 'fill: #postal-code' }] };
  const { service } = fixture(async () => assert.fail('La IA no debe inventar un dato'), row);
  const result = await service.preparePlaywright('project', row.id, workspace);
  assert.equal(result.automationId, null);
  // El aviso dice qué dato falta, no solo que falta algo: el texto sale del
  // dataHint de la DSL, así que cada verbo explica lo suyo.
  assert.match(result.notice, /Faltan datos en los pasos 1 \(fill: valor a escribir\)\./);
  assert.equal(row.automation, null);
});

test('el aviso de datos que faltan no es solo para fill', async () => {
  // select sin su opción generaba selectOption(''), que compila, pasa el
  // linter y falla en ejecución. Ahora no se genera y el aviso dice cuál es.
  const row = { ...sample, steps: [{ ordinal: 1, action: 'select: #pais' }] };
  const { service } = fixture(async () => assert.fail('La IA no debe inventar un dato'), row);
  const result = await service.preparePlaywright('project', row.id, workspace);
  assert.equal(result.automationId, null);
  assert.match(result.notice, /Faltan datos en los pasos 1 \(select: valor de la opción\)\./);
  assert.equal(row.automation, null);
});

test('el reporte consolidado espera la primera ejecución finalizada e ignora las canceladas', async () => {
  let active = { id: 'active-run' };
  const runs = [{ id: 'canceled', scenarioId: 'scenario', status: 'CANCELED', createdAt: new Date(), results: [] }];
  let documentReads = 0;
  const prisma = {
    async $queryRaw() { return []; },
    project: { async findFirst({ where }) {
      assert.equal(where.organizationId, workspace.organizationId);
      return { id: 'project' };
    } },
    requirement: { async findMany() { return [{ id: 'requirement', title: 'Requisito' }]; } },
    monitor: { async findMany() { return []; } },
    performanceAudit: { async findMany() { return []; } },
    loadTest: { async findMany() { return []; } },
    uxAudit: { async findMany() { return []; } },
    testScenario: { async findMany() { return [{ id: 'scenario', title: 'Escenario', requirementId: 'requirement' }]; } },
    testRun: {
      async findFirst({ where }) {
        assert.deepEqual(where, { projectId: 'project', status: { in: ['QUEUED', 'RUNNING'] } });
        return active;
      },
      async findMany({ where }) {
        assert.deepEqual(where, { projectId: 'project', status: { in: ['COMPLETED', 'FAILED'] }, ...REPORT_SCENARIO_SCOPE });
        return runs.filter(run => where.status.in.includes(run.status));
      },
    },
  };
  const documents = { async report() { documentReads++; return { ipa: { score: 80 }, analysis: null }; } };
  const reports = new ReportsService(prisma, documents, new IcspService(prisma));
  await assert.rejects(reports.export('project', workspace), /cuando finalicen las ejecuciones/);
  active = null;
  await assert.rejects(reports.export('project', workspace), /primera ejecución finalizada/);
  assert.equal(documentReads, 0);
  runs.push({ id: 'done', scenarioId: 'scenario', status: 'FAILED', createdAt: new Date(), results: [] });
  const report = await reports.export('project', workspace);
  assert.equal(report.icsp.counts.runs, 1);
  assert.equal(report.traceability[0].scenarios[0].lastRun.id, 'done');
  assert.equal(documentReads, 1);
});

test('la actividad cuenta solo las ejecuciones en curso y en cola del proyecto autorizado', async () => {
  const queuedAt = new Date(Date.now() - 125000);
  let counts = [{ status: 'QUEUED', errorCode: null, _count: { _all: 2 }, _min: { createdAt: queuedAt } }];
  const prisma = {
    async $queryRaw() { return []; },
    project: { async findFirst({ where }) {
      assert.deepEqual(where, { id: 'project', organizationId: workspace.organizationId });
      return { id: 'project' };
    } },
    testRun: { async groupBy(query) {
      assert.deepEqual(query, {
        by: ['status', 'errorCode'], where: { projectId: 'project', status: { in: ['RUNNING', 'QUEUED'] } }, _count: { _all: true }, _min: { createdAt: true },
      });
      return counts;
    } },
  };
  const controller = new RunsController(new RunsService(prisma, {}, {}, {}));
  const { oldestQueuedSeconds, ...queuedActivity } = await controller.activity('project', workspace);
  assert.deepEqual(queuedActivity, { running: 0, queued: 2, stopping: 0 });
  assert.ok(oldestQueuedSeconds >= 125 && oldestQueuedSeconds < 180);
  counts = [
    { status: 'RUNNING', errorCode: null, _count: { _all: 1 }, _min: { createdAt: null } },
    { status: 'RUNNING', errorCode: 'cancel-requested', _count: { _all: 2 }, _min: { createdAt: null } },
  ];
  assert.deepEqual(await controller.activity('project', workspace), { running: 1, queued: 0, stopping: 2, oldestQueuedSeconds: 0 });
  counts = [];
  assert.deepEqual(await controller.activity('project', workspace), { running: 0, queued: 0, stopping: 0, oldestQueuedSeconds: 0 });
});

test('detener cancela la cola, libera solo sus reservas y solicita detener las activas del proyecto', async () => {
  let queued = [{ runKey: 'queued-1' }, { runKey: null }];
  let running = 1;
  let released = 0;
  const qualityAudit = { async updateManyAndReturn() { return []; }, async updateMany() { return { count: 0 }; } };
  const tx = {
    performanceAudit: qualityAudit, loadTest: qualityAudit, uxAudit: qualityAudit, monitorCheck: qualityAudit,
    automationValidation: { async updateMany({ where, data }) {
      assert.equal(where.projectId, 'project');
      assert.equal(data.status, 'CANCELED');
      return { count: 0 };
    } },
    testRun: {
      async updateManyAndReturn({ where, data, select }) {
        assert.deepEqual(where, { projectId: 'project', status: 'QUEUED' });
        assert.deepEqual(select, { runKey: true });
        assert.equal(data.status, 'CANCELED');
        assert.equal(data.errorCode, 'canceled-by-user');
        assert.ok(data.completedAt instanceof Date);
        const canceled = queued;
        queued = [];
        return canceled;
      },
      async updateMany({ where, data }) {
        assert.equal(where.projectId, 'project');
        assert.equal(where.status, 'RUNNING');
        assert.deepEqual(data, { errorCode: 'cancel-requested' });
        const count = running;
        running = 0;
        return { count };
      },
    },
    meteredRun: { async updateMany({ where, data }) {
      assert.deepEqual(where, { projectId: 'project', organizationId: workspace.organizationId,
        runKey: { in: ['queued-1'] }, completedAt: null });
      assert.equal(data.browserSeconds, 0);
      released++;
    } },
  };
  const prisma = {
    project: { async findFirst({ where }) {
      assert.equal(where.organizationId, workspace.organizationId);
      return where.id === 'project' ? { id: where.id } : null;
    } },
    $transaction: callback => callback(tx),
  };
  const controller = new RunsController(new RunsService(prisma, {}, {}, {}));
  await assert.rejects(controller.cancel('other-project', workspace), /Proyecto no encontrado/);
  assert.deepEqual(await controller.cancel('project', workspace), { queuedCanceled: 2, runningRequested: 1 });
  assert.deepEqual(await controller.cancel('project', workspace), { queuedCanceled: 0, runningRequested: 0 });
  assert.equal(released, 1);
});

test('consulta las ejecuciones pedidas sin salir del alcance del proyecto', async () => {
  const first = '10000000-0000-4000-8000-000000000001';
  const second = '10000000-0000-4000-8000-000000000002';
  const prisma = {
    project: { async findFirst({ where }) {
      assert.deepEqual(where, { id: 'project', organizationId: workspace.organizationId });
      return { id: 'project' };
    } },
    testRun: { async findMany({ where }) {
      assert.deepEqual(where, { projectId: 'project', id: { in: [first, second] } });
      return [{ id: first, status: 'RUNNING' }];
    } },
  };
  const controller = new RunsController(new RunsService(prisma, {}, {}, {}));
  assert.deepEqual(await controller.list('project', [first, second].join(','), workspace), [{ id: first, status: 'RUNNING' }]);
  assert.throws(() => controller.list('project', 'invalid', workspace), /identificadores válidos/);
  assert.throws(() => controller.list('project', Array(101).fill(first).join(','), workspace), /identificadores válidos/);
});

test('el historial del reporte omite canceladas antes del límite y conserva ejecuciones activas', async () => {
  const runs = [
    { id: 'canceled', status: 'CANCELED' },
    { id: 'waiting', status: 'QUEUED' },
    { id: 'running', status: 'RUNNING' },
    { id: 'completed', status: 'COMPLETED' },
  ];
  const prisma = {
    project: { async findFirst({ where }) {
      assert.deepEqual(where, { id: 'project', organizationId: workspace.organizationId });
      return { id: 'project' };
    } },
    testRun: { async findMany({ where, take }) {
      assert.equal(where.projectId, 'project');
      assert.equal(take, 100);
      return runs.filter(run => run.status !== where.status?.not).slice(0, take);
    } },
  };
  const controller = new RunsController(new RunsService(prisma, {}, {}, {}));
  assert.deepEqual(await controller.list('project', undefined, workspace, 'report'), runs.slice(1));
  assert.deepEqual(await controller.list('project', undefined, workspace), runs);
});

test('Enterprise muestra minutos sin límite y reserva navegador respetando la simultaneidad', async () => {
  const browser = { code: 'BROWSER_TESTS', availability: 'OPERATIONAL', browsers: ['CHROMIUM'], monthlyLimit: null };
  const plan = { code: 'enterprise', parallelRuns: 8, maxProjects: 999, maxRoles: 999, capabilities: [browser] };
  const subscription = { plan, status: 'ACTIVE', periodEndsAt: new Date(Date.now() + 60000) };
  let active = 0;
  let reserved = 0;
  const tx = {
    async $queryRaw() {},
    subscription: { async findUnique() { return subscription; } },
    project: { async findFirst() { return { id: 'project' }; }, async findMany() { return []; } },
    meteredMonitor: { async count() { return 0; } },
    meteredRun: {
      async findUnique() { return null; },
      async count() { return 0; },
      async aggregate({ where }) {
        return where.completedAt === null
          ? { _sum: { reservedBrowserSeconds: reserved }, _count: active }
          : { _sum: { browserSeconds: 0 }, _count: 0 };
      },
      async create({ data }) { active++; reserved += data.reservedBrowserSeconds; return data; },
    },
  };
  const usage = new UsageService({ $transaction: callback => callback(tx) });
  const reserve = key => usage.reserveRun('test-org', 'project', key, { kind: 'BROWSER', browser: 'CHROMIUM', browserSeconds: 120 });
  assert.deepEqual((await usage.summary('test-org')).browser, {
    secondsUsed: 0, secondsReserved: 0, minutesLimit: null, availability: 'OPERATIONAL',
  });
  assert.equal((await reserve('run-1')).reservedBrowserSeconds, 120);
  assert.equal((await usage.summary('test-org')).browser.secondsReserved, 120);

  active = 8;
  await assert.rejects(reserve('run-2'), error => {
    assert.match(error.message, /ejecuciones simultáneas/);
    assert.equal(error.getResponse().code, 'RUN_CONCURRENCY_LIMIT');
    return true;
  });
  active = 1;
  browser.monthlyLimit = 3;
  assert.equal((await usage.summary('test-org')).browser.minutesLimit, 3);
  await assert.rejects(reserve('run-2'), /minutos de navegador/);
  browser.monthlyLimit = null;
  browser.availability = 'NOT_INCLUDED';
  assert.equal((await usage.summary('test-org')).browser.minutesLimit, 0);
  await assert.rejects(reserve('run-2'), /no está incluida/);
});

test('reserva y registra el navegador de compatibilidad, con prioridad para la elección explícita', async () => {
  const { row, runs, reservations } = fixture(async () => {});
  async function queue(expected, explicit) {
    const run = await runs.create('project', 'scenario', { environmentId: 'qa', targetBrowser: explicit }, workspace);
    assert.equal(run.targetBrowser, expected);
    assert.equal(reservations.at(-1).browser, expected);
  }

  await queue('CHROMIUM');
  row.title = '[COMPAT:WEBKIT] Página de inicio accesible';
  row.tags = ['@compatibility', '@webkit', '@chromium'];
  await queue('WEBKIT');
  await queue('CHROMIUM', 'CHROMIUM');
  row.title = '[COMPAT] Página de inicio accesible';
  row.tags = ['@compatibility', '@firefox'];
  await queue('FIREFOX');
  row.tags = ['@compatibilidad', '@webkit'];
  await queue('WEBKIT');
});

test('la cuota admite los motores de compatibilidad solo si están incluidos en el plan', () => {
  const browser = { code: 'BROWSER_TESTS', availability: 'OPERATIONAL', browsers: ['CHROMIUM'], monthlyLimit: null };
  const compatibility = { code: 'CROSS_BROWSER', availability: 'OPERATIONAL', browsers: ['CHROMIUM', 'FIREFOX', 'WEBKIT'] };
  const plan = { code: 'enterprise', parallelRuns: 8, capabilities: [browser, compatibility] };
  const counters = { running: 0, browserSeconds: 0, performanceRuns: 0 };
  for (const target of ['FIREFOX', 'WEBKIT']) {
    const request = { kind: 'BROWSER', browser: target, browserSeconds: 120 };
    assert.doesNotThrow(() => assertRunQuota(plan, request, counters));
    assert.throws(() => assertRunQuota({ ...plan, capabilities: [browser] }, request, counters), /Navegador fuera del plan/);
    assert.throws(() => assertRunQuota({ ...plan, capabilities: [browser, { ...compatibility, availability: 'UPCOMING' }] },
      request, counters), /Navegador fuera del plan/);
  }
});

test('exige una confirmación vigente para encolar cambios con datos de prueba', async () => {
  const authorizedAt = new Date('2026-11-19T12:00:00.000Z');
  const environment = { id: 'qa', type: 'QA', authorizationConfirmed: true, readOnly: false, authorizedAt };
  const { runs } = fixture(async () => {}, { ...sample }, environment);
  const queue = (writeAuthorizationAt) => runs.create('project', 'scenario', { environmentId: 'qa', writeAuthorizationAt }, workspace);

  await assert.rejects(queue(), /falta confirmar/);
  await assert.rejects(queue('2026-11-18T12:00:00.000Z'), /entorno cambió/);
  assert.equal((await queue(authorizedAt.toISOString())).writeAuthorizationAt, authorizedAt.toISOString());
  environment.type = 'PRODUCTION';
  await assert.rejects(queue(authorizedAt.toISOString()), /Desarrollo, QA o Preproducción/);
  environment.readOnly = true;
  await assert.rejects(queue(authorizedAt.toISOString()), /entorno cambió/);
  assert.equal((await queue()).writeAuthorizationAt, null);
  environment.authorizationConfirmed = false;
  await assert.rejects(queue(), /Confirma la autorización/);
});

test('mantiene en revisión un caso incompleto y omite el agente para un caso manual', async () => {
  let calls = 0;
  const { row, service } = fixture(async () => {
    calls++;
    return { model: 'model-test', text: JSON.stringify({ actions: actions.slice(0, 2) }) };
  });
  const result = await service.preparePlaywright('project', 'scenario', workspace);
  assert.equal(result.automationId, null);
  assert.match(result.notice, /no pudo completar/);
  assert.match(result.code, /TODO/);
  assert.equal(row.automation, null);
  row.tags = ['@manual'];
  await assert.rejects(service.preparePlaywright('project', 'scenario', workspace), /ejecución manual/);
  assert.equal(calls, 1);
});

test('valida el orden, la cobertura, las aserciones, los destinos y los datos de entrada', () => {
  assert.ok(translateAgentActions(actions, sample.steps));
  assert.ok(translateAgentActions([{ ...actions[0], target: '/search?q=products' }, ...actions.slice(1)], sample.steps));
  assert.equal(translateAgentActions(actions.slice(1), sample.steps), null);
  assert.equal(translateAgentActions(actions.slice(0, -1), sample.steps), null);
  assert.equal(translateAgentActions([{ ...actions[0], target: '//outside.example.test' }, ...actions.slice(1)], sample.steps), null);
  assert.equal(translateAgentActions([{ ...actions[0], kind: 'unsupported' }, ...actions.slice(1)], sample.steps), null);
  assert.equal(translateAgentActions(actions, sample.steps.map(step => ({ ...step, data: undefined }))), null);
  assert.equal(translateAgentActions([{ ...actions[0], target: '/\ninvalid' }, ...actions.slice(1)], sample.steps), null);
  assert.equal(readPreparedAutomation({ id: 'run', signature: 'signature', title: 'Title', steps: sample.steps }), null);
});

test('la automatización conserva la comprobación HTTP explícita del escenario', () => {
  const source = [{ ordinal: 1, action: 'expect-http-ok: https://example.test/' }];
  assert.equal(translateAgentActions([{ step: 1, kind: 'expect-url', target: '/' }], source), null);
  assert.deepEqual(
    translateAgentActions([{ step: 1, kind: 'expect-http-ok', target: '/' }], source).map(step => step.action),
    ['expect-http-ok: /'],
  );
});

test('las instrucciones sin traducir se conservan como comentarios de revisión', () => {
  const spec = generateSpec({ id: 'scenario', title: 'Caso', steps: [{ ordinal: 1, action: 'Primera línea\u2028Segunda línea' }] });
  assert.match(spec, /\/\/ TODO: Primera línea\n\s*\/\/ Segunda línea/);
});

test('aplica al escenario solo la ruta comprobada del iframe y protege versiones posteriores', async () => {
  const steps = readGeneratorSteps(translateAgentActions(actions, sample.steps));
  const scenario = { ...sample, steps };
  const automation = { id: 'executed', signature: automationSignature(scenario), title: scenario.title, steps };
  scenario.automation = automation;
  const frames = ['iframe[id="checkout"]', 'iframe[name="summary"]'];
  const result = {
    status: 'FAILED', scenario, run: { scenarioId: scenario.id, automation },
    evidence: { frameRepair: { step: 4, frames } },
  };
  let writes = 0;
  const prisma = {
    project: { async findFirst() { return { id: 'project' }; } },
    testResult: { async findFirst({ where }) {
      assert.equal(where.run.projectId, scenario.projectId);
      assert.equal(where.scenario.archivedAt, null);
      return result;
    } },
    testScenario: { async updateMany({ where, data }) {
      assert.deepEqual(where.automation.equals, automation);
      assert.deepEqual(where.steps.equals, scenario.steps);
      writes++;
      scenario.automation = data.automation;
      return { count: 1 };
    } },
  };
  const service = new RunsService(prisma, {}, {}, {});
  const apply = () => service.applyFrameRepair('project', 'run', 'result', workspace);

  assert.ok(findReusableAutomation({ ...scenario, id: 'otro-escenario' }, [scenario]));
  result.evidence.frameRepair.frames = ['iframe:nth-child(1)'];
  await assert.rejects(apply(), { status: 400 });
  result.evidence.frameRepair.frames = frames;
  const saved = await apply();
  assert.notEqual(saved.automationId, automation.id);
  const current = readPreparedAutomation(scenario.automation);
  assert.deepEqual(current.steps, [...steps.slice(0, 3), { ...steps[3], frames }]);
  assert.equal(findReusableAutomation({ ...scenario, id: 'otro-escenario' }, [scenario]), null);
  assert.match(generateSharedSteps(current.steps), /frameLocator\('iframe\[id="checkout"\]'\)\.frameLocator\('iframe\[name="summary"\]'\)\.getByText\('Resultados'\)\)\.toBeVisible\(\)/);
  await assert.rejects(apply(), { status: 409 });
  assert.equal(writes, 1);
});

test('el prompt del generador cita el inventario real de la exploración', async () => {
  const pages = [{ url: 'https://app.test/buscar', elements: explorationElements }];
  let prompt = null;
  const { row, service } = fixture(
    async (request) => { prompt = request.prompt; return { model: 'model-test', text: JSON.stringify({ actions: inventoryActions }) }; },
    { ...sample }, undefined, pages,
  );
  const prepared = await service.preparePlaywright('project', 'scenario', workspace);
  // El inventario llega al prompt como líneas DSL citables, con la misma
  // regla de exclusividad que ya reciben los agentes de escenarios.
  assert.ok(prompt.includes('Inventario real de elementos de la aplicación'));
  assert.ok(prompt.includes('# /buscar'));
  assert.ok(prompt.includes('fill: [name="q"]'));
  assert.ok(prompt.includes('click: [data-testid="buscar"]'));
  assert.ok(prompt.includes('usa EXCLUSIVAMENTE una línea de este inventario'));
  // Y el dato sensible del paso 2 sigue redactado: el inventario es
  // estructural y no se salta la disciplina de projected().
  assert.ok(!prompt.includes('fixture-input'));
  assert.equal(prepared.automationId, row.automation.id);
  assert.deepEqual(
    row.automation.steps.map(step => step.action),
    ['navigate: /', 'fill: [name="q"]', 'click: [data-testid="buscar"]', 'expect-text: Resultados'],
  );
});

test('rechaza un selector CSS que el inventario de la exploración no respalda', async () => {
  const pages = [{ url: 'https://app.test/buscar', elements: explorationElements }];
  // El agente devuelve un selector que no está en el inventario: es una
  // inferencia a partir de la prosa del caso, el único campo que antes
  // ninguna validación podía comprobar.
  const invented = inventoryActions.map(action => action.kind === 'click' ? { ...action, target: '#pagar' } : action);
  const { row, service } = fixture(
    async () => ({ model: 'model-test', text: JSON.stringify({ actions: invented }) }),
    { ...sample }, undefined, pages,
  );
  const result = await service.preparePlaywright('project', 'scenario', workspace);
  assert.equal(result.automationId, null);
  assert.match(result.notice, /no pudo completar/);
  assert.equal(row.automation, null);
});

test('con inventario sigue aceptando texto y etiqueta para lo que la exploración no cubrió', async () => {
  const pages = [{ url: 'https://app.test/buscar', elements: explorationElements }];
  // Decisión deliberada: el elemento que aparece tras una interacción previa
  // o en una página que la exploración no visitó no rompe la generación. La
  // salida es click-text/fill-label, que el escenario sí sustenta.
  const viaText = [
    { step: 1, kind: 'navigate', target: '/' },
    { step: 2, kind: 'fill-label', target: 'Buscar' },
    { step: 3, kind: 'click-text', target: 'Pagar ahora' },
    { step: 3, kind: 'expect-text', target: 'Resultados' },
  ];
  const { row, service } = fixture(
    async () => ({ model: 'model-test', text: JSON.stringify({ actions: viaText }) }),
    { ...sample }, undefined, pages,
  );
  const prepared = await service.preparePlaywright('project', 'scenario', workspace);
  assert.equal(prepared.automationId, row.automation.id);
  assert.ok(prepared.code.includes('Pagar ahora'));
});

test('sin exploración previa el prompt no trae inventario y nada se endurece', async () => {
  let prompt = null;
  // Mismo selector inventado que el caso anterior rechaza: sin inventario no
  // hay nada contra lo que comprobarlo y un proyecto sin exploración genera
  // exactamente como antes de esta feature.
  const invented = inventoryActions.map(action => action.kind === 'click' ? { ...action, target: '#pagar' } : action);
  const { row, service } = fixture(
    async (request) => { prompt = request.prompt; return { model: 'model-test', text: JSON.stringify({ actions: invented }) }; },
  );
  const prepared = await service.preparePlaywright('project', 'scenario', workspace);
  assert.ok(!prompt.includes('Inventario real de elementos'));
  assert.ok(!prompt.includes('Con inventario disponible'));
  assert.equal(prepared.automationId, row.automation.id);
  assert.deepEqual(row.automation.steps[2].action, 'click: #pagar');
});

test('el inventario del generador no filtra datos del escenario y acota lo que crece el prompt', async () => {
  // Inventario del tamaño máximo que condensa buildElementInventoryContext
  // (150 líneas) para medir el coste real en el prompt de Opus.
  const elements = Array.from({ length: 200 }, (_, index) => ({ tag: 'input', name: 'campo-' + index }));
  const pages = [{ url: 'https://app.test/formulario', elements }];
  const row = {
    ...sample,
    steps: [
      { ordinal: 1, action: 'Abre /acceso' },
      { ordinal: 2, action: 'Escribe el correo del usuario', data: 'persona@cliente.test' },
      { ordinal: 3, action: 'Envía y comprueba que el aviso llega a soporte@cliente.test' },
    ],
  };
  const prompts = [];
  const run = async (explorationPages) => {
    const { service } = fixture(
      async (request) => { prompts.push(request.prompt); return { model: 'model-test', text: '{}' }; },
      { ...row }, undefined, explorationPages,
    );
    await service.preparePlaywright('project', 'scenario', workspace);
  };
  await run(null);
  await run(pages);
  const [bare, withInventory] = prompts;
  // Ningún dato del escenario viaja en claro, con inventario o sin él: el
  // dato del paso no se envía (solo hasInput) y el correo de la prosa sale
  // redactado.
  for (const text of prompts) {
    assert.ok(!text.includes('persona@cliente.test'));
    assert.ok(!text.includes('soporte@cliente.test'));
    assert.ok(text.includes('[correo]'));
  }
  assert.equal(withInventory.split('\n').filter(line => line.startsWith('fill: ')).length, 150);
  // Medido sobre este escenario de 3 pasos: el prompt base son 1823
  // caracteres y con el inventario lleno (150 líneas) pasa a 6381, +4558
  // caracteres (~1,3k tokens de Opus). De esos, ~1125 son el bloque de
  // instrucciones, fijo aunque el inventario tenga 10 líneas, y el resto
  // escala con el inventario (aquí ~23 caracteres por línea; con selectores
  // reales, más). Es el techo: buildElementInventoryContext corta en 150.
  // Si el formato cambia y esto se dispara, lo cuenta este límite antes de
  // que lo cuente la factura.
  const growth = withInventory.length - bare.length;
  assert.ok(growth > 2500 && growth < 5200, 'el bloque de inventario crece ' + growth + ' caracteres');
});
