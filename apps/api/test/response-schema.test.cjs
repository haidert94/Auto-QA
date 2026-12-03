// Validador de esquema de respuesta (subset de JSON Schema). Puro.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { validateSchema } = require('../dist/data-fixtures/response-schema');

test('objeto válido con propiedades y required pasa', () => {
  const schema = {
    type: 'object',
    required: ['id', 'name'],
    properties: { id: { type: 'integer' }, name: { type: 'string' } },
  };
  assert.deepEqual(validateSchema({ id: 1, name: 'x' }, schema), []);
});

test('falta una propiedad requerida', () => {
  const schema = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };
  const errs = validateSchema({ name: 'x' }, schema);
  assert.equal(errs.length, 1);
  assert.match(errs[0].path, /\.id$/);
});

test('tipo incorrecto se reporta', () => {
  const errs = validateSchema({ id: 'no-numero' }, { type: 'object', properties: { id: { type: 'integer' } } });
  assert.equal(errs.length, 1);
  assert.match(errs[0].message, /tipo string/);
});

test('integer vs number distingue decimales', () => {
  assert.equal(validateSchema(3, { type: 'integer' }).length, 0);
  assert.equal(validateSchema(3.5, { type: 'integer' }).length, 1);
  assert.equal(validateSchema(3.5, { type: 'number' }).length, 0);
});

test('nullable permite null; sin nullable lo rechaza', () => {
  assert.equal(validateSchema(null, { type: 'string', nullable: true }).length, 0);
  assert.equal(validateSchema(null, { type: 'string' }).length, 1);
});

test('array con items valida cada elemento', () => {
  const schema = { type: 'array', items: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } };
  assert.equal(validateSchema([{ id: 1 }, { id: 2 }], schema).length, 0);
  const errs = validateSchema([{ id: 1 }, { id: 'x' }], schema);
  assert.equal(errs.length, 1);
  assert.match(errs[0].path, /\[1\]\.id/);
});

test('minItems y maxItems', () => {
  assert.equal(validateSchema([1], { type: 'array', minItems: 2 }).length, 1);
  assert.equal(validateSchema([1, 2, 3], { type: 'array', maxItems: 2 }).length, 1);
});

test('enum restringe valores', () => {
  const schema = { type: 'string', enum: ['activo', 'inactivo'] };
  assert.equal(validateSchema('activo', schema).length, 0);
  assert.equal(validateSchema('otro', schema).length, 1);
});

test('additionalProperties false rechaza extras', () => {
  const schema = { type: 'object', additionalProperties: false, properties: { a: { type: 'integer' } } };
  assert.equal(validateSchema({ a: 1 }, schema).length, 0);
  const errs = validateSchema({ a: 1, b: 2 }, schema);
  assert.equal(errs.length, 1);
  assert.match(errs[0].path, /\.b$/);
});

test('additionalProperties como esquema valida los extras', () => {
  const schema = { type: 'object', properties: { a: { type: 'integer' } }, additionalProperties: { type: 'string' } };
  assert.equal(validateSchema({ a: 1, extra: 'ok' }, schema).length, 0);
  assert.equal(validateSchema({ a: 1, extra: 5 }, schema).length, 1);
});

test('type como unión acepta varias formas', () => {
  const schema = { type: ['string', 'null'] };
  assert.equal(validateSchema('x', schema).length, 0);
  assert.equal(validateSchema(null, schema).length, 0);
  assert.equal(validateSchema(5, schema).length, 1);
});

test('objeto anidado acumula rutas de error', () => {
  const schema = {
    type: 'object',
    properties: { data: { type: 'object', required: ['total'], properties: { total: { type: 'number' } } } },
  };
  const errs = validateSchema({ data: { total: 'x' } }, schema);
  assert.equal(errs.length, 1);
  assert.match(errs[0].path, /\$\.data\.total/);
});
