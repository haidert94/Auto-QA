// Motor puro de diff semántico de UI. Sin BD ni red: arma árboles sintéticos
// y verifica aplanamiento, diff, renamed heurístico y mapeo a pasos DSL.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  normalizeSnapshot, diffSnapshots, mapDiffToSteps, serializeDiff,
  SEMANTIC_ENGINE, MAX_SNAPSHOT_NODES,
} = require('../dist/runs/semantic-diff');

function snapshot(root, url = 'https://qa.example.com/x') {
  return { engine: SEMANTIC_ENGINE, capturedAt: '2026-12-01T00:00:00.000Z', url, root };
}

function node(role, name, children) {
  const n = { role };
  if (name !== undefined) n.name = name;
  if (children) n.children = children;
  return n;
}

test('normalizeSnapshot acepta un snapshot válido y recorta nombres largos', () => {
  const longName = 'x'.repeat(500);
  const snap = normalizeSnapshot(snapshot(node('main', longName, [node('button', 'Guardar')])));
  assert.ok(snap);
  assert.equal(snap.engine, SEMANTIC_ENGINE);
  assert.equal(snap.root.name.length, 200);
  assert.equal(snap.root.children[0].role, 'button');
});

test('normalizeSnapshot rechaza payloads con engine distinto', () => {
  assert.equal(normalizeSnapshot({ engine: 'otro@1', root: node('main') }), null);
});

test('normalizeSnapshot descarta nodos sin role', () => {
  const snap = normalizeSnapshot(snapshot(node('main', 'raíz', [{ name: 'huérfano' }, node('button', 'ok')])));
  assert.equal(snap.root.children.length, 1);
  assert.equal(snap.root.children[0].role, 'button');
});

test('normalizeSnapshot respeta el tope de nodos', () => {
  // 10 niveles con 10 hijos cada uno no podría caber; se trunca a MAX_SNAPSHOT_NODES.
  const buildWide = depth => {
    if (depth === 0) return node('leaf', 'x');
    return node('group', 'g' + depth, Array.from({ length: 10 }, () => buildWide(depth - 1)));
  };
  const snap = normalizeSnapshot(snapshot(buildWide(5)));
  assert.ok(snap);
  // Contamos nodos recorriendo el árbol normalizado.
  let count = 0;
  const stack = [snap.root];
  while (stack.length) {
    const n = stack.pop();
    count++;
    if (n.children) for (const c of n.children) stack.push(c);
  }
  assert.ok(count <= MAX_SNAPSHOT_NODES, 'count ' + count);
});

test('diffSnapshots sin cambios devuelve score 0', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'Guardar')]));
  const curr = snapshot(node('main', 'home', [node('button', 'Guardar')]));
  const diff = diffSnapshots(prev, curr);
  assert.equal(diff.added.length, 0);
  assert.equal(diff.removed.length, 0);
  assert.equal(diff.score, 0);
});

test('diffSnapshots marca nodo añadido', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'Guardar')]));
  const curr = snapshot(node('main', 'home', [node('button', 'Guardar'), node('button', 'Eliminar')]));
  const diff = diffSnapshots(prev, curr);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0].role, 'button');
  assert.equal(diff.added[0].name, 'Eliminar');
  assert.equal(diff.removed.length, 0);
  assert.ok(diff.score > 0);
});

test('diffSnapshots marca nodo removido', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'Guardar'), node('button', 'Cancelar')]));
  const curr = snapshot(node('main', 'home', [node('button', 'Guardar')]));
  const diff = diffSnapshots(prev, curr);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.removed[0].name, 'Cancelar');
});

test('renamed heurístico empareja por role cuando aridad coincide', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'Guardar cambios')]));
  const curr = snapshot(node('main', 'home', [node('button', 'Guardar ahora')]));
  const diff = diffSnapshots(prev, curr);
  // Son 1 removido y 1 agregado del mismo role: cuenta como rename.
  assert.equal(diff.renamed.length, 1);
  assert.equal(diff.renamed[0].from, 'Guardar cambios');
  assert.equal(diff.renamed[0].to, 'Guardar ahora');
});

test('score se satura en 1 cuando todo cambia', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'A'), node('button', 'B')]));
  const curr = snapshot(node('article', 'new', [node('link', 'C'), node('link', 'D')]));
  const diff = diffSnapshots(prev, curr);
  assert.equal(diff.score, 1);
});

test('snapshot previo nulo marca todo como added', () => {
  const curr = snapshot(node('main', 'home', [node('button', 'X')]));
  const diff = diffSnapshots(null, curr);
  assert.equal(diff.removed.length, 0);
  assert.equal(diff.added.length, 2); // main y button
});

test('mapDiffToSteps marca pasos cuyo action o data incluye un name removido', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'Guardar'), node('link', 'Catálogo')]));
  const curr = snapshot(node('main', 'home'));
  const diff = diffSnapshots(prev, curr);
  const steps = [
    { ordinal: 1, action: 'navigate: /home' },
    { ordinal: 2, action: 'click-text: Guardar' },
    { ordinal: 3, action: 'click-text: Catálogo' },
    { ordinal: 4, action: 'expect-visible: #ok' },
  ];
  const affected = mapDiffToSteps(diff, steps);
  assert.deepEqual(affected, [2, 3]);
});

test('mapDiffToSteps considera renamed.from como señal', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'Guardar cambios')]));
  const curr = snapshot(node('main', 'home', [node('button', 'Guardar ahora')]));
  const diff = diffSnapshots(prev, curr);
  const steps = [{ ordinal: 1, action: 'click-text: Guardar cambios' }];
  assert.deepEqual(mapDiffToSteps(diff, steps), [1]);
});

test('mapDiffToSteps devuelve vacío cuando no hay señales que mapear', () => {
  const same = snapshot(node('main', 'home'));
  const diff = diffSnapshots(same, same);
  assert.deepEqual(mapDiffToSteps(diff, [{ ordinal: 1, action: 'click-text: X' }]), []);
});

test('serializeDiff preserva estructura esperada', () => {
  const prev = snapshot(node('main', 'home', [node('button', 'A')]));
  const curr = snapshot(node('main', 'home'));
  const diff = diffSnapshots(prev, curr);
  const serialized = serializeDiff(diff);
  assert.equal(serialized.engine, SEMANTIC_ENGINE);
  assert.ok(Array.isArray(serialized.added));
  assert.ok(Array.isArray(serialized.removed));
  assert.equal(typeof serialized.score, 'number');
  assert.equal(typeof serialized.summary.previousNodes, 'number');
});
