// Parse/serialize de la DSL de acción ejecutable. Puro.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { parseDslAction, buildDslAction, isDslVerb, DSL_VERBS } = require('../dist/scenarios/step-dsl');

test('parsea verbo y objetivo sin datos', () => {
  assert.deepEqual(parseDslAction('navigate: /login'), { verb: 'navigate', target: '/login', data: '' });
});

test('parsea verbo, objetivo y datos separados por " | "', () => {
  assert.deepEqual(parseDslAction('fill: #email | user@test.com'), { verb: 'fill', target: '#email', data: 'user@test.com' });
});

test('devuelve null para texto Gherkin natural (verbo desconocido)', () => {
  assert.equal(parseDslAction('Cuando el usuario inicia sesión'), null);
  assert.equal(parseDslAction('sin dos puntos'), null);
});

test('buildDslAction produce el formato esperado', () => {
  assert.equal(buildDslAction({ verb: 'click-text', target: 'Guardar' }), 'click-text: Guardar');
  assert.equal(buildDslAction({ verb: 'fill', target: '#pwd', data: 'secreto' }), 'fill: #pwd | secreto');
});

test('round-trip parse -> build conserva la acción', () => {
  const actions = ['navigate: /x', 'fill: #email | a@b.com', 'expect-visible: .ok', 'select: #s | opcion-2'];
  for (const a of actions) {
    const parsed = parseDslAction(a);
    assert.ok(parsed, 'debería parsear ' + a);
    assert.equal(buildDslAction(parsed), a);
  }
});

test('isDslVerb reconoce verbos de la DSL', () => {
  assert.equal(isDslVerb('fill'), true);
  assert.equal(isDslVerb('EXPECT-URL'), true);
  assert.equal(isDslVerb('teleport'), false);
});

test('todos los DSL_VERBS son verbos válidos de la DSL', () => {
  for (const v of DSL_VERBS) assert.equal(isDslVerb(v.verb), true, v.verb + ' debería ser válido');
});

test('DSL_VERBS coincide exactamente con PLAYWRIGHT_OPERATIONS del generador', () => {
  const { PLAYWRIGHT_OPERATIONS } = require('../dist/scenarios/playwright-generator');
  const fromDsl = new Set(DSL_VERBS.map(v => v.verb));
  const fromGen = new Set(PLAYWRIGHT_OPERATIONS);
  // Sin verbos de la DSL que el generador no soporte, ni al revés.
  for (const v of fromDsl) assert.ok(fromGen.has(v), `el generador no soporta ${v}`);
  for (const v of fromGen) assert.ok(fromDsl.has(v), `falta ${v} en DSL_VERBS`);
});
