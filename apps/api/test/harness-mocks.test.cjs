// Mocks de red en el harness Playwright. Sin BD: string-check del spec y
// saneamiento de la entrada.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { generateHarnessedSpec, readRunMocks } = require('../dist/scenarios/playwright-generator');

const baseEnv = { baseUrl: 'https://qa.example.com', allowedHosts: ['qa.example.com'], allowedPaths: ['/'], excludedPaths: [] };

test('readRunMocks sanea y descarta inválidos', () => {
  const mocks = readRunMocks([
    { urlPattern: '**/pagos/**', status: 200, method: 'post', contentType: 'application/json', body: '{"ok":true}' },
    { urlPattern: '', status: 200 },             // sin patrón
    { urlPattern: '**/x', status: 999 },          // status fuera de rango
    { urlPattern: '**/y', status: 204, method: 'RARO' }, // método no válido -> se ignora method
  ]);
  assert.equal(mocks.length, 2);
  assert.equal(mocks[0].method, 'POST');
  assert.equal(mocks[1].method, undefined);
});

test('el spec incluye el bloque de mocks cuando hay mocks', () => {
  const spec = generateHarnessedSpec(
    { id: 'm', title: 'Con mock', steps: [{ ordinal: 1, action: 'navigate: /x' }] },
    { ...baseEnv, mocks: [{ urlPattern: '**/api.pagos.com/**', status: 200, body: '{"status":"approved"}' }] },
  );
  assert.ok(spec.includes('const MOCKS = '));
  assert.ok(spec.includes('context.route(mock.urlPattern'));
  assert.ok(spec.includes('route.fulfill({ status: mock.status'));
  assert.ok(spec.includes('await route.fallback()'));
  // El patrón completo tal y como se serializa, no un fragmento del host: la
  // aserción es más estricta y no aparenta ser una comprobación de host.
  assert.ok(spec.includes(JSON.stringify('**/api.pagos.com/**')));
});

test('sin mocks no se emite el bloque', () => {
  const spec = generateHarnessedSpec(
    { id: 'n', title: 'Sin mock', steps: [{ ordinal: 1, action: 'navigate: /x' }] },
    baseEnv,
  );
  assert.ok(!spec.includes('const MOCKS = '));
});

test('el bloque de mocks va después del route del guard', () => {
  const spec = generateHarnessedSpec(
    { id: 'o', title: 'Orden', steps: [{ ordinal: 1, action: 'navigate: /x' }] },
    { ...baseEnv, mocks: [{ urlPattern: '**/z', status: 200 }] },
  );
  // El guard registra context.route('**/*', ...); los mocks deben registrarse
  // después para que Playwright los evalúe primero.
  assert.ok(spec.indexOf("context.route('**/*'") < spec.indexOf('context.route(mock.urlPattern'));
});
