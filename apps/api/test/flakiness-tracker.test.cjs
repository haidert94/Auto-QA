// Tracker determinista de flakiness. Función pura; sin BD ni red.
// Cubre: ventana, flips, racha final, exclusión de environment/infra, y las
// cuatro transiciones ACTIVE <-> QUARANTINED <-> RECOVERING <-> ACTIVE.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  applyFlakiness, computeFlakinessSnapshot, decideNextState,
  isScenarioFailure, isBlockingState, DEFAULT_FLAKINESS_CONFIG, FLAKINESS_ENGINE,
} = require('../dist/runs/flakiness-tracker');

function pass() { return { status: 'PASSED', diagnosisCategory: null }; }
function fail(category = 'test') { return { status: 'FAILED', diagnosisCategory: category }; }
function env() { return { status: 'FAILED', diagnosisCategory: 'environment' }; }
function infra() { return { status: 'BLOCKED', diagnosisCategory: 'infra' }; }

test('isScenarioFailure excluye environment e infra', () => {
  assert.equal(isScenarioFailure(pass()), false);
  assert.equal(isScenarioFailure(fail('test')), true);
  assert.equal(isScenarioFailure(fail('product')), true);
  assert.equal(isScenarioFailure(env()), false);
  assert.equal(isScenarioFailure(infra()), false);
});

test('computeFlakinessSnapshot sin datos devuelve ceros', () => {
  const snap = computeFlakinessSnapshot([]);
  assert.deepEqual(snap, { score: 0, flips: 0, consecutivePasses: 0, windowSize: 0 });
});

test('computeFlakinessSnapshot cuenta flips entre pass y fail', () => {
  const snap = computeFlakinessSnapshot([pass(), fail(), pass(), fail(), pass()]);
  assert.equal(snap.flips, 4);
  assert.equal(snap.windowSize, 5);
  assert.equal(snap.consecutivePasses, 1);
  assert.ok(snap.score >= 0.9);
});

test('ignora environment e infra al calcular flips y racha', () => {
  // Secuencia real: pass, env-fail, pass, infra-fail, pass, pass.
  // Ventana efectiva: pass, pass, pass, pass. Cero flips, racha 4.
  const snap = computeFlakinessSnapshot([pass(), env(), pass(), infra(), pass(), pass()]);
  assert.equal(snap.flips, 0);
  assert.equal(snap.consecutivePasses, 4);
  assert.equal(snap.windowSize, 4);
  assert.equal(snap.score, 0);
});

test('cuenta BLOCKED sin diagnosis como fallo propio del escenario', () => {
  const blockedSinDiag = { status: 'BLOCKED', diagnosisCategory: null };
  const snap = computeFlakinessSnapshot([pass(), blockedSinDiag, pass()]);
  assert.equal(snap.flips, 2);
  assert.equal(snap.consecutivePasses, 1);
});

test('recorta la ventana al tamaño configurado', () => {
  const samples = Array.from({ length: 50 }, (_, i) => (i % 2 ? pass() : fail()));
  const snap = computeFlakinessSnapshot(samples, { ...DEFAULT_FLAKINESS_CONFIG, windowSize: 10 });
  assert.equal(snap.windowSize, 10);
});

test('ACTIVE pasa a QUARANTINED al superar el umbral', () => {
  // 5 flips en 6 muestras -> score 1.0 >= 0.3.
  const next = decideNextState('ACTIVE', { score: 1, consecutivePasses: 0, windowSize: 6 });
  assert.equal(next, 'QUARANTINED');
});

test('ACTIVE con score bajo se queda en ACTIVE', () => {
  const next = decideNextState('ACTIVE', { score: 0.1, consecutivePasses: 2, windowSize: 10 });
  assert.equal(next, 'ACTIVE');
});

test('QUARANTINED pasa a RECOVERING tras 3 pases consecutivos y score bajo', () => {
  const next = decideNextState('QUARANTINED', { score: 0.1, consecutivePasses: 3, windowSize: 10 });
  assert.equal(next, 'RECOVERING');
});

test('QUARANTINED se queda si la racha no alcanza', () => {
  const next = decideNextState('QUARANTINED', { score: 0.1, consecutivePasses: 2, windowSize: 10 });
  assert.equal(next, 'QUARANTINED');
});

test('QUARANTINED se queda si el score sigue alto aunque haya pases', () => {
  const next = decideNextState('QUARANTINED', { score: 0.4, consecutivePasses: 5, windowSize: 10 });
  assert.equal(next, 'QUARANTINED');
});

test('RECOVERING vuelve a QUARANTINED al primer fallo propio', () => {
  const next = decideNextState('RECOVERING', { score: 0.2, consecutivePasses: 0, windowSize: 10 });
  assert.equal(next, 'QUARANTINED');
});

test('RECOVERING se queda si no alcanza la racha de promoción', () => {
  // Necesita recoverPasses + promotePasses = 8 pases y score < 0.15.
  const next = decideNextState('RECOVERING', { score: 0.1, consecutivePasses: 5, windowSize: 10 });
  assert.equal(next, 'RECOVERING');
});

test('RECOVERING asciende a ACTIVE tras 8 pases y score bajo', () => {
  const next = decideNextState('RECOVERING', { score: 0.05, consecutivePasses: 8, windowSize: 10 });
  assert.equal(next, 'ACTIVE');
});

test('applyFlakiness combina snapshot y transición', () => {
  // 20 runs: alternados pass/fail -> score alto, estado QUARANTINED.
  const samples = Array.from({ length: 20 }, (_, i) => (i % 2 ? pass() : fail()));
  const snap = applyFlakiness('ACTIVE', samples);
  assert.equal(snap.engine, FLAKINESS_ENGINE);
  assert.equal(snap.state, 'QUARANTINED');
  assert.ok(snap.score >= 0.9);
  assert.equal(snap.windowSize, 20);
});

test('applyFlakiness mantiene estado si no hay muestras efectivas', () => {
  const snap = applyFlakiness('QUARANTINED', [env(), infra(), env()]);
  assert.equal(snap.state, 'QUARANTINED');
  assert.equal(snap.windowSize, 0);
});

test('isBlockingState solo señala QUARANTINED', () => {
  assert.equal(isBlockingState('ACTIVE'), false);
  assert.equal(isBlockingState('RECOVERING'), false);
  assert.equal(isBlockingState('QUARANTINED'), true);
});

test('flujo completo: estable -> flaky -> recuperación -> estable', () => {
  const history = [];
  // 10 pases, estable.
  for (let i = 0; i < 10; i++) history.push(pass());
  let snap = applyFlakiness('ACTIVE', history);
  assert.equal(snap.state, 'ACTIVE');

  // 10 flips -> cuarentena.
  for (let i = 0; i < 10; i++) history.push(i % 2 ? pass() : fail());
  snap = applyFlakiness(snap.state, history);
  assert.equal(snap.state, 'QUARANTINED');

  // La ventana aún trae flips viejos; hacen falta pases hasta que el score
  // baje por debajo del umbral y la racha alcance recoverPasses (3).
  // Con windowSize=20, 18 pases consecutivos dejan solo un par de flips.
  for (let i = 0; i < 18; i++) history.push(pass());
  snap = applyFlakiness(snap.state, history);
  assert.equal(snap.state, 'RECOVERING');

  // En RECOVERING: 5 pases adicionales más el score bajo -> active.
  for (let i = 0; i < 20; i++) history.push(pass());
  snap = applyFlakiness(snap.state, history);
  assert.equal(snap.state, 'ACTIVE');
  assert.equal(snap.score, 0);
});
