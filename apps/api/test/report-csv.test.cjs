// Serializadores CSV. Sin BD: solo formateo.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { autorepairToCsv, riskToCsv, CSV_BOM } = require('../dist/reports/report-csv');

test('CSV empieza con BOM UTF-8', () => {
  const csv = autorepairToCsv({ generatedAt: 'x', rows: [], summary: { byCategory: {}, byFlakiness: {}, scenariosWithAffectedSteps: 0 } });
  assert.ok(csv.startsWith(CSV_BOM));
});

test('autorepairToCsv escapa comillas y comas', () => {
  const csv = autorepairToCsv({
    generatedAt: 'x',
    rows: [{
      scenarioId: 's1', title: 'Login, "admin"', tags: ['@smoke'],
      lastResult: { status: 'FAILED', at: null, diagnosis: null },
      flakiness: null, semantic: null,
    }],
    summary: { byCategory: {}, byFlakiness: {}, scenariosWithAffectedSteps: 0 },
  });
  // El título queda entrecomillado y las comillas internas duplicadas.
  assert.ok(csv.includes('"Login, ""admin"""'));
});

test('autorepairToCsv formatea confianza como porcentaje', () => {
  const csv = autorepairToCsv({
    generatedAt: 'x',
    rows: [{
      scenarioId: 's1', title: 'A', tags: [],
      lastResult: {
        status: 'FAILED', at: null,
        diagnosis: {
          category: 'test', confidence: 0.75, suggestedAction: '',
          repair: { strategy: 'retry-with-longer-timeout', executor: 'runner', rationale: '', attempts: 2 },
        },
      },
      flakiness: { state: 'QUARANTINED', score: 0.4, consecutivePasses: 0, windowSize: 20 },
      semantic: { at: null, diffScore: null, affectedSteps: [1, 3] },
    }],
    summary: { byCategory: {}, byFlakiness: {}, scenariosWithAffectedSteps: 1 },
  });
  assert.ok(csv.includes('75%'));
  assert.ok(csv.includes('retry-with-longer-timeout'));
  assert.ok(csv.includes('QUARANTINED'));
  assert.ok(csv.includes('0.40'));
  assert.ok(csv.includes('1 3'));
});

test('riskToCsv incluye encabezado y filas ordenadas', () => {
  const csv = riskToCsv({
    generatedAt: 'x', windowSize: 50,
    rows: [{
      module: 'ACC', label: 'ACC',
      scenarios: 3, quarantined: 1, recovering: 0,
      recentResults: 10, recentFailures: 4, failureRate: 0.4,
      uncoveredRequirements: 2, score: 0.45, topCategory: 'test',
    }],
    summary: { uncoveredRequirements: 2, scenariosQuarantined: 1, topModules: ['ACC'] },
  });
  const [header, body] = csv.replace(CSV_BOM, '').split('\r\n');
  assert.ok(header.includes('Módulo'));
  assert.ok(body.includes('ACC'));
  assert.ok(body.includes('0.45'));
  assert.ok(body.includes('40')); // 40% sin el símbolo porque es número entero
});
