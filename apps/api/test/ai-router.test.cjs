// Pruebas puras del router IA y del cálculo de costos. No tocan BD ni
// las APIs reales de Anthropic/OpenAI.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { estimateCost, PRICING_COP_PER_MTOK } = require('../dist/ai/ai-provider');
const { RuleBasedProvider } = require('../dist/ai/rule-based-provider');
const { BudgetService } = require('../dist/ai/budget.service');
const { generationResponseErrors } = require('../dist/automation/agents/agent-types');
const { summarizeGeneration } = require('../dist/automation/generation-result');
const { AiRouter, ALTERNATIVE_MODEL, MODEL_BY_OPERATION, modelForOperation } = require('../dist/ai/ai-router');

function withEnv(env, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(env)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return fn(); }
  finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('estimateCost: Haiku 1k in / 500 out → 2 COP', () => {
  const cost = estimateCost('claude-haiku-5-5', 1000, 500);
  // (1000 * 410 + 500 * 2050) / 1_000_000 = 0.41 + 1.025 = 1.435 → ceil 2
  assert.equal(cost, 2);
});

test('estimateCost: Sonnet 5k in / 2k out → 123 COP', () => {
  const cost = estimateCost('claude-sonnet-5-5', 5000, 2000);
  // (5000 * 8200 + 2000 * 41000) / 1_000_000 = 41 + 82 = 123
  assert.equal(cost, 123);
});

test('estimateCost: Opus 1k in / 1k out → 99 COP', () => {
  const cost = estimateCost('claude-opus-5-5', 1000, 1000);
  // (1000 * 16400 + 1000 * 82000) / 1_000_000 = 16.4 + 82 = 98.4 → ceil 99
  assert.equal(cost, 99);
});

test('las tarifas corresponden al catálogo vigente, no a la generación anterior', () => {
  // Estuvieron con los precios de Haiku 4.5 (0.80/4.00) y Sonnet 4.5
  // (3.00/15.00), que cobraban al cliente hasta 8x el consumo real de su
  // cuota mensual. TRM 4100 COP/USD, la misma de todas las filas.
  const usd = (cop) => cop / 4100;
  assert.equal(usd(PRICING_COP_PER_MTOK['claude-haiku-5-5'].input), 0.1);
  assert.equal(usd(PRICING_COP_PER_MTOK['claude-haiku-5-5'].output), 0.5);
  assert.equal(usd(PRICING_COP_PER_MTOK['claude-sonnet-5-5'].input), 2);
  assert.equal(usd(PRICING_COP_PER_MTOK['claude-sonnet-5-5'].output), 10);
  assert.equal(usd(PRICING_COP_PER_MTOK['claude-opus-5-5'].input), 4);
  assert.equal(usd(PRICING_COP_PER_MTOK['claude-opus-5-5'].output), 20);
});

test('estimateCost: rule-based siempre 0', () => {
  assert.equal(estimateCost('rule-based', 10000, 10000), 0);
});

test('PRICING tiene entrada para todos los modelos soportados', () => {
  const required = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'gpt-4o', 'gpt-4o-mini', 'rule-based'];
  for (const m of required) {
    assert.ok(PRICING_COP_PER_MTOK[m], 'falta tarifa para ' + m);
    assert.ok('input' in PRICING_COP_PER_MTOK[m]);
    assert.ok('output' in PRICING_COP_PER_MTOK[m]);
  }
});

test('RuleBasedProvider devuelve fallback con usedFallback=true', async () => {
  const provider = new RuleBasedProvider();
  const response = await provider.complete({ operation: 'scenario-generation', prompt: 'x' });
  assert.equal(response.model, 'rule-based');
  assert.equal(response.usedFallback, true);
  assert.equal(response.inputTokens, 0);
  assert.equal(response.outputTokens, 0);
  assert.equal(response.estimatedCostCop, 0);
  assert.ok(response.text.length > 0);
});

test('RuleBasedProvider cubre todas las operaciones', async () => {
  // Recorre las operaciones declaradas en el router, no una lista a mano:
  // RESPONSES es Record<string, string>, así que tsc no avisa si se añade
  // una operación y nadie le escribe el mensaje de fallback. El genérico
  // ("Operación no cubierta") es el que delata el olvido.
  const provider = new RuleBasedProvider();
  const operaciones = Object.keys(MODEL_BY_OPERATION);
  assert.ok(operaciones.length >= 6, 'se esperaban al menos 6 operaciones');
  for (const op of operaciones) {
    const response = await provider.complete({ operation: op, prompt: '' });
    assert.ok(response.text.length > 0, 'sin texto para ' + op);
    assert.doesNotMatch(response.text, /no cubierta por el fallback/,
      op + ' no tiene mensaje propio en RuleBasedProvider');
  }
});

test('MODEL_BY_OPERATION: Haiku solo clasifica, Sonnet lo que lee el cliente, Opus el código', () => {
  assert.equal(MODEL_BY_OPERATION['document-classification'], 'claude-haiku-5-5');
  // Estas dos estaban en Haiku: son texto que el cliente lee y cita.
  assert.equal(MODEL_BY_OPERATION['failure-explanation'], 'claude-sonnet-5-5');
  assert.equal(MODEL_BY_OPERATION['document-analysis'], 'claude-sonnet-5-5');
  assert.equal(MODEL_BY_OPERATION['scenario-generation'], 'claude-sonnet-5-5');
  assert.equal(MODEL_BY_OPERATION['ux-analysis'], 'claude-sonnet-5-5');
  // La generación de código Playwright va en Opus y en una operación
  // propia: si volviera a scenario-generation, los cuatro agentes de
  // escenarios se irían a Opus con ella.
  assert.equal(MODEL_BY_OPERATION['automation-codegen'], 'claude-opus-5-5');
  assert.notEqual(MODEL_BY_OPERATION['scenario-generation'], 'claude-opus-5-5');
});

test('automation-codegen tiene override por env propio y respeta la cascada', () => {
  withEnv({ AUTOQA_AI_MODEL_CODEGEN: 'gpt-4o' }, () => {
    assert.equal(modelForOperation('automation-codegen'), 'gpt-4o');
    // El override de codegen no toca a los agentes de escenarios.
    assert.equal(modelForOperation('scenario-generation'), 'claude-sonnet-5-5');
  });
  withEnv({ AUTOQA_AI_MODEL_CODEGEN: 'claude-opus-5-5-inventado' }, () => {
    assert.equal(modelForOperation('automation-codegen'), 'claude-opus-5-5');
  });
});

test('modelForOperation respeta el override por env var', () => {
  withEnv({ AUTOQA_AI_MODEL_SUGGEST: 'gpt-4o' }, () => {
    assert.equal(modelForOperation('scenario-generation'), 'gpt-4o');
  });
  withEnv({ AUTOQA_AI_MODEL_EXPLAIN: 'gpt-4o-mini' }, () => {
    assert.equal(modelForOperation('failure-explanation'), 'gpt-4o-mini');
  });
});

test('modelForOperation ignora valores inválidos en env', () => {
  withEnv({ AUTOQA_AI_MODEL_SUGGEST: 'modelo-inventado' }, () => {
    assert.equal(modelForOperation('scenario-generation'), 'claude-sonnet-5-5');
  });
});

test('ALTERNATIVE_MODEL mapea Claude ↔ OpenAI con calidad equivalente', () => {
  assert.equal(ALTERNATIVE_MODEL['claude-haiku-5-5'], 'gpt-4o-mini');
  assert.equal(ALTERNATIVE_MODEL['claude-sonnet-5-5'], 'gpt-4o');
  assert.equal(ALTERNATIVE_MODEL['claude-opus-5-5'], 'gpt-4o');
  assert.equal(ALTERNATIVE_MODEL['gpt-4o-mini'], 'claude-haiku-5-5');
  assert.equal(ALTERNATIVE_MODEL['gpt-4o'], 'claude-sonnet-5-5');
  assert.equal(ALTERNATIVE_MODEL['rule-based'], null);
});

function organizationBudget({ code, monthlyLimit, aiTokensUsed, withCapability = true }) {
  const prisma = {
    orgBudget: { async findUnique() { return { aiTokensUsed, aiCostCop: 3000 }; } },
    subscription: { async findUnique() {
      return { plan: { code, capabilities: withCapability ? [
        { code: 'AI_DOCUMENT_ANALYSIS', availability: 'OPERATIONAL', monthlyLimit },
        { code: 'AI_SCENARIO_GENERATION', availability: 'OPERATIONAL', monthlyLimit: null },
      ] : [] } };
    } },
  };
  return { prisma, budget: new BudgetService(prisma) };
}

test('Enterprise con límite nulo permite generar sobre el valor supletorio y conserva su consumo', async () => {
  const { budget } = organizationBudget({ code: 'enterprise', monthlyLimit: null, aiTokensUsed: 498_508 });
  const reading = await budget.getBudget('org');
  assert.equal(reading.aiTokensUsed, 498_508);
  assert.equal(reading.aiTokensLimit, null);
  assert.equal(reading.remainingTokens, null);
  await budget.ensureBudget('org', 3_000);
});

test('se respetan los límites explícitos y se conserva el valor supletorio si falta la capacidad', async () => {
  for (const [code, monthlyLimit, withCapability, expected] of [
    ['enterprise', 15_000_000, true, 15_000_000],
    ['enterprise', null, false, 500_000],
    ['business', null, true, 500_000],
    ['professional', 3_000_000, true, 3_000_000],
    ['essentials', 0, true, 0],
  ]) {
    const { budget } = organizationBudget({ code, monthlyLimit, withCapability, aiTokensUsed: expected });
    const reading = await budget.getBudget('org');
    assert.equal(reading.aiTokensLimit, expected);
    assert.equal(reading.remainingTokens, 0);
    await assert.rejects(budget.ensureBudget('org', 1), /Presupuesto IA/);
  }
});

test('el motivo de cuota llega al resultado de generación antes de llamar al proveedor', async () => {
  const { prisma, budget } = organizationBudget({ code: 'essentials', monthlyLimit: 500_000, aiTokensUsed: 498_508 });
  const router = new AiRouter(prisma, budget);
  router.providerCascade = () => { assert.fail('La cuota se valida antes de consultar el proveedor'); };
  const response = await router.dispatch({ organizationId: 'org', projectId: 'project', runKey: null,
    operation: 'scenario-generation', prompt: 'Genera casos.', maxOutputTokens: 3_000 });
  assert.equal(response.usedFallback, true);
  const summary = summarizeGeneration([{ type: 'functional_web', created: 0, model: response.model, usedFallback: true,
    errors: generationResponseErrors(response, false) }]);
  assert.equal(summary.outcomes[0].issue, 'ai-budget-exhausted');
});
