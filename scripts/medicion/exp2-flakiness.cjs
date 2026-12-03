'use strict';
// EXPERIMENTO 2b — Detección de flakiness / cuarentena.
// Mide si applyFlakiness() marca como QUARANTINED los escenarios que un humano
// etiquetó como inestables, sin poner en cuarentena a los estables (ese es el
// falso positivo que cabrea al equipo y le quita confianza al sistema).
//
// Entrada: { cases: [{ previousState, samples, expectedFlaky, note }] }.
//   samples = [{ status, diagnosisCategory }]  (orden cronológico, viejo→nuevo)
//   expectedFlaky = true si el humano considera el escenario inestable.
// "Detectado inestable" = estado resultante QUARANTINED.
//
// NO escribe en ninguna base. Ejecuta: node scripts/medicion/exp2-flakiness.cjs [dataset.json]

const { applyFlakiness } = require('../../apps/api/dist/runs/flakiness-tracker');
const { binaryMetrics, pct } = require('./lib/metrics.cjs');
const { loadDataset, sampleWarning } = require('./lib/dataset.cjs');

function run(datasetPath) {
  const { cases, source, meta } = loadDataset(datasetPath, 'flakiness.seed.json');

  const pairs = [];
  const rows = [];
  for (const c of cases) {
    const snapshot = applyFlakiness(c.previousState ?? 'ACTIVE', c.samples);
    const predictedFlaky = snapshot.state === 'QUARANTINED';
    pairs.push({ expected: !!c.expectedFlaky, predicted: predictedFlaky });
    rows.push({
      esperado: c.expectedFlaky ? 'flaky' : 'estable',
      estado: snapshot.state,
      score: snapshot.score,
      flips: snapshot.flips,
      nota: c.note ?? '',
      ok: !!c.expectedFlaky === predictedFlaky,
    });
  }

  const m = binaryMetrics(pairs);

  console.log('════════ EXP 2b · Flakiness / cuarentena ════════');
  console.log(`dataset: ${source}`);
  console.log(`casos: ${cases.length}` + (meta.descripcion ? ` — ${meta.descripcion}` : ''));
  const warn = sampleWarning(cases.length);
  if (warn) console.log(warn);
  console.log('');
  console.log(`Detección de inestables (positivo = flaky):`);
  console.log(`  precision ${pct(m.precision)} · recall ${pct(m.recall)} · F1 ${pct(m.f1)}`);
  console.log(`  tasa de falsa cuarentena (FPR) ${pct(m.falsePositiveRate)}  ← estables marcados flaky`);
  console.log(`  matriz: TP=${m.tp} FP=${m.fp} FN=${m.fn} TN=${m.tn}`);
  console.log('');
  console.log('Detalle:');
  console.log('  esperado  estado       score  flips  ok');
  for (const r of rows) {
    console.log(`  ${r.esperado.padEnd(8)}  ${r.estado.padEnd(11)}  ${String(r.score).padStart(5)}  ${String(r.flips).padStart(5)}  ${r.ok ? '✓' : '✗'} ${r.nota}`);
  }
  console.log('');
  console.log('Lectura: la FPR es el número que define la confianza. Una cuarentena');
  console.log('agresiva esconde regresiones reales tras la etiqueta "flaky".');

  return m;
}

if (require.main === module) {
  try {
    run(process.argv[2]);
  } catch (err) {
    console.error('ERROR:', err.message);
    process.exit(1);
  }
}

module.exports = { run };
