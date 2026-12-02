'use strict';
// EXPERIMENTO 1 (porción OFFLINE) — Calidad estática del código generado.
// Mide los dos primeros peldaños de la escalera de calidad de un spec generado,
// sin navegador ni app objetivo:
//   L1  ¿pasa el spec-linter sin errores bloqueantes? (lintGeneratedCode)
//   L1b distribución de issues (secretos, navegación externa, waitForTimeout…)
// Los peldaños L2 (corre), L3 (detecta un bug inyectado) y L4 (cero edición
// humana) requieren ejecutar Playwright contra una app objetivo y están
// descritos en el protocolo online de docs/EXPERIMENTS_MEDICION.md.
//
// Entrada: una carpeta con los specs generados (uno por archivo .ts/.js/.spec).
// Ejecuta: node scripts/medicion/exp1-generacion.cjs <carpeta-con-specs>

const fs = require('node:fs');
const path = require('node:path');
const { lintGeneratedCode, hasBlockingIssue } = require('../../apps/api/dist/scenarios/spec-linter');
const { pct, round } = require('./lib/metrics.cjs');

function collectSpecs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSpecs(full));
    else if (/\.(ts|js|spec\.ts|spec\.js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function run(specDir) {
  if (!specDir) throw new Error('Falta la carpeta de specs. Uso: node scripts/medicion/exp1-generacion.cjs <carpeta>');
  if (!fs.existsSync(specDir)) throw new Error(`No existe la carpeta: ${specDir}`);
  const files = collectSpecs(specDir);
  if (files.length === 0) throw new Error(`No hay specs (.ts/.js) en ${specDir}`);

  let clean = 0;
  const codeCount = new Map();
  const rows = [];
  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8');
    const issues = lintGeneratedCode(code);
    const blocking = hasBlockingIssue(issues);
    if (!blocking) clean += 1;
    for (const i of issues) codeCount.set(`${i.severity}:${i.code}`, (codeCount.get(`${i.severity}:${i.code}`) ?? 0) + 1);
    rows.push({ file: path.basename(file), blocking, issues: issues.map(i => i.code) });
  }

  console.log('════════ EXP 1 · Calidad estática del código generado (offline) ════════');
  console.log(`carpeta: ${specDir}`);
  console.log(`specs: ${files.length}`);
  console.log('');
  console.log(`L1 — specs sin errores bloqueantes del linter: ${clean}/${files.length} (${pct(round(clean / files.length))})`);
  console.log('');
  console.log('Distribución de hallazgos del linter:');
  for (const [code, n] of [...codeCount.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${code.padEnd(28)} ${n}`);
  }
  console.log('');
  const flagged = rows.filter(r => r.blocking);
  if (flagged.length) {
    console.log('Specs con error bloqueante:');
    for (const r of flagged) console.log(`  · ${r.file} → ${r.issues.join(', ')}`);
  }
  console.log('');
  console.log('IMPORTANTE: L1 solo dice que el spec no viola reglas estáticas. NO dice que');
  console.log('el test sea correcto. La métrica que define al "junior" es L3 (¿el test');
  console.log('atrapa un bug inyectado?) y requiere el protocolo online del doc.');

  return { total: files.length, clean, cleanRate: round(clean / files.length) };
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
