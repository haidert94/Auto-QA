'use strict';
// EXPERIMENTO 1b — Capa de EMISIÓN del generador determinista.
// Toma escenarios declarativos (pasos ya decididos) y mide si generateSpec()
// emite Playwright válido y sin alertas bloqueantes del linter.
//   L1  lintGeneratedCode sin errores bloqueantes
//   (L0 parse/compile se corre aparte con `npx playwright test --list <outDir>`)
//
// OJO — qué NO mide: no mide la generación por IA (decidir los pasos correctos),
// que es lo que de verdad define al junior. Aquí los pasos los damos nosotros,
// así que esto mide la última milla (emisión de código), no el criterio.
//
// Escribe los specs en outDir (por defecto el scratchpad). NO toca ninguna base.
// Uso: node scripts/medicion/exp1b-emision.cjs <outDir> [escenarios.json]

const fs = require('node:fs');
const path = require('node:path');
const { generateSpec, suggestedFilename } = require('../../apps/api/dist/scenarios/playwright-generator');
const { lintGeneratedCode, hasBlockingIssue } = require('../../apps/api/dist/scenarios/spec-linter');
const { pct, round } = require('./lib/metrics.cjs');

function run(outDir, fixturePath) {
  if (!outDir) throw new Error('Falta outDir. Uso: node scripts/medicion/exp1b-emision.cjs <outDir> [escenarios.json]');
  const fixture = fixturePath || path.join(__dirname, 'fixtures', 'generador-escenarios.json');
  const { scenarios } = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  if (!Array.isArray(scenarios)) throw new Error('El fixture no tiene un arreglo "scenarios".');

  fs.mkdirSync(outDir, { recursive: true });
  let clean = 0;
  const codeCount = new Map();
  const rows = [];
  const written = [];
  for (const scenario of scenarios) {
    const code = generateSpec(scenario);
    const file = path.join(outDir, suggestedFilename(scenario));
    fs.writeFileSync(file, code, 'utf8');
    written.push(file);
    const issues = lintGeneratedCode(code);
    const blocking = hasBlockingIssue(issues);
    if (!blocking) clean += 1;
    for (const i of issues) codeCount.set(`${i.severity}:${i.code}`, (codeCount.get(`${i.severity}:${i.code}`) ?? 0) + 1);
    rows.push({ id: scenario.id, file: path.basename(file), blocking, issues: issues.map(i => i.code) });
  }

  console.log('════════ EXP 1b · Emisión del generador determinista ════════');
  console.log(`escenarios: ${scenarios.length}`);
  console.log(`specs escritos en: ${outDir}`);
  console.log('');
  console.log(`L1 — sin errores bloqueantes del linter: ${clean}/${scenarios.length} (${pct(round(clean / scenarios.length))})`);
  console.log('');
  console.log('Hallazgos del linter:');
  for (const [code, n] of [...codeCount.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${code.padEnd(28)} ${n}`);
  }
  console.log('');
  console.log('Detalle:');
  for (const r of rows) {
    console.log(`  ${r.blocking ? '✗' : '✓'} ${r.id.padEnd(16)} ${r.issues.length ? r.issues.join(', ') : '(limpio)'}`);
  }
  console.log('');
  console.log('Siguiente paso (L0, parse/compile real):');
  console.log(`  npx playwright test --list ${outDir}`);

  return { total: scenarios.length, clean, written };
}

if (require.main === module) {
  try {
    run(process.argv[2], process.argv[3]);
  } catch (err) {
    console.error('ERROR:', err.message);
    process.exit(1);
  }
}

module.exports = { run };
