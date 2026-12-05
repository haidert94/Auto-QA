// Proponedor de reparación de selector. Puro: escenario + automatización +
// inventario -> propuesta o null. Sin BD ni red, igual que el frame-repair.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { proposeSelectorRepair } = require('../dist/scenarios/selector-repair-agent');

const SCENARIO_ID = 'esc-1';
const EXPLORATION = { kind: 'exploration', id: 'exp-7', finishedAt: new Date('2026-11-30T10:00:00.000Z') };

function lines(...values) {
  return values.join('\n');
}

function automation(steps, title = 'Alta de contacto') {
  return { id: 'auto-1', signature: 'sig-1', title, steps };
}

// Automatización 1:1 con el escenario: tres acciones para tres pasos, así que
// el proponedor puede usar la prosa del paso concreto que falló.
function preparedSteps() {
  return [
    { ordinal: 1, action: 'navigate: /alta' },
    { ordinal: 2, action: 'fill: [data-testid="correo"]', data: 'ana@example.com', expected: 'El campo acepta el correo' },
    { ordinal: 3, action: 'expect-text: Contacto creado', data: 'Contacto creado' },
  ];
}

function sourceSteps() {
  return [
    { ordinal: 1, action: 'Abre el formulario de alta', expected: 'Se ve el formulario' },
    { ordinal: 2, action: 'Rellena el correo de contacto', expected: 'El campo acepta el correo' },
    { ordinal: 3, action: 'Confirma el alta', expected: 'Contacto creado' },
  ];
}

const INVENTORY = lines(
  '# /alta',
  'fill: [data-testid="correo-contacto"] (type=email)',
  'fill-label: Teléfono',
  'click-text: Confirmar',
);

function propose(overrides = {}) {
  return proposeSelectorRepair({
    scenarioId: SCENARIO_ID,
    automation: automation(preparedSteps()),
    source: sourceSteps(),
    failedOrdinal: 2,
    inventory: INVENTORY,
    inventorySource: EXPLORATION,
    ...overrides,
  });
}

// --- caso central ----------------------------------------------------------

test('con selector-not-found y el elemento en el inventario propone el locator alternativo', () => {
  const repair = propose();
  assert.ok(repair, 'debería haber propuesta');
  assert.equal(repair.ordinal, 2);
  assert.equal(repair.previousAction, 'fill: [data-testid="correo"]');
  assert.equal(repair.action, 'fill: [data-testid="correo-contacto"]');
  assert.equal(repair.evidence, 'selector-affinity');
  assert.equal(repair.steps.length, 3);
  assert.equal(repair.steps[1].action, 'fill: [data-testid="correo-contacto"]');
});

test('el sufijo informativo del inventario no entra en el locator propuesto', () => {
  // La línea del inventario era `... (type=email)`: la pista es para el
  // modelo, no parte del selector.
  assert.ok(!propose().action.includes('type=email'));
});

test('los datos y las aserciones se conservan byte a byte', () => {
  const original = preparedSteps();
  const repair = propose({ automation: automation(original) });
  assert.ok(repair);
  // Los pasos que no fallaron, idénticos.
  assert.deepEqual(repair.steps[0], original[0]);
  assert.deepEqual(repair.steps[2], original[2]);
  // El paso reparado difiere EXCLUSIVAMENTE en action.
  assert.deepEqual({ ...repair.steps[1], action: original[1].action }, original[1]);
  assert.equal(repair.steps[1].data, 'ana@example.com');
  assert.equal(repair.steps[1].expected, 'El campo acepta el correo');
  // Y la automatización de entrada no se mutó.
  assert.equal(original[1].action, 'fill: [data-testid="correo"]');
});

test('conserva la ruta del iframe y el ámbito de pestaña del paso reparado', () => {
  const steps = preparedSteps();
  steps[1] = { ...steps[1], frames: ['iframe[name="alta"]'], tabScope: 'pago' };
  const repair = propose({ automation: automation(steps) });
  assert.ok(repair);
  assert.deepEqual(repair.steps[1].frames, ['iframe[name="alta"]']);
  assert.equal(repair.steps[1].tabScope, 'pago');
});

// --- trazabilidad del inventario ------------------------------------------

test('la propuesta dice de qué exploración salió el locator', () => {
  const repair = propose();
  assert.ok(repair);
  assert.equal(repair.source.id, 'exp-7');
  assert.equal(repair.source.finishedAt, '2026-11-30T10:00:00.000Z');
  assert.match(repair.rationale, /exp-7/);
  assert.match(repair.rationale, /2026-11-30T10:00:00\.000Z/);
  // El motivo avisa de que la antigüedad no está acotada: una reparación
  // correcta y una basada en un mapa obsoleto se ven idénticas sin eso.
  assert.match(repair.rationale, /antigüedad/i);
  assert.match(repair.rationale, /afinidad/i);
});

test('el motivo distingue cuál de las dos fuentes resolvió el emparejamiento', () => {
  const repair = proposeSelectorRepair(clickFixture('Pulsa Confirmar pedido'));
  assert.ok(repair);
  assert.match(repair.rationale, /texto del paso/i);
});

test('una exploración sin fecha de fin lo dice en vez de callarlo', () => {
  const repair = propose({ inventorySource: { kind: 'exploration', id: 'exp-8', finishedAt: null } });
  assert.ok(repair);
  assert.equal(repair.source.finishedAt, null);
  assert.match(repair.rationale, /sin fecha de fin/i);
});

test('sin identificador de exploración no se propone nada', () => {
  // Una propuesta que no se puede auditar no se emite.
  assert.equal(propose({ inventorySource: { kind: 'exploration', id: '', finishedAt: null } }), null);
  assert.equal(propose({ inventorySource: { kind: 'exploration', id: '   ', finishedAt: null } }), null);
});

// --- sin inventario --------------------------------------------------------

test('sin inventario no propone nada', () => {
  assert.equal(propose({ inventory: undefined }), null);
  assert.equal(propose({ inventory: '' }), null);
  assert.equal(propose({ inventory: '   ' }), null);
});

test('un inventario sin líneas citables tampoco propone nada', () => {
  assert.equal(propose({ inventory: lines('# /alta', '# /otra') }), null);
});

// --- afinidad de selector --------------------------------------------------

test('la afinidad no descarta tokens cortos: pay-now encaja con pay-now-button', () => {
  // Es el caso que motiva la regla de contención, y sus dos tokens tienen 3
  // caracteres: si el umbral de la prosa se aplicara aquí, el conjunto
  // quedaría vacío y no encajaría con nada. La prosa está en castellano a
  // propósito, para que sea la afinidad y no el texto quien resuelva.
  const steps = [
    { ordinal: 1, action: 'navigate: /pago' },
    { ordinal: 2, action: 'click: [data-testid="pay-now"]' },
    { ordinal: 3, action: 'expect-text: Pago realizado', data: 'Pago realizado' },
  ];
  const repair = proposeSelectorRepair({
    scenarioId: SCENARIO_ID,
    automation: automation(steps, 'Pagar el pedido'),
    source: [
      { ordinal: 1, action: 'Abre la pasarela' },
      { ordinal: 2, action: 'Confirma el cargo' },
      { ordinal: 3, action: 'Comprueba el recibo', expected: 'Pago realizado' },
    ],
    failedOrdinal: 2,
    inventory: lines('# /pago', 'click: [data-testid="pay-now-button"]', 'click-text: Cancelar'),
    inventorySource: EXPLORATION,
  });
  assert.ok(repair, 'pay-now debería encajar con pay-now-button');
  assert.equal(repair.action, 'click: [data-testid="pay-now-button"]');
  assert.equal(repair.evidence, 'selector-affinity');
});

test('compartir un token sin contención no basta para emparejar', () => {
  // {user, menu} frente a {user, settings}: comparten "user", pero ninguno
  // contiene al otro. Son dos elementos distintos.
  const steps = [
    { ordinal: 1, action: 'navigate: /panel' },
    { ordinal: 2, action: 'click: [data-testid="user-menu"]' },
    { ordinal: 3, action: 'expect-text: Perfil', data: 'Perfil' },
  ];
  const repair = proposeSelectorRepair({
    scenarioId: SCENARIO_ID,
    automation: automation(steps, 'Abrir el perfil'),
    source: [
      { ordinal: 1, action: 'Abre el panel' },
      { ordinal: 2, action: 'Despliega las opciones' },
      { ordinal: 3, action: 'Comprueba', expected: 'Perfil' },
    ],
    failedOrdinal: 2,
    inventory: lines('# /panel', 'click: [data-testid="user-settings"]'),
    inventorySource: EXPLORATION,
  });
  assert.equal(repair, null);
});

// --- sin correspondencia clara --------------------------------------------

test('dos candidatos que encajan descartan la propuesta', () => {
  // Dos testids distintos contienen los tokens del fallido: no hay forma de
  // saber cuál de los dos elementos quería el caso, así que no se propone.
  const inventory = lines(
    '# /alta',
    'fill: [data-testid="correo-contacto"]',
    'fill: [data-testid="correo-facturacion"]',
  );
  assert.equal(propose({ inventory }), null);
});

test('ningún candidato que encaje descarta la propuesta', () => {
  const inventory = lines('# /alta', 'fill: [data-testid="nif"]', 'fill-label: Teléfono');
  assert.equal(propose({ inventory }), null);
});

test('el inventario que todavía lista el selector que falló no propone nada', () => {
  // No prueba que el elemento siga en la página —el inventario puede ser
  // viejo—, sino que este mapa no tiene nada mejor que ofrecer para el paso.
  const inventory = lines(
    '# /alta',
    'fill: [data-testid="correo"]',
    'fill: [data-testid="correo-contacto"]',
  );
  assert.equal(propose({ inventory }), null);
});

test('un candidato de otra operación no repara el paso', () => {
  // El paso que falló es un fill; un click del inventario no es candidato.
  assert.equal(propose({ inventory: lines('# /alta', 'click: [data-testid="correo-contacto"]') }), null);
});

test('en la prosa, los tokens cortos y el mobiliario de UI no son evidencia', () => {
  const steps = preparedSteps();
  steps[1] = { ...steps[1], action: 'fill: [data-testid="dato-usuario"]' };
  const source = sourceSteps();
  source[1] = { ordinal: 2, action: 'Rellena el campo con el nif', expected: '' };
  // Ninguno de los dos candidatos tiene afinidad con {dato, usuario}. Por
  // prosa, "campo" es mobiliario de UI y "nif" tiene 3 caracteres, así que
  // ninguno de los dos aporta un token con el que emparejar.
  const inventory = lines('# /alta', 'fill: [data-testid="campo"]', 'fill: [data-testid="nif"]');
  assert.equal(propose({ automation: automation(steps), source, inventory }), null);
});

// --- verbos fuera del alcance ---------------------------------------------

test('no toca los pasos cuyo verbo no localiza un elemento del inventario', () => {
  assert.equal(propose({ failedOrdinal: 1 }), null); // navigate
  assert.equal(propose({ failedOrdinal: 3 }), null); // expect-text
});

test('un ordinal que no existe en la automatización no propone nada', () => {
  assert.equal(propose({ failedOrdinal: 9 }), null);
});

test('no cambia de verbo si el paso llevaba fallbacks', () => {
  // Cambiar fill por fill-label dejaría los fallbacks con un verbo distinto
  // al de la acción principal, y eso es cambiar más que el locator.
  const steps = preparedSteps();
  steps[1] = { ...steps[1], fallbacks: ['fill: [name="email"]'] };
  const inventory = lines('# /alta', 'fill-label: Correo de contacto');
  assert.equal(propose({ automation: automation(steps), inventory }), null);
});

// --- la prosa como segunda fuente -----------------------------------------

function clickFixture(stepTwoProse) {
  return {
    scenarioId: SCENARIO_ID,
    automation: automation([
      { ordinal: 1, action: 'navigate: /carrito' },
      { ordinal: 2, action: 'click: [data-testid="cta-principal"]' },
      { ordinal: 3, action: 'expect-text: Pedido confirmado', data: 'Pedido confirmado' },
    ], 'Confirmar el carrito'),
    source: [
      { ordinal: 1, action: 'Abre el carrito' },
      { ordinal: 2, action: stepTwoProse },
      { ordinal: 3, action: 'Comprueba el mensaje', expected: 'Pedido confirmado' },
    ],
    failedOrdinal: 2,
    inventory: lines(
      '# /carrito',
      'click-text: Confirmar pedido',
      'click-text: Seguir comprando',
      'click: [data-testid="cupon"]',
    ),
    inventorySource: EXPLORATION,
  };
}

test('la prosa del paso resuelve cuando la afinidad de selector no llega', () => {
  const repair = proposeSelectorRepair(clickFixture('Pulsa Confirmar pedido'));
  assert.ok(repair);
  assert.equal(repair.action, 'click-text: Confirmar pedido');
  assert.equal(repair.evidence, 'scenario-prose');
});

test('una prosa que nombra dos candidatos descarta la propuesta', () => {
  assert.equal(proposeSelectorRepair(clickFixture('Pulsa Confirmar pedido o Seguir comprando')), null);
});

test('una prosa que no nombra ningún candidato descarta la propuesta', () => {
  assert.equal(proposeSelectorRepair(clickFixture('Avanza en el proceso')), null);
});

// --- mapeo perdido: la automatización expandió un paso ---------------------

function expandedFixture(stepTwoProse) {
  const base = clickFixture(stepTwoProse);
  return {
    ...base,
    // Cuatro acciones para tres pasos: translateAgentActions renumera por
    // posición, así que ya no se sabe qué paso del caso describe cada acción.
    automation: automation([
      { ordinal: 1, action: 'navigate: /carrito' },
      { ordinal: 2, action: 'click: [data-testid="cta-principal"]' },
      { ordinal: 3, action: 'expect-text: Pedido confirmado', data: 'Pedido confirmado' },
      { ordinal: 4, action: 'expect-url: /carrito/ok' },
    ], 'Confirmar el carrito'),
  };
}

test('con el mapeo perdido cae al texto completo del caso', () => {
  const repair = proposeSelectorRepair(expandedFixture('Pulsa Confirmar pedido'));
  assert.ok(repair, 'el texto completo sigue nombrando un solo candidato');
  assert.equal(repair.action, 'click-text: Confirmar pedido');
  assert.equal(repair.evidence, 'scenario-prose');
});

test('con el mapeo perdido, más texto significa más ambigüedad y ninguna propuesta', () => {
  const input = expandedFixture('Pulsa Confirmar pedido');
  input.source[0] = { ordinal: 1, action: 'Abre el carrito y revisa Seguir comprando' };
  assert.equal(proposeSelectorRepair(input), null);
});

// --- el linter es la última puerta ----------------------------------------

test('una propuesta que deja el separador de datos en el objetivo se descarta', () => {
  const repair = proposeSelectorRepair({
    scenarioId: SCENARIO_ID,
    automation: automation([
      { ordinal: 1, action: 'navigate: /envio' },
      { ordinal: 2, action: 'fill: [name="pais"]', data: 'ES' },
      { ordinal: 3, action: 'expect-text: Envío guardado', data: 'Envío guardado' },
    ], 'Guardar envío'),
    source: [
      { ordinal: 1, action: 'Abre el envío' },
      { ordinal: 2, action: 'Rellena el pais' },
      { ordinal: 3, action: 'Guarda', expected: 'Envío guardado' },
    ],
    failedOrdinal: 2,
    // El emparejamiento encaja por afinidad ("pais"), pero el objetivo trae el
    // separador " | " de la DSL: lintPreparedSteps lo marca como error.
    inventory: lines('# /envio', 'fill: [name="pais | ES"]'),
    inventorySource: EXPLORATION,
  });
  assert.equal(repair, null);
});

test('una propuesta que mete un literal con pinta de credencial se descarta', () => {
  const repair = proposeSelectorRepair({
    scenarioId: SCENARIO_ID,
    automation: automation([
      { ordinal: 1, action: 'navigate: /acceso' },
      { ordinal: 2, action: 'fill: [name="token"]', data: 'abc' },
      { ordinal: 3, action: 'expect-text: Acceso concedido', data: 'Acceso concedido' },
    ], 'Acceso con token'),
    source: [
      { ordinal: 1, action: 'Abre el acceso' },
      { ordinal: 2, action: 'Rellena el token de servicio' },
      { ordinal: 3, action: 'Comprueba', expected: 'Acceso concedido' },
    ],
    failedOrdinal: 2,
    // Aquí la puerta es la otra: lintGeneratedCode marca hardcoded-secret
    // sobre el spec regenerado.
    inventory: lines('# /acceso', 'fill: [name="token=abc123"]'),
    inventorySource: EXPLORATION,
  });
  assert.equal(repair, null);
});
