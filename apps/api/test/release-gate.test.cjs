// Evaluador determinista de release gates.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { evaluateReleaseGate } = require('../dist/reports/release-gate');

function thresholds(overrides = {}) {
  return {
    minIpa: null, minIcsp: null, maxQuarantinedScenarios: null,
    maxFailureRate: null, maxCriticalAxe: null, ...overrides,
  };
}
function signals(overrides = {}) {
  return {
    ipaScore: null, icspScore: null, quarantinedScenarios: 0,
    failureRate: null, criticalAxeFindings: 0, ...overrides,
  };
}

test('sin umbrales todo se skipea y el gate pasa', () => {
  const report = evaluateReleaseGate(thresholds(), signals());
  assert.equal(report.pass, true);
  assert.ok(report.checks.every(c => c.status === 'skipped'));
});

test('IPA por debajo del mínimo rompe el gate', () => {
  const report = evaluateReleaseGate(thresholds({ minIpa: 70 }), signals({ ipaScore: 60 }));
  assert.equal(report.pass, false);
  const ipa = report.checks.find(c => c.name === 'IPA');
  assert.equal(ipa.status, 'fail');
  assert.equal(ipa.actual, 60);
  assert.equal(ipa.threshold, 70);
});

test('IPA sin medición queda inconclusive y NO rompe el gate', () => {
  const report = evaluateReleaseGate(thresholds({ minIpa: 70 }), signals({ ipaScore: null }));
  assert.equal(report.pass, true);
  const ipa = report.checks.find(c => c.name === 'IPA');
  assert.equal(ipa.status, 'inconclusive');
});

test('máximo de cuarentena permite igualdad', () => {
  const report = evaluateReleaseGate(thresholds({ maxQuarantinedScenarios: 2 }), signals({ quarantinedScenarios: 2 }));
  assert.equal(report.pass, true);
  const check = report.checks.find(c => c.name === 'Cuarentena');
  assert.equal(check.status, 'ok');
});

test('tasa de fallo 0.5 contra máximo 0.3 rompe el gate', () => {
  const report = evaluateReleaseGate(thresholds({ maxFailureRate: 0.3 }), signals({ failureRate: 0.5 }));
  assert.equal(report.pass, false);
});

test('summary agrega failed e inconclusive por separado', () => {
  const report = evaluateReleaseGate(
    thresholds({ minIpa: 70, minIcsp: 80, maxCriticalAxe: 0 }),
    signals({ ipaScore: 60, icspScore: null, criticalAxeFindings: 2 }),
  );
  assert.equal(report.summary.failed, 2);   // IPA + axe
  assert.equal(report.summary.inconclusive, 1); // ICSP
  assert.equal(report.summary.evaluated, 2);
  assert.equal(report.pass, false);
});

test('todos los umbrales cumplen → pass', () => {
  const report = evaluateReleaseGate(
    thresholds({ minIpa: 70, minIcsp: 60, maxQuarantinedScenarios: 5, maxFailureRate: 0.3, maxCriticalAxe: 0 }),
    signals({ ipaScore: 85, icspScore: 75, quarantinedScenarios: 1, failureRate: 0.1, criticalAxeFindings: 0 }),
  );
  assert.equal(report.pass, true);
  assert.equal(report.summary.failed, 0);
});
