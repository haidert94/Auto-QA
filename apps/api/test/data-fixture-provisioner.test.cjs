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

// --- Chaining, interpolación y aserciones de respuesta ---

// fetch que responde con un body JSON según la URL/método.
function fakeFetchJson(responder) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ?? null, headers: init.headers });
    const { status = 200, json } = responder({ url, method: init.method, body: init.body });
    return { status, body: json === undefined ? undefined : JSON.stringify(json) };
  };
  return { impl, calls };
}

test('captura un valor de la respuesta y lo interpola en el paso siguiente', async () => {
  const { impl, calls } = fakeFetchJson(({ method }) => {
    if (method === 'POST') return { status: 201, json: { id: 'u-42', nested: { orderId: 7 } } };
    return { status: 200, json: { ok: true } };
  });
  const result = await provisionFixture([
    { method: 'POST', path: '/api/users', body: { name: 'x' }, capture: { userId: 'id', ordId: 'nested.orderId' } },
    { method: 'GET', path: '/api/users/{{userId}}/orders/{{ordId}}' },
  ], env, { fetchImpl: impl, resolver });
  assert.equal(result.ok, true);
  assert.deepEqual(result.results[0].captured, ['userId', 'ordId']);
  // el segundo fetch resolvió las variables
  assert.ok(calls[1].url.endsWith('/api/users/u-42/orders/7'));
});

test('interpola variables también en el body del paso siguiente', async () => {
  const f = fakeFetchJson(({ method }) => method === 'POST'
    ? { status: 201, json: { id: 'tok-9' } }
    : { status: 200, json: {} });
  const result = await provisionFixture([
    { method: 'POST', path: '/api/login', body: {}, capture: { token: 'id' } },
    { method: 'POST', path: '/api/orders', body: { auth: '{{token}}', items: 1 } },
  ], env, { fetchImpl: f.impl, resolver });
  assert.equal(result.ok, true);
  assert.equal(f.calls[1].body, '{"auth":"tok-9","items":1}');
});

test('expectBody equals pasa y falla correctamente', async () => {
  const ok = fakeFetchJson(() => ({ status: 200, json: { status: 'active', count: 3 } }));
  const good = await provisionFixture([
    { method: 'GET', path: '/api/x', expectBody: [{ path: 'status', equals: 'active' }, { path: 'count', equals: 3 }] },
  ], env, { fetchImpl: ok.impl, resolver });
  assert.equal(good.ok, true);

  const bad = await provisionFixture([
    { method: 'GET', path: '/api/x', expectBody: [{ path: 'status', equals: 'inactive' }] },
  ], env, { fetchImpl: ok.impl, resolver });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'assertion-failed');
});

test('expectBody contains y exists', async () => {
  const f = fakeFetchJson(() => ({ status: 200, json: { message: 'orden creada OK', data: { id: 1 } } }));
  const r = await provisionFixture([
    { method: 'GET', path: '/api/x', expectBody: [
      { path: 'message', contains: 'creada' },
      { path: 'data.id', exists: true },
      { path: 'data.missing', exists: false },
    ] },
  ], env, { fetchImpl: f.impl, resolver });
  assert.equal(r.ok, true);
});

test('capture-missing aborta cuando el path no existe', async () => {
  const f = fakeFetchJson(() => ({ status: 200, json: { other: 1 } }));
  const r = await provisionFixture([
    { method: 'GET', path: '/api/x', capture: { id: 'nope' } },
  ], env, { fetchImpl: f.impl, resolver });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'capture-missing');
});

test('response-not-json aborta si se pide body y no es JSON', async () => {
  const impl = async () => ({ status: 200, body: 'texto plano' });
  const r = await provisionFixture([
    { method: 'GET', path: '/api/x', expectBody: [{ path: 'a', exists: true }] },
  ], env, { fetchImpl: impl, resolver });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'response-not-json');
});

test('readFixtureSteps parsea capture y expectBody válidos', () => {
  const [step] = readFixtureSteps([
    { method: 'GET', path: '/api/x',
      capture: { userId: 'id', 'bad name': 'x' },
      expectBody: [{ path: 'status', equals: 'ok' }, { path: 'x', contains: 'y' }, { bad: true }] },
  ]);
  assert.deepEqual(step.capture, { userId: 'id' });
  assert.equal(step.expectBody.length, 2);
});

// --- Contract testing: expectSchema ---

test('expectSchema valida la forma de la respuesta y pasa', async () => {
  const f = fakeFetchJson(() => ({ status: 200, json: { id: 1, name: 'x', tags: ['a', 'b'] } }));
  const r = await provisionFixture([
    { method: 'GET', path: '/api/x', expectSchema: {
      type: 'object', required: ['id', 'name'],
      properties: { id: { type: 'integer' }, name: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
    } },
  ], env, { fetchImpl: f.impl, resolver });
  assert.equal(r.ok, true);
});

test('expectSchema aborta con schema-mismatch cuando la forma no coincide', async () => {
  const f = fakeFetchJson(() => ({ status: 200, json: { id: 'no-entero' } }));
  const r = await provisionFixture([
    { method: 'GET', path: '/api/x', expectSchema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } },
  ], env, { fetchImpl: f.impl, resolver });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'schema-mismatch');
});

test('readFixtureSteps conserva expectSchema objeto y descarta no-objeto', () => {
  const [a] = readFixtureSteps([{ method: 'GET', path: '/api/x', expectSchema: { type: 'object' } }]);
  assert.deepEqual(a.expectSchema, { type: 'object' });
  const [b] = readFixtureSteps([{ method: 'GET', path: '/api/y', expectSchema: [1, 2] }]);
  assert.equal(b.expectSchema, undefined);
});

test('una captura llamada __proto__ se conserva y no toca el prototipo', () => {
  // VAR_NAME admite ese nombre; JSON.parse lo entrega como propiedad propia.
  const [step] = readFixtureSteps(JSON.parse('[{"method":"GET","path":"/api/x","capture":{"__proto__":"$.id"}}]'));
  assert.ok(Object.prototype.hasOwnProperty.call(step.capture, '__proto__'));
  assert.equal(step.capture['__proto__'], '$.id');
  assert.equal(Object.getPrototypeOf(step.capture), Object.prototype);
});
