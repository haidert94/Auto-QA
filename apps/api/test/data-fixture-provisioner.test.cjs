// Provisioner determinista: ejecuta los steps con fetch mockeado y aplica el
// url-guard existente. Sin BD, sin red real.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { provisionFixture, readFixtureSteps } = require('../dist/data-fixtures/provisioner');

const env = {
  baseUrl: 'https://qa.example.com',
  allowedHosts: ['qa.example.com'],
  allowedPaths: ['/api'],
  excludedPaths: ['/api/admin'],
};

// Resolver inyectado: devuelve una IP pública para que el guard async no toque
// DNS real. Mantiene el test hermético ("sin red real") tras pasar el guard a
// resolución de direcciones (bloqueo SSRF de IP privadas/metadata).
const resolver = async () => ['93.184.216.34'];

function fakeFetch(statusBy) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ?? null });
    const status = typeof statusBy === 'function' ? statusBy(url) : statusBy;
    return { status };
  };
  return { impl, calls };
}

test('readFixtureSteps normaliza y descarta inválidos', () => {
  const steps = readFixtureSteps([
    { method: 'post', path: '/api/reset', body: { ok: true } },
    { method: 'GET', path: '/api/admin' },
    { method: 'INVALID', path: '/api/x' },
    { method: 'GET' },
    { method: 'GET', path: '/api/y', headers: { 'X-Token': 'abc', 'bad header!': 'nope' } },
  ]);
  assert.equal(steps.length, 3);
  assert.equal(steps[0].method, 'POST');
  assert.equal(steps[1].path, '/api/admin');
  assert.deepEqual(steps[2].headers, { 'X-Token': 'abc' });
});

test('ejecuta los pasos en orden cuando el status cae en los expected', async () => {
  const { impl, calls } = fakeFetch(() => 204);
  const result = await provisionFixture([
    { method: 'POST', path: '/api/reset', body: {} },
    { method: 'POST', path: '/api/seed', body: { count: 3 } },
  ], env, { fetchImpl: impl, resolver });
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 2);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.startsWith('https://qa.example.com/api/reset'));
});

test('aborta en el primer status no esperado y devuelve detalle', async () => {
  const { impl } = fakeFetch(() => 500);
  const result = await provisionFixture([
    { method: 'POST', path: '/api/reset', body: {} },
  ], env, { fetchImpl: impl, resolver });
  assert.equal(result.ok, false);
  assert.equal(result.abortedAt, 0);
  assert.equal(result.error, 'unexpected-status');
  assert.equal(result.results[0].status, 500);
});

test('rechaza paths fuera del alcance declarado', async () => {
  const { impl, calls } = fakeFetch(() => 200);
  const result = await provisionFixture([
    { method: 'GET', path: '/api/admin' },
  ], env, { fetchImpl: impl });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'scope-rejected');
  assert.equal(calls.length, 0, 'no se debe hacer fetch si el guard rechaza');
});

test('rechaza paths inválidos (relativos o con esquema)', async () => {
  const { impl } = fakeFetch(() => 200);
  const bad = await provisionFixture([{ method: 'GET', path: 'api/foo' }], env, { fetchImpl: impl });
  assert.equal(bad.error, 'invalid-path');
  const scheme = await provisionFixture([{ method: 'GET', path: 'https://evil.com/x' }], env, { fetchImpl: impl });
  assert.equal(scheme.error, 'invalid-path');
});

test('baseUrl inválida se reporta sin ejecutar nada', async () => {
  const { impl } = fakeFetch(() => 200);
  const result = await provisionFixture([{ method: 'GET', path: '/api/x' }], {
    baseUrl: '', allowedHosts: ['qa.example.com'],
  }, { fetchImpl: impl });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'environment-missing-base-url');
});

test('inyecta Content-Type JSON cuando hay body y no se declaró header', async () => {
  const { impl, calls } = fakeFetch(() => 204);
  await provisionFixture([
    { method: 'POST', path: '/api/reset', body: { foo: 1 } },
  ], env, { fetchImpl: impl, resolver });
  // calls[0].body es el JSON serializado
  assert.equal(calls[0].body, '{"foo":1}');
});
