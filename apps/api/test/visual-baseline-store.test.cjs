// Tests del helper de baseline visual. Sin BD: Prisma mock que simula el
// findFirst/create por scenarioId+environmentId.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { recordVisualBaseline, approveVisualBaseline, sha256 } = require('../dist/runs/visual-baseline-store');

function fakePrisma(initial = null) {
  let row = initial;
  return {
    scenarioVisualBaseline: {
      async findFirst() { return row; },
      async create({ data, select }) {
        row = { id: 'b1', hash: data.hash, capturedAt: new Date('2026-12-01T00:00:00Z') };
        return select ? { capturedAt: row.capturedAt } : row;
      },
      async update({ data, select }) {
        row = { ...row, hash: data.hash, capturedAt: data.capturedAt ?? new Date() };
        return select ? { capturedAt: row.capturedAt } : row;
      },
    },
    __get() { return row; },
  };
}

test('sha256 produce 64 chars hex', () => {
  const hash = sha256(Buffer.from('hola'));
  assert.equal(hash.length, 64);
  assert.match(hash, /^[0-9a-f]{64}$/);
});

test('sin baseline previo crea uno y devuelve first-baseline', async () => {
  const tx = fakePrisma();
  const out = await recordVisualBaseline(tx, {
    scenarioId: 's1', environmentId: 'e1', imageBytes: Buffer.from('a'),
  });
  assert.equal(out.status, 'first-baseline');
  assert.equal(out.hash.length, 64);
  assert.ok(tx.__get(), 'el baseline debe quedar creado');
});

test('con baseline del mismo hash devuelve unchanged', async () => {
  const bytes = Buffer.from('b');
  const hash = sha256(bytes);
  const tx = fakePrisma({ id: 'b1', hash });
  const out = await recordVisualBaseline(tx, { scenarioId: 's1', environmentId: null, imageBytes: bytes });
  assert.equal(out.status, 'unchanged');
  assert.equal(out.hash, hash);
  assert.equal(out.previousHash, undefined);
});

test('approveVisualBaseline reemplaza el hash cuando coincide el esperado', async () => {
  const tx = fakePrisma({ id: 'b1', hash: 'a'.repeat(64) });
  const out = await approveVisualBaseline(tx, {
    scenarioId: 's1', environmentId: 'e1',
    expectedHash: 'a'.repeat(64), newHash: 'b'.repeat(64),
  });
  assert.equal(out.previousHash, 'a'.repeat(64));
  assert.equal(out.hash, 'b'.repeat(64));
  assert.equal(tx.__get().hash, 'b'.repeat(64));
});

test('approveVisualBaseline falla si el baseline cambió entre lectura y aprobación', async () => {
  const tx = fakePrisma({ id: 'b1', hash: 'c'.repeat(64) });
  try {
    await approveVisualBaseline(tx, {
      scenarioId: 's1', environmentId: null,
      expectedHash: 'a'.repeat(64), newHash: 'b'.repeat(64),
    });
    assert.fail('debería lanzar');
  } catch (err) {
    assert.equal(err.code, 'VISUAL_BASELINE_STALE');
  }
});

test('approveVisualBaseline crea la fila cuando no hay baseline previo', async () => {
  const tx = fakePrisma(null);
  const out = await approveVisualBaseline(tx, {
    scenarioId: 's1', environmentId: null,
    expectedHash: '', newHash: 'd'.repeat(64),
  });
  assert.equal(out.previousHash, null);
  assert.equal(out.hash, 'd'.repeat(64));
  assert.equal(tx.__get().hash, 'd'.repeat(64));
});

test('con baseline distinto devuelve changed sin actualizar la fila', async () => {
  const tx = fakePrisma({ id: 'b1', hash: 'f'.repeat(64) });
  const previous = tx.__get();
  const out = await recordVisualBaseline(tx, { scenarioId: 's1', environmentId: null, imageBytes: Buffer.from('c') });
  assert.equal(out.status, 'changed');
  assert.equal(out.previousHash, 'f'.repeat(64));
  assert.notEqual(out.hash, 'f'.repeat(64));
  // Política conservadora: no se actualiza el baseline sin aprobación humana.
  assert.equal(tx.__get(), previous);
});
