'use strict';
// Smoke test del harness de medición. Verifica la librería de métricas con
// números conocidos y que los tres runners deterministas corren sobre el seed
// sin BD ni red. No mide capacidad del producto: mide que el harness funciona.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');

const {
  confusionMatrix, classMetrics, macroAverage, accuracy, binaryMetrics, calibration, round,
} = require('../lib/metrics.cjs');

test('confusionMatrix + classMetrics con un caso conocido', () => {
  const labels = ['a', 'b'];
  // 2 a→a (tp), 1 a→b (fn), 1 b→b (tp)
  const pairs = [
    { expected: 'a', predicted: 'a' },
    { expected: 'a', predicted: 'a' },
    { expected: 'a', predicted: 'b' },
    { expected: 'b', predicted: 'b' },
  ];
  const cm = confusionMatrix(pairs, labels);
  const a = classMetrics(cm).find(c => c.label === 'a');
  assert.equal(a.tp, 2);
  assert.equal(a.fn, 1);
  assert.equal(a.support, 3);
  assert.equal(a.recall, round(2 / 3));
  assert.equal(a.precision, 1); // ninguna otra clase predijo 'a'
});

test('binaryMetrics calcula FPR', () => {
  const m = binaryMetrics([
    { expected: true, predicted: true },   // tp
    { expected: true, predicted: false },  // fn
    { expected: false, predicted: true },  // fp
    { expected: false, predicted: false }, // tn
  ]);
  assert.equal(m.tp, 1); assert.equal(m.fp, 1); assert.equal(m.fn, 1); assert.equal(m.tn, 1);
  assert.equal(m.precision, 0.5);
  assert.equal(m.recall, 0.5);
  assert.equal(m.falsePositiveRate, 0.5);
});

test('calibration agrupa por bucket de confianza', () => {
  const buckets = calibration([
    { confidence: 0.9, correct: true },
    { confidence: 0.95, correct: false },
  ]);
  const top = buckets.find(b => b.range === '0.8-1');
  assert.equal(top.n, 2);
  assert.equal(top.accuracy, 0.5);
});

test('macroAverage ignora clases sin soporte', () => {
  const cm = confusionMatrix([{ expected: 'a', predicted: 'a' }], ['a', 'b']);
  const macro = macroAverage(classMetrics(cm));
  assert.equal(macro.classes, 1);
  assert.equal(macro.precision, 1);
});

test('exp2-diagnostico corre sobre el seed sin lanzar', () => {
  const { run } = require('../exp2-diagnostico.cjs');
  const out = run(path.join(__dirname, '..', 'fixtures', 'diagnostico.seed.json'));
  assert.ok(out.accuracy.total === 8, 'procesa los 8 casos del seed');
});

test('exp2-flakiness corre sobre el seed sin lanzar', () => {
  const { run } = require('../exp2-flakiness.cjs');
  const out = run(path.join(__dirname, '..', 'fixtures', 'flakiness.seed.json'));
  assert.ok(out.total === 6, 'procesa los 6 casos del seed');
});

test('exp3-reparacion corre sobre el seed sin lanzar', () => {
  const { run } = require('../exp3-reparacion.cjs');
  const out = run(path.join(__dirname, '..', 'fixtures', 'reparacion.seed.json'));
  assert.ok(out.realBugs === 3, 'cuenta los 3 bugs reales del seed');
});
