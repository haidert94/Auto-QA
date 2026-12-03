// Clasificador determinista de fallos. Sin BD, sin red: solo reglas sobre
// payloads sintéticos. Compara categoría ganadora y verifica que los signals
// citen la evidencia textual que los activó.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  diagnoseFailure, serializeDiagnosis, readDiagnosis,
  FAILURE_DIAGNOSIS_ENGINE,
} = require('../dist/runs/failure-diagnosis');

function make(overrides) {
  return {
    status: 'FAILED',
    errorMessage: null,
    errorCode: null,
    durationMs: 1234,
    hasTrace: true,
    hasScreenshots: true,
    ...overrides,
  };
}

test('diagnoseFailure devuelve unknown vacío para PASSED', () => {
  const diagnosis = diagnoseFailure(make({ status: 'PASSED' }));
  assert.equal(diagnosis.category, 'unknown');
  assert.equal(diagnosis.confidence, 0);
  assert.equal(diagnosis.signals.length, 0);
  assert.equal(diagnosis.engine, FAILURE_DIAGNOSIS_ENGINE);
});

test('clasifica DNS caído como environment con alta confianza', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://qa.example.com',
    errorCode: 'failed',
  }));
  assert.equal(diagnosis.category, 'environment');
  assert.ok(diagnosis.confidence >= 0.6, 'confianza alta: ' + diagnosis.confidence);
  assert.ok(diagnosis.signals.some(s => s.code === 'dns-unresolved'));
});

test('clasifica 500 Internal Server Error como environment', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'Response status 500 Internal Server Error on GET /checkout',
  }));
  assert.equal(diagnosis.category, 'environment');
  assert.ok(diagnosis.signals.some(s => s.code === 'http-5xx'));
});

test('clasifica certificado TLS inválido como environment', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'net::ERR_CERT_AUTHORITY_INVALID',
  }));
  assert.equal(diagnosis.category, 'environment');
});

test('clasifica strict mode violation como test', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'Error: strict mode violation: locator resolved to 3 elements',
  }));
  assert.equal(diagnosis.category, 'test');
  assert.ok(diagnosis.signals.some(s => s.code === 'strict-mode'));
});

test('clasifica selector no encontrado como test', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'locator.click: Timeout 30000ms exceeded. waiting for selector "#btn" not found',
    errorCode: 'timeout',
  }));
  assert.equal(diagnosis.category, 'test');
  assert.ok(diagnosis.signals.some(s => s.code === 'selector-not-found'));
});

test('clasifica aserción toHaveText como product', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'Error: expect(received).toHaveText(expected)\nExpected string: "Total: $1200"\nReceived string: "Total: $900"',
  }));
  assert.equal(diagnosis.category, 'product');
  assert.ok(diagnosis.signals.some(s => s.code === 'assertion-text'));
});

test('clasifica duplicate key como data', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'ERROR: duplicate key value violates unique constraint "users_email_key"',
  }));
  assert.equal(diagnosis.category, 'data');
});

test('clasifica "no se encontraron resultados" como data', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'La página muestra: No se encontraron resultados para la búsqueda',
  }));
  assert.equal(diagnosis.category, 'data');
});

test('clasifica worker-crashed como infra por errorCode', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'child process died',
    errorCode: 'worker-crashed',
  }));
  assert.equal(diagnosis.category, 'infra');
  assert.ok(diagnosis.signals.some(s => s.code === 'errorcode-worker-crashed'));
});

test('BLOCKED sin evidencia se diagnostica como infra', () => {
  const diagnosis = diagnoseFailure(make({
    status: 'BLOCKED',
    errorMessage: null,
    errorCode: 'interrupted',
    hasTrace: false,
    hasScreenshots: false,
  }));
  assert.equal(diagnosis.category, 'infra');
});

test('timeout aislado sin otras señales queda como unknown', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'TimeoutError: Timeout of 30000ms exceeded',
    errorCode: 'timeout',
  }));
  assert.equal(diagnosis.category, 'unknown');
  assert.ok(diagnosis.signals.some(s => s.code === 'timeout-only'));
});

test('empate entre categorías baja confianza por marginFactor', () => {
  // Una regla de product (weight 4) vs una de test (weight 4) sin desempate.
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'strict mode violation and expect(received).toHaveText(expected): Received string: foo',
  }));
  // Ambas categorías suman 4+2=6 vs 4; la marca de confianza queda media.
  assert.ok(diagnosis.confidence > 0 && diagnosis.confidence < 0.9);
  assert.ok(diagnosis.signals.length >= 2);
});

test('mensaje muy largo se trunca antes de evaluar', () => {
  const long = 'xx'.repeat(5000) + ' net::ERR_NAME_NOT_RESOLVED';
  const diagnosis = diagnoseFailure(make({ errorMessage: long }));
  // El patrón DNS queda fuera de los primeros 4000 chars, así que no debe
  // detectarse: el diagnóstico debe acabar en unknown.
  assert.equal(diagnosis.category, 'unknown');
});

test('serializeDiagnosis + readDiagnosis preservan los campos', () => {
  const diagnosis = diagnoseFailure(make({
    errorMessage: 'net::ERR_CONNECTION_REFUSED',
  }));
  const serialized = serializeDiagnosis(diagnosis);
  const parsed = readDiagnosis(JSON.parse(JSON.stringify(serialized)));
  assert.ok(parsed, 'readDiagnosis debería devolver un diagnóstico');
  assert.equal(parsed.category, diagnosis.category);
  assert.equal(parsed.confidence, diagnosis.confidence);
  assert.equal(parsed.signals.length, diagnosis.signals.length);
  assert.equal(parsed.suggestedAction, diagnosis.suggestedAction);
});

test('readDiagnosis rechaza payloads con engine distinto', () => {
  const parsed = readDiagnosis({ engine: 'otro@1', category: 'product', confidence: 0.9, signals: [] });
  assert.equal(parsed, null);
});

test('readDiagnosis rechaza categorías desconocidas', () => {
  const parsed = readDiagnosis({ engine: FAILURE_DIAGNOSIS_ENGINE, category: 'alien', confidence: 0.5, signals: [] });
  assert.equal(parsed, null);
});

test('readDiagnosis sanea confianza fuera de rango', () => {
  const parsed = readDiagnosis({ engine: FAILURE_DIAGNOSIS_ENGINE, category: 'infra', confidence: 2.5, suggestedAction: '', signals: [] });
  assert.equal(parsed.confidence, 1);
});
