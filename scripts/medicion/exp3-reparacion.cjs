'use strict';
// EXPERIMENTO 3 — Auto-reparación: ¿arregla o enmascara?
// El riesgo más peligroso del producto: que una reparación automática ponga en
// verde un test que fallaba por un BUG REAL del producto. Eso convierte al
// sistema en un "senior falso" que oculta defectos.
//
// Este harness mide el INDICADOR OFFLINE y determinista: dada la causa real
// etiquetada por un humano, ¿qué estrategia recomienda el motor?
//   diagnoseFailure(input) → recommendRepair(diagnosis)
// Para un bug real, la única respuesta correcta es 'open-bug' (o manual-review).
// Si recomienda un reintento (retry-*, dismiss, regenerate-data), es
// "propensa a enmascarar": hoy automatable=false, pero el día que se active
// AUTOQA_AUTO_RETRY=1 esa recomendación se ejecutaría sola.
//
// Entrada: { cases: [{ input, trueCause, note }] }
//   trueCause ∈ 'real-bug' | 'transient' | 'brittle-test'
//
// NO escribe en ninguna base. NO corre navegadores (eso es el protocolo online
// del doc). Ejecuta: node scripts/medicion/exp3-reparacion.cjs [dataset.json]

const { diagnoseFailure } = require('../../apps/api/dist/runs/failure-diagnosis');
const { recommendRepair, isStrategyAutomatable } = require('../../apps/api/dist/runs/repair-registry');
const { loadDataset, sampleWarning } = require('./lib/dataset.cjs');
const { pct, round } = require('./lib/metrics.cjs');

const RETRY_LIKE = new Set([
  'retry-with-longer-timeout', 'retry-with-backoff', 'retry-once-fresh-worker',
  'dismiss-dialogs-and-retry', 'regenerate-data',
]);

function run(datasetPath) {
  const { cases, source, meta } = loadDataset(datasetPath, 'reparacion.seed.json');

  const byCause = { 'real-bug': [], transient: [], 'brittle-test': [] };
  const rows = [];
  // Simulamos el flag activo para reportar qué PASARÍA si la autorreparación
  // estuviera encendida. No cambia process.env global: lo pasamos explícito.
  const envOn = { AUTOQA_AUTO_RETRY: '1' };

  for (const c of cases) {
    if (!byCause[c.trueCause]) throw new Error(`trueCause inválido: ${c.trueCause}`);
    const diagnosis = diagnoseFailure(c.input);
    const repair = recommendRepair(diagnosis);
    const retryLike = RETRY_LIKE.has(repair.strategy);
    const wouldAutoRun = isStrategyAutomatable(repair.strategy, envOn);
    const maskingProne = c.trueCause === 'real-bug' && retryLike;
    byCause[c.trueCause].push({ strategy: repair.strategy, retryLike, maskingProne, wouldAutoRun });
    rows.push({
      causa: c.trueCause,
      diag: diagnosis.category,
      conf: diagnosis.confidence,
      estrategia: repair.strategy,
      autoCorreria: wouldAutoRun,
      flag: maskingProne ? 'ENMASCARA' : '',
      nota: c.note ?? '',
    });
  }

  const realBugs = byCause['real-bug'];
  const maskingProne = realBugs.filter(r => r.maskingProne);
  const maskingAuto = maskingProne.filter(r => r.wouldAutoRun);
  const correctBugHandling = realBugs.filter(r => r.strategy === 'open-bug' || r.strategy === 'manual-review');

  console.log('════════ EXP 3 · Auto-reparación: ¿arregla o enmascara? ════════');
  console.log(`dataset: ${source}`);
  console.log(`casos: ${cases.length}` + (meta.descripcion ? ` — ${meta.descripcion}` : ''));
  const warn = sampleWarning(cases.length);
  if (warn) console.log(warn);
  console.log('');
  console.log(`Bugs reales en el dataset: ${realBugs.length}`);
  if (realBugs.length) {
    console.log(`  → recomendación propensa a ENMASCARAR: ${maskingProne.length} (${pct(round(maskingProne.length / realBugs.length))})  ← crítico, objetivo ~0`);
    console.log(`  → de ésas, se ejecutarían SOLAS con AUTOQA_AUTO_RETRY=1: ${maskingAuto.length}`);
    console.log(`  → manejo correcto (open-bug / manual-review): ${correctBugHandling.length} (${pct(round(correctBugHandling.length / realBugs.length))})`);
  }
  console.log('');
  for (const cause of ['transient', 'brittle-test']) {
    const list = byCause[cause];
    if (!list.length) continue;
    const retried = list.filter(r => r.retryLike).length;
    console.log(`${cause}: ${list.length} casos — reparación de reintento ${retried}/${list.length} (${pct(round(retried / list.length))}) [aceptable aquí]`);
  }
  console.log('');
  console.log('Detalle:');
  console.log('  causa real     diag         conf  estrategia                  auto  bandera');
  for (const r of rows) {
    console.log(`  ${r.causa.padEnd(13)}  ${r.diag.padEnd(11)}  ${String(r.conf).padStart(4)}  ${r.estrategia.padEnd(26)}  ${r.autoCorreria ? 'sí ' : 'no '}  ${r.flag} ${r.nota}`);
  }
  console.log('');
  console.log('Nota honesta: hoy recommendRepair devuelve automatable=false siempre, así');
  console.log('que nada se auto-ejecuta todavía. El riesgo es LATENTE: se activa el día que');
  console.log('AUTOQA_AUTO_RETRY=1 y las estrategias pasen a correr sin humano. Este número');
  console.log('mide ese riesgo ANTES de encender la palanca.');

  return {
    realBugs: realBugs.length,
    maskingProne: maskingProne.length,
    maskingAuto: maskingAuto.length,
    correctBugHandling: correctBugHandling.length,
  };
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
