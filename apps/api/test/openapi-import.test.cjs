// Import de OpenAPI -> pasos de fixture. Puro, sin red.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { importOpenApi } = require('../dist/data-fixtures/openapi-import');

test('documento inválido devuelve warning', () => {
  assert.deepEqual(importOpenApi(null).steps, []);
  assert.ok(importOpenApi({}).warnings.length > 0);
});

test('genera un paso por operación con método y ruta parametrizada', () => {
  const doc = {
    paths: {
      '/users/{id}': {
        get: { responses: { '200': {} } },
        delete: { responses: { '204': {} } },
      },
    },
  };
  const { steps } = importOpenApi(doc);
  assert.equal(steps.length, 2);
  const get = steps.find(s => s.method === 'GET');
  assert.equal(get.path, '/users/{{id}}');
  assert.deepEqual(get.expectStatus, [200]);
  assert.deepEqual(steps.find(s => s.method === 'DELETE').expectStatus, [204]);
});

test('deriva expectSchema del response 2xx application/json', () => {
  const doc = {
    paths: {
      '/users': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, name: { type: 'string' } } },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  const { steps } = importOpenApi(doc);
  assert.equal(steps[0].expectSchema.type, 'array');
  assert.equal(steps[0].expectSchema.items.required[0], 'id');
});

test('resuelve $ref de components/schemas', () => {
  const doc = {
    components: { schemas: { User: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } } },
    paths: {
      '/users/{id}': {
        get: { responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } } } },
      },
    },
  };
  const { steps } = importOpenApi(doc);
  assert.equal(steps[0].expectSchema.type, 'object');
  assert.deepEqual(steps[0].expectSchema.required, ['id']);
});

test('nullable 3.0 y type-array 3.1 se traducen', () => {
  const doc = {
    paths: {
      '/a': { get: { responses: { '200': { content: { 'application/json': { schema: {
        type: 'object',
        properties: { n30: { type: 'string', nullable: true }, n31: { type: ['string', 'null'] } },
      } } } } } } },
    },
  };
  const { steps } = importOpenApi(doc);
  const props = steps[0].expectSchema.properties;
  assert.equal(props.n30.nullable, true);
  assert.deepEqual(props.n31.type, ['string', 'null']);
});

test('refs circulares no cuelgan', () => {
  const doc = {
    components: { schemas: { Node: { type: 'object', properties: { child: { $ref: '#/components/schemas/Node' } } } } },
    paths: { '/n': { get: { responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } } } } } },
  };
  const { steps } = importOpenApi(doc);
  assert.equal(steps[0].expectSchema.type, 'object');
  // terminó sin bucle infinito
  assert.ok(steps[0].expectSchema.properties.child !== undefined);
});

test('ignora métodos no soportados y paths vacíos', () => {
  const doc = { paths: { '/x': { trace: {}, options: {} }, '/y': 'no-objeto' } };
  const { steps, warnings } = importOpenApi(doc);
  assert.equal(steps.length, 0);
  assert.ok(warnings.some(w => w.includes('No se encontraron')));
});

test('ref no resoluble produce warning y sin schema', () => {
  const doc = { paths: { '/a': { get: { responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Falta' } } } } } } } } };
  const { steps, warnings } = importOpenApi(doc);
  assert.equal(steps[0].expectSchema, undefined);
  assert.ok(warnings.some(w => w.includes('$ref')));
});

test('una propiedad llamada __proto__ se conserva y no toca el prototipo', () => {
  // El documento llega por HTTP, así que se construye con JSON.parse: eso crea
  // "__proto__" como propiedad propia, cosa que un literal de objeto no hace.
  const schema = JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"},"ok":{"type":"boolean"}}}');
  const doc = { paths: { '/x': { get: { responses: { '200': { content: { 'application/json': { schema } } } } } } } };
  const { properties } = importOpenApi(doc).steps[0].expectSchema;
  assert.deepEqual(Object.keys(properties).sort(), ['__proto__', 'ok']);
  assert.ok(Object.prototype.hasOwnProperty.call(properties, '__proto__'));
  assert.equal(Object.getPrototypeOf(properties), Object.prototype);
  assert.equal({}.type, undefined);
});
