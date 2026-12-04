// Tres correcciones del motor de generación, todas nacidas del lote d4ae2c0a
// (04/12/2026), donde 8 requisitos se quedaron sin prueba y el lote entero se
// descartó con ellos.
//
// El mensaje que se mostró fue "El agente no devolvió casos para estos
// requisitos". Era literalmente falso en una de las rutas posibles: el agente
// sí devolvía casos y se tiraban en un `continue` sin registrar error, así que
// salían como 'no-cases'. Ese mensaje mandó la investigación por el camino
// equivocado durante un buen rato.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { DSL_VERBS } = require('../dist/scenarios/step-dsl');
const { runFunctionalWebAgent } = require('../dist/automation/agents/functional-web-agent');
const { runMobileAgent } = require('../dist/automation/agents/mobile-agent');
const { runDocumentAgents } = require('../dist/automation/agents');
const { outcomeIssue } = require('../dist/automation/generation-result');

const ctxBase = {
  projectId: 'p1', organizationId: null, runKey: null,
  url: 'https://demo.test', description: 'Tienda demo',
  review: { stories: [] },
  requirements: [{ id: 'r1', externalKey: 'HU-1', title: 'Comprar', criteria: [{ text: 'Se muestra el total.' }] }],
};

async function promptDe(agente, onlyManual) {
  let visto = '';
  const router = { dispatch: async req => { visto = req.prompt; return { model: 't', text: '{"scenarios":[]}' }; } };
  await agente({ ...ctxBase }, { router, batch: [] }, onlyManual);
  return visto;
}

// --- El catálogo de verbos -------------------------------------------------

test('los prompts automatizables ofrecen TODOS los verbos del DSL', async () => {
  // Guarda contra la recurrencia. El catálogo del prompt se escribe a mano y
  // se había quedado atrás: check y uncheck no aparecían en ninguna parte, y
  // los cuatro expect- de estado solo se nombraban de pasada en la frase de
  // aserciones, sin su forma, mientras todos los demás verbos sí la tenían.
  // Un verbo que el modelo no sabe escribir es un verbo que no existe.
  const prompts = [
    ['funcional web', await promptDe(runFunctionalWebAgent, false)],
    ['mobile emulado', await promptDe(runMobileAgent, undefined)],
  ];
  for (const [nombre, prompt] of prompts) {
    for (const { verb } of DSL_VERBS) {
      assert.match(prompt, new RegExp('(^|[^a-z-])' + verb + ':'),
        nombre + ': el prompt no ofrece "' + verb + ':" con su forma, así que el modelo no lo usará');
    }
  }
});

test('el prompt de casos manuales no ofrece verbos, y es correcto', async () => {
  // Los pasos manuales se escriben en español natural: meterle el DSL sería
  // pedirle al modelo que automatice justo lo que no se puede automatizar.
  const prompt = await promptDe(runFunctionalWebAgent, true);
  assert.doesNotMatch(prompt, /navigate:/);
  assert.match(prompt, /español natural/);
});

// --- El descarte silencioso ------------------------------------------------

const PASOS = [{ action: 'navigate: /carrito' }, { action: 'expect-text: Total' }];

function routerQueDevuelve(scenarios) {
  return { dispatch: async () => ({ model: 't', text: JSON.stringify({ scenarios }) }) };
}

test('descartar un caso por ser manual deja constancia', async () => {
  const outcome = await runFunctionalWebAgent(
    { ...ctxBase, documentTestTypesConfirmed: true },
    { router: routerQueDevuelve([
      { title: 'Revisar el comprobante impreso', mode: 'manual', requirementId: 'r1',
        expectedResult: 'El comprobante es legible.',
        steps: [{ action: 'Abre el PDF descargado.', expected: 'Se lee el total.' }] },
    ]), batch: [] },
    false,
  );
  assert.equal(outcome.created, 0);
  assert.deepEqual(outcome.errors, ['scenario-0-solo-manual'],
    'antes esto salía con la lista de errores vacía, y el informe decía que el agente no había devuelto nada');
});

test('ese error se traduce a un motivo que dice qué hacer', () => {
  assert.equal(outcomeIssue(['scenario-0-solo-manual']), 'manual-only');
  assert.equal(outcomeIssue([]), 'no-cases', 'sin errores sigue siendo "no devolvió casos"');
  assert.equal(outcomeIssue(['scenario-0-sin-asercion', 'scenario-1-solo-manual']), 'missing-assertion',
    'un fallo de validación real es más accionable y gana');
});

// --- La escalada a manual --------------------------------------------------

const ESCENARIO_MANUAL = {
  title: 'Girar el teléfono y comprobar el carrito', mode: 'manual', requirementId: 'r1',
  expectedResult: 'El carrito conserva los artículos.',
  steps: [{ action: 'Gira el teléfono a horizontal.', expected: 'Siguen los 2 artículos.' }],
};

// Lo automatizable no sale; lo manual sí. Es el caso de HU-M03: no hay verbo
// para girar un aparato, pero una persona lo hace en diez segundos.
function routerSoloManual(vistos) {
  return { dispatch: async ({ prompt }) => {
    const esManual = /una persona pueda ejecutar paso a paso/.test(prompt);
    vistos.push(esManual ? 'manual' : 'automatizable');
    return { model: 't', text: JSON.stringify({ scenarios: esManual ? [ESCENARIO_MANUAL] : [] }) };
  } };
}

test('un requisito que nadie pudo automatizar se le ofrece al agente manual', async () => {
  const vistos = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web', 'manual'],
    { ...ctxBase }, { router: routerSoloManual(vistos), batch });

  assert.ok(vistos.includes('manual'), 'nunca se llamó al agente manual');
  assert.equal(batch.length, 1, 'el caso manual tenía que quedar en el lote');
  assert.deepEqual(resultado.coverage.missing, [],
    'el requisito quedó cubierto, así que ya no puede tumbar el lote');
});

test('no se escala si el proyecto no seleccionó casos manuales', async () => {
  // Generar un tipo de prueba que el usuario no pidió sería peor que no
  // generar nada: aparecen casos que nadie encargó y que su plan quizá no
  // cubre. Se prefiere informar del hueco.
  const vistos = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web'],
    { ...ctxBase }, { router: routerSoloManual(vistos), batch });

  assert.ok(!vistos.includes('manual'), 'no debía llamarse al agente manual');
  assert.equal(batch.length, 0);
  assert.equal(resultado.coverage.missing.length, 1);
  assert.equal(resultado.coverage.missing[0].id, 'r1');
});
