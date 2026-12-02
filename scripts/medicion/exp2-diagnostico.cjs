'use strict';
// EXPERIMENTO 2a — Precisión del diagnóstico determinista de fallos.
// Mide si diagnoseFailure() clasifica la causa real (product/test/environment/
// data/infra) de forma que un semi-senior confiaría en el triaje automático.
//
// Entrada: dataset etiquetado a mano { cases: [{ input, expectedCategory, note }] }.
//   input = FailureDiagnosisInput (status, errorMessage, errorCode, durationMs,
//           hasTrace, hasScreenshots). expectedCategory = la causa REAL.
// Salida: matriz de confusión, precision/recall/F1 por clase, macro, calibración.
//
// NO escribe en ninguna base. Ejecuta: node scripts/medicion/exp2-diagnostico.cjs [dataset.json]

const { diagnoseFailure, FAILURE_CATEGORIES } = require('../../apps/api/dist/runs/failure-diagnosis');
const { confusionMatrix, classMetrics, macroAverage, accuracy, calibration, pct } = require('./lib/metrics.cjs');
const { loadDataset, sampleWarning } = require('./lib/dataset.cjs');

function run(datasetPath) {
  const { cases, source, meta } = loadDataset(datasetPath, 'diagnostico.seed.json');
  const labels = [...FAILURE_CATEGORIES];

  const pairs = [];
  const calib = [];
  const misses = [];
  for (const c of cases) {
    if (!c.expectedCategory) throw new Error(`Caso sin expectedCategory: ${JSON.stringify(c).slice(0, 120)}`);
    const diagnosis = diagnoseFailure(c.input);
    const predicted = diagnosis.category;
    pairs.push({ expected: c.expectedCategory, predicted });
    calib.push({ confidence: diagnosis.confidence, correct: predicted === c.expectedCategory });
    if (predicted !== c.expectedCategory) {
      misses.push({ esperado: c.expectedCategory, predicho: predicted, conf: diagnosis.confidence, nota: c.note ?? '' });
    }
  }

  const matrix = confusionMatrix(pairs, labels);
  const perClass = classMetrics(matrix);
  const macro = macroAverage(perClass);
  const acc = accuracy(matrix);

  console.log('════════ EXP 2a · Diagnóstico de fallos ════════');
  console.log(`dataset: ${source}`);
  console.log(`casos: ${cases.length}` + (meta.descripcion ? ` — ${meta.descripcion}` : ''));
  const warn = sampleWarning(cases.length);
  if (warn) console.log(warn);
  console.log('');
  console.log('Por clase (causa real):');
  console.log('  clase          soporte  precision  recall   F1');
  for (const c of perClass) {
    if (c.support === 0 && c.fp === 0) continue;
    console.log(`  ${c.label.padEnd(13)}  ${String(c.support).padStart(6)}   ${pct(c.precision).padStart(7)}  ${pct(c.recall).padStart(6)}  ${pct(c.f1).padStart(6)}`);
  }
  console.log('');
  console.log(`Macro  → precision ${pct(macro.precision)} · recall ${pct(macro.recall)} · F1 ${pct(macro.f1)} (${macro.classes} clases con soporte)`);
  console.log(`Exactitud global → ${pct(acc.accuracy)} (${acc.correct}/${acc.total})`);
  console.log('');
  console.log('Calibración de confianza (exactitud real por bucket):');
  console.log('  rango        n   conf.media  exactitud  brecha');
  for (const b of calibration(calib)) {
    if (b.n === 0) continue;
    console.log(`  ${b.range.padEnd(10)}  ${String(b.n).padStart(2)}   ${pct(b.meanConfidence).padStart(8)}   ${pct(b.accuracy).padStart(7)}   ${pct(b.gap).padStart(5)}`);
  }
  if (misses.length) {
    console.log('');
    console.log(`Errores de clasificación (${misses.length}):`);
    for (const m of misses) console.log(`  · esperado=${m.esperado} predicho=${m.predicho} conf=${m.conf} ${m.nota}`);
  }
  console.log('');
  console.log('Lectura: el recall de "product" es el número crítico — un fallo real');
  console.log('clasificado como test/environment termina en un reintento, no en un bug.');

  return { perClass, macro, accuracy: acc, missesCount: misses.length };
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
