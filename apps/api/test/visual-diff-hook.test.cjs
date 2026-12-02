// El spec con arnés incluye el hook de comparación visual con pixelmatch.
// String-check: no ejecutamos Playwright, solo verificamos el código emitido.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { generateHarnessedSpec } = require('../dist/scenarios/playwright-generator');

const env = { baseUrl: 'https://qa.example.com', allowedHosts: ['qa.example.com'], allowedPaths: ['/'], excludedPaths: [] };

test('el spec compara con baseline.png usando pixelmatch cuando está', () => {
  const spec = generateHarnessedSpec({ id: 'v', title: 'Visual', steps: [{ ordinal: 1, action: 'navigate: /x' }] }, env);
  assert.ok(spec.includes("await page.screenshot({ path: 'autoqa-visual.png'"));
  assert.ok(spec.includes("fs.readFile('baseline.png')"));
  assert.ok(spec.includes("import('pixelmatch')"));
  assert.ok(spec.includes("import('pngjs')"));
  assert.ok(spec.includes('autoqa-visual-diff.png'));
  assert.ok(spec.includes('autoqa-visual-diff.json'));
  assert.ok(spec.includes('diffRatio'));
});

test('maneja diferencia de dimensiones sin romper', () => {
  const spec = generateHarnessedSpec({ id: 'v2', title: 'Dim', steps: [{ ordinal: 1, action: 'navigate: /x' }] }, env);
  assert.ok(spec.includes('dimensionMismatch'));
});
