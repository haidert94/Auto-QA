// El camino completo de la propuesta de reparación de selector: desde que el
// spec anota qué paso estaba corriendo al fallar hasta que alguien pulsa
// "Aplicar" en la interfaz.
//
// El proponedor ya tenía pruebas (selector-repair.test.cjs), pero probaban la
// función aislada: con ellas verdes la propuesta podía no llegar a ninguna
// parte, y de hecho no llegaba. Esta cubre las cuatro uniones que la conectan,
// que son donde se pierde una propuesta sin que nada se ponga rojo:
//
//   1. El spec escribe el paso en curso cuando falla. Sin ese archivo el
//      runner no sabe qué paso reparar: el mensaje de Playwright trae el
//      locator, no el ordinal.
//   2. La propuesta se serializa y se vuelve a leer validada desde una
//      columna Json que escribe el worker.
//   3. Aplicarla reescribe SOLO el locator de ese paso, y se niega si el paso
//      cambió desde la ejecución.
//   4. El inventario sabe decir de qué exploración viene.

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const {
  applySelectorRepair, proposeSelectorRepair, readFailedStep,
  readSelectorRepair, serializeSelectorRepair,
} = require('../dist/scenarios/selector-repair-agent');
const { FAILED_STEP_FILENAME, FRAME_DIAGNOSTICS_SOURCE } = require('../dist/scenarios/frame-diagnostics-source');
const { generateHarnessedSpec } = require('../dist/scenarios/playwright-generator');
const { latestExploration, latestExplorationInventory } = require('../dist/automation/element-inventory');

const SCENARIO_ID = 'esc-1';
const EXPLORATION = { id: 'exp-7', finishedAt: new Date('2026-11-30T10:00:00.000Z') };

const INVENTORY = [
  '# /alta',
  'fill: [data-testid="correo-contacto"] (type=email)',
  'click-text: Confirmar',
].join('\n');

function preparedSteps() {
  return [
    { ordinal: 1, action: 'navigate: /alta' },
    { ordinal: 2, action: 'fill: [data-testid="correo"]', data: 'ana@example.com', expected: 'El campo acepta el correo' },
    { ordinal: 3, action: 'expect-text: Contacto creado', data: 'Contacto creado' },
  ];
}

// Los mismos pasos con un click antes de la comprobación. La aserción se
// queda: sin ningún `expect-` el linter bloquea el spec entero, y entonces la
// prueba mediría eso en vez de la reescritura del locator.
function conClick() {
  const steps = preparedSteps();
  return [
    steps[0], steps[1],
    { ordinal: 3, action: 'click: [data-testid="confirmar"]' },
    { ...steps[2], ordinal: 4 },
  ];
}

function automation(steps = preparedSteps()) {
  return { id: 'auto-1', signature: 'sig-1', title: 'Alta de contacto', steps };
}

function propuesta() {
  const repair = proposeSelectorRepair({
    scenarioId: SCENARIO_ID,
    automation: automation(),
    source: [
      { ordinal: 1, action: 'Abre el formulario de alta', expected: 'Se ve el formulario' },
      { ordinal: 2, action: 'Rellena el correo de contacto', expected: 'El campo acepta el correo' },
      { ordinal: 3, action: 'Confirma el alta', expected: 'Contacto creado' },
    ],
    failedOrdinal: 2,
    inventory: INVENTORY,
    exploration: EXPLORATION,
  });
  assert.ok(repair, 'el caso base del proponedor tiene que dar propuesta');
  return repair;
}

// --- 1. el spec anota el paso en curso -------------------------------------

test('el spec escribe el paso que estaba corriendo cuando el test falla', () => {
  const spec = generateHarnessedSpec({
    id: SCENARIO_ID, title: 'Alta de contacto', steps: preparedSteps(),
  }, {
    baseUrl: 'https://staging.example.com', allowedHosts: ['staging.example.com'],
    allowedPaths: ['/alta'], excludedPaths: [],
  }, { sharedSteps: true });

  assert.ok(spec.includes(FAILED_STEP_FILENAME), 'el spec no escribe ' + FAILED_STEP_FILENAME);
  // El ordinal sale de locatorStep, que el generador fija antes de cada paso
  // con verbo localizable. Sin esa asignación el archivo saldría vacío.
  assert.ok(spec.includes('locatorStep = {"step":2,"kind":"fill","target":"[data-testid=\\"correo\\"]"};'), spec);
});

test('el paso en curso se anota aunque la página esté cerrada', () => {
  // Es el caso del crash: la detección de marco necesita la página viva y se
  // rinde, pero el ordinal ya está en memoria y sí se puede guardar. Si el
  // orden se invirtiera, un fallo que cierra la página dejaría de proponer
  // reparación y nada lo cantaría.
  const escritura = FRAME_DIAGNOSTICS_SOURCE.indexOf(FAILED_STEP_FILENAME);
  const cierre = FRAME_DIAGNOSTICS_SOURCE.indexOf('page.isClosed()');
  assert.ok(escritura > 0 && cierre > 0, 'faltan las dos piezas en el código de observación');
  assert.ok(escritura < cierre, 'el paso en curso se escribe DESPUÉS de rendirse por página cerrada');
});

test('readFailedStep acepta el ordinal del spec y rechaza lo demás', () => {
  assert.equal(readFailedStep({ step: 2, kind: 'fill', target: '#a' }), 2);
  assert.equal(readFailedStep({ step: 0 }), null);
  assert.equal(readFailedStep({ step: 101 }), null);
  assert.equal(readFailedStep({ step: 1.5 }), null);
  assert.equal(readFailedStep({ step: '2' }), null);
  assert.equal(readFailedStep({}), null);
  assert.equal(readFailedStep(null), null);
});

// --- 2. la propuesta sobrevive al viaje por la columna Json -----------------

test('la propuesta serializada se relee igual, y sin los pasos', () => {
  const repair = propuesta();
  const guardado = JSON.parse(JSON.stringify(serializeSelectorRepair(repair)));
  assert.equal(guardado.steps, undefined, 'los pasos no se persisten: se recomputan al aplicar');

  const leido = readSelectorRepair(guardado);
  assert.ok(leido);
  assert.equal(leido.ordinal, 2);
  assert.equal(leido.previousAction, 'fill: [data-testid="correo"]');
  assert.equal(leido.action, 'fill: [data-testid="correo-contacto"]');
  assert.equal(leido.evidence, 'selector-affinity');
  assert.equal(leido.exploration.id, 'exp-7');
  assert.equal(leido.exploration.finishedAt, '2026-11-30T10:00:00.000Z');
  assert.match(leido.rationale, /exp-7/);
});

test('una propuesta que no valida no se lee: no hay reparación a medias', () => {
  const base = serializeSelectorRepair(propuesta());
  const casos = {
    'sin ordinal': { ...base, ordinal: undefined },
    'ordinal fuera de rango': { ...base, ordinal: 0 },
    'ordinal no entero': { ...base, ordinal: 2.5 },
    'verbo no reparable': { ...base, action: 'navigate: /otra' },
    'sin separador': { ...base, action: 'fill [data-testid="x"]' },
    'objetivo vacío': { ...base, action: 'fill: ' },
    'objetivo con control': { ...base, action: 'fill: #a\u0007b' },
    'misma acción': { ...base, action: base.previousAction },
    'evidencia inventada': { ...base, evidence: 'intuicion' },
    'sin exploración': { ...base, exploration: undefined },
    'exploración sin id': { ...base, exploration: { id: '  ', finishedAt: null } },
  };
  for (const [nombre, payload] of Object.entries(casos)) {
    assert.equal(readSelectorRepair(payload), null, 'debería rechazar: ' + nombre);
  }
  assert.equal(readSelectorRepair(undefined), null);
  assert.equal(readSelectorRepair('fill: #a'), null);
});

test('la fecha de la exploración puede faltar sin invalidar la propuesta', () => {
  const leido = readSelectorRepair({ ...serializeSelectorRepair(propuesta()), exploration: { id: 'exp-9', finishedAt: null } });
  assert.ok(leido);
  assert.equal(leido.exploration.finishedAt, null);
});

// --- 3. aplicar la propuesta ------------------------------------------------

test('aplicar cambia el locator de ese paso y conserva todo lo demás', () => {
  const hint = readSelectorRepair(serializeSelectorRepair(propuesta()));
  const steps = applySelectorRepair(SCENARIO_ID, automation(), hint);
  assert.ok(steps, 'la propuesta leída tiene que poder aplicarse');
  assert.equal(steps.length, 3);
  assert.equal(steps[1].action, 'fill: [data-testid="correo-contacto"]');
  // El dato y el texto esperado son del escenario, no del locator.
  assert.equal(steps[1].data, 'ana@example.com');
  assert.equal(steps[1].expected, 'El campo acepta el correo');
  assert.equal(steps[0].action, 'navigate: /alta');
  assert.equal(steps[2].action, 'expect-text: Contacto creado');
});

test('si el paso ya no tiene la acción que falló, aplicar se niega', () => {
  // Alguien editó el paso entre la ejecución y el clic. Aplicar pisaría ese
  // cambio, así que no se aplica. La igualdad de firma que comprueba el
  // servicio cubre el caso general; esto cubre el paso concreto.
  const hint = readSelectorRepair(serializeSelectorRepair(propuesta()));
  const editada = preparedSteps();
  editada[1] = { ...editada[1], action: 'fill: [data-testid="correo-de-contacto"]' };
  assert.equal(applySelectorRepair(SCENARIO_ID, automation(editada), hint), null);
});

test('si el paso ya no existe, aplicar se niega', () => {
  const hint = readSelectorRepair(serializeSelectorRepair(propuesta()));
  assert.equal(applySelectorRepair(SCENARIO_ID, automation([preparedSteps()[0]]), hint), null);
});

test('aplicar no cambia lo que hace el paso: ni de click a fill ni al revés', () => {
  // Un locator alternativo cambia dónde se busca el elemento. Cambiar el
  // verbo de grupo cambiaría la acción, y eso no lo decide una reparación.
  const hint = { ...readSelectorRepair(serializeSelectorRepair(propuesta())), action: 'click: [data-testid="correo-contacto"]' };
  assert.equal(applySelectorRepair(SCENARIO_ID, automation(), hint), null);
});

test('aplicar admite cambiar de selector CSS a texto accesible dentro del grupo', () => {
  // El inventario prioriza el texto visible sobre el CSS, así que un click
  // puede pasar de click: a click-text:. Sigue siendo un click.
  const aplicado = applySelectorRepair(SCENARIO_ID, automation(conClick()), {
    ordinal: 3, previousAction: 'click: [data-testid="confirmar"]', action: 'click-text: Confirmar',
    evidence: 'scenario-prose', exploration: { id: 'exp-7', finishedAt: null }, rationale: '',
  });
  assert.ok(aplicado, 'click -> click-text es el mismo grupo');
  assert.equal(aplicado[2].action, 'click-text: Confirmar');
  assert.equal(aplicado[3].action, 'expect-text: Contacto creado');
});

test('un paso con fallbacks no cambia de verbo al aplicar', () => {
  // readFallbacks exige que el fallback lleve el verbo de la acción
  // principal para emitir locator.or(). Cambiar el verbo dejaría los
  // fallbacks sin correspondencia, y tocarlos sería cambiar más que el
  // locator.
  const steps = conClick();
  steps[2] = { ...steps[2], fallbacks: ['[name="confirmar"]'] };
  const hint = {
    ordinal: 3, previousAction: 'click: [data-testid="confirmar"]', action: 'click-text: Confirmar',
    evidence: 'scenario-prose', exploration: { id: 'exp-7', finishedAt: null }, rationale: '',
  };
  assert.equal(applySelectorRepair(SCENARIO_ID, automation(steps), hint), null);
  // Control: sin fallbacks el mismo cambio sí se aplica, así que lo que
  // bloquea es el fallback y no otra guarda.
  assert.ok(applySelectorRepair(SCENARIO_ID, automation(conClick()), hint));
});

// --- 4. el inventario dice de qué exploración viene -------------------------

function prismaConExploracion(exploration) {
  const llamadas = [];
  return {
    llamadas,
    exploration: {
      findFirst: async args => { llamadas.push(args); return exploration; },
    },
  };
}

test('latestExploration devuelve id, fecha y páginas de la última exploración', async () => {
  const prisma = prismaConExploracion({
    id: 'exp-7',
    finishedAt: new Date('2026-11-30T10:00:00.000Z'),
    pages: [
      { url: 'https://staging.example.com/alta', elements: [{ tag: 'input', label: 'Correo' }] },
      // Exploración vieja sin inventario: se filtra, pero la exploración sigue
      // existiendo.
      { url: 'https://staging.example.com/otra', elements: [] },
    ],
  });
  const exploration = await latestExploration(prisma, 'proy-1', 'ent-1');
  assert.ok(exploration);
  assert.equal(exploration.id, 'exp-7');
  assert.equal(exploration.finishedAt.toISOString(), '2026-11-30T10:00:00.000Z');
  assert.equal(exploration.pages.length, 1);
  // Lo que se pide a la BD: solo COMPLETED, del proyecto y entorno, la más
  // reciente. Si esto se relaja, el inventario deja de ser el del entorno.
  const [args] = prisma.llamadas;
  assert.deepEqual(args.where, { projectId: 'proy-1', environmentId: 'ent-1', status: 'COMPLETED' });
  assert.deepEqual(args.orderBy, { finishedAt: 'desc' });
  assert.equal(args.select.id, true);
  assert.equal(args.select.finishedAt, true);
});

test('sin entorno o sin exploraciones no hay inventario ni exploración', async () => {
  const vacio = prismaConExploracion(null);
  assert.equal(await latestExploration(vacio, 'proy-1', 'ent-1'), null);
  assert.deepEqual(await latestExplorationInventory(vacio, 'proy-1', 'ent-1'), []);
  assert.equal(vacio.llamadas.length, 2, 'las dos lecturas anteriores sí consultan');
  assert.equal(await latestExploration(vacio, 'proy-1', null), null);
  assert.equal(vacio.llamadas.length, 2, 'sin entorno no se consulta la BD');
});

// --- 5. las tres puntas usan la misma clave --------------------------------

test('el runner escribe la propuesta donde el servicio y la interfaz la leen', () => {
  // Comprobación de código fuente, como la de comparacion-visual.test.cjs:
  // `diagnosis.repair.selector` es un acuerdo entre tres ficheros que nada
  // tipa en común —el runner escribe una columna Json y los otros dos la
  // leen—, así que un renombrado en uno solo no rompe ninguna compilación.
  // Lo que se afirma es que los tres nombran el mismo sitio, no que el camino
  // funcione: eso necesita una ejecución real con Playwright.
  const fuente = ruta => readFileSync(join(__dirname, '..', '..', '..', ruta), 'utf8');

  const runner = fuente(join('apps', 'explorer', 'src', 'execution-runner.ts'));
  assert.match(runner, /selector: serializeSelectorRepair\(selectorRepair\)/,
    'el runner ya no guarda la propuesta bajo repair.selector');
  assert.match(runner, /repair: \{/, 'la propuesta tiene que ir dentro del sub-objeto repair del diagnóstico');

  const servicio = fuente(join('apps', 'api', 'src', 'runs', 'runs.service.ts'));
  assert.match(servicio, /readSelectorRepair\(repairPayload\(result\.diagnosis\)\.selector\)/,
    'el servicio ya no lee la propuesta de diagnosis.repair.selector');

  const modal = fuente(join('apps', 'web', 'app', 'projects', '[id]', '_reporte', 'evidence-modal.tsx'));
  assert.match(modal, /diagnosis\?\.repair\?\.selector/, 'la interfaz ya no lee diagnosis.repair.selector');
  assert.match(modal, /apply-selector-repair/, 'la interfaz ya no llama al endpoint que aplica la propuesta');
});

test('latestExplorationInventory sigue devolviendo solo las páginas', async () => {
  // Los agentes de generación no quieren la identidad de la exploración, solo
  // el texto. Su firma no cambia aunque ahora haya una función que sí la da.
  const prisma = prismaConExploracion({
    id: 'exp-7', finishedAt: null,
    pages: [{ url: 'https://staging.example.com/alta', elements: [{ tag: 'button', text: 'Confirmar' }] }],
  });
  const pages = await latestExplorationInventory(prisma, 'proy-1', 'ent-1');
  assert.equal(pages.length, 1);
  assert.equal(pages[0].url, 'https://staging.example.com/alta');
  assert.equal(pages[0].id, undefined);
});
