'use strict';
// EXPERIMENTO 1 (porción ONLINE) — L2/L3/L4 de la escalera de calidad.
//
// Es LA métrica que define al "junior": un spec que siempre pasa no vale nada.
// L3 exige que el spec pase contra la versión buena de la app objetivo y falle
// contra una variante con un defecto sembrado.
//
//   L0  parsea/compila            → `playwright test --list` no falla
//   L1  linter sin bloqueos       → lintGeneratedCode / hasBlockingIssue
//   L2  corre contra la buena     → termina sin excepción del arnés
//   L3  atrapa el bug sembrado    → pasa contra la buena Y falla contra la mutante
//   L4  cero edición humana       → lo aporta quien etiqueta, no se puede inferir
//
// Por qué la mutante tiene que vivir en el MISMO origen que la buena:
// `generateHarnessedSpec` hornea `test.use({ baseURL: '…' })` como literal y
// además mete un filtro de requests con el allowlist de hosts del entorno. Un
// spec apuntado a otro host no solo ignoraría el baseURL: su propio url-guard
// bloquearía la mutante y mediríamos "falla" por el motivo equivocado, que es
// exactamente el falso L3 que invalidaría el experimento. Así que el protocolo
// es levantar una variante a la vez en el mismo host:puerto. El runner lo
// verifica y se niega a correr si el manifiesto dice otra cosa.
//
// La orquestación recibe sus efectos por parámetro (runSpec/startVariant/
// stopVariant), así que las pruebas la ejercitan entera sin app ni navegador.
//
// Uso: node scripts/medicion/exp1-l3.cjs <manifiesto.json>
// Ver docs/EXPERIMENTS_MEDICION.md para el formato y el protocolo.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pct, round } = require('./lib/metrics.cjs');
const { sampleWarning } = require('./lib/dataset.cjs');

const RUNGS = ['L0-', 'L0', 'L1', 'L2', 'L3'];

// --- Núcleo puro -------------------------------------------------------------

/**
 * Clasifica un flujo en el peldaño más alto que alcanzó.
 * @param {{lists:boolean, lintBlocking:boolean,
 *          good:'passed'|'failed'|'error'|null,
 *          mutant:'passed'|'failed'|'error'|null}} obs
 */
function classifyFlow(obs) {
  if (!obs.lists) return { rung: 'L0-', falseGreen: false, reason: 'no parsea: `playwright test --list` falla.' };
  if (obs.lintBlocking) return { rung: 'L0', falseGreen: false, reason: 'parsea pero el linter lo bloquea.' };

  // L1 alcanzado. A partir de aquí manda la ejecución.
  if (obs.good === 'error' || obs.good === null) {
    return { rung: 'L1', falseGreen: false, reason: 'no llegó a correr contra la versión buena.' };
  }
  if (obs.good === 'failed') {
    // Corrió sin excepción del arnés, así que L2 sí; pero no puede medir nada.
    return { rung: 'L2', falseGreen: false, reason: 'falla contra la versión BUENA: el spec está mal, no la app.' };
  }
  // Pasa contra la buena. El veredicto lo da la mutante.
  if (obs.mutant === 'failed') {
    return { rung: 'L3', falseGreen: false, reason: 'pasa contra la buena y falla contra la mutante.' };
  }
  if (obs.mutant === 'passed') {
    return { rung: 'L2', falseGreen: true, reason: 'FALSO VERDE: pasa también contra la mutante; el test no comprueba nada.' };
  }
  return { rung: 'L2', falseGreen: false, reason: 'pasa contra la buena, pero la mutante no se pudo ejecutar.' };
}

/**
 * Métricas del experimento. `editedLines` solo cuenta si quien etiquetó lo
 * aportó: L4 no se puede inferir de una corrida.
 * @param {Array<{id:string, rung:string, falseGreen:boolean, editedLines:number|null}>} results
 */
function summarize(results, minimum = 30) {
  const total = results.length;
  const byRung = Object.fromEntries(RUNGS.map(r => [r, 0]));
  for (const r of results) byRung[r.rung] = (byRung[r.rung] ?? 0) + 1;

  const l3 = results.filter(r => r.rung === 'L3');
  const falseGreen = results.filter(r => r.falseGreen);
  // El denominador del falso verde son los specs que llegaron a ejecutarse
  // contra la mutante: sobre el total diluiría el número con specs que ni
  // compilan, y haría parecer más seguro un generador peor.
  const evaluados = results.filter(r => r.rung === 'L3' || r.falseGreen).length;

  const conEdicion = results.filter(r => typeof r.editedLines === 'number');
  const l3SinEdicion = l3.filter(r => r.editedLines === 0).length;
  const edits = conEdicion.map(r => r.editedLines).sort((a, b) => a - b);
  const medianaEdiciones = edits.length === 0 ? null
    : edits.length % 2 === 1 ? edits[(edits.length - 1) / 2]
      : round((edits[edits.length / 2 - 1] + edits[edits.length / 2]) / 2, 1);

  return {
    total,
    byRung,
    l3: l3.length,
    l3Rate: total === 0 ? 0 : round(l3.length / total),
    falseGreen: falseGreen.length,
    falseGreenRate: evaluados === 0 ? 0 : round(falseGreen.length / evaluados),
    falseGreenDenominator: evaluados,
    // null cuando nadie etiquetó la edición: no es 0, es "no medido".
    l3SinEdicion: conEdicion.length === 0 ? null : l3SinEdicion,
    l3SinEdicionRate: conEdicion.length === 0 ? null
      : total === 0 ? 0 : round(l3SinEdicion / total),
    medianaEdiciones,
    etiquetadosConEdicion: conEdicion.length,
    warning: sampleWarning(total, minimum),
  };
}

/**
 * Valida el manifiesto. Falla temprano y explica, en vez de producir un número
 * que no significa nada.
 */
function validateManifest(manifest) {
  const errores = [];
  if (!manifest || typeof manifest !== 'object') return ['el manifiesto no es un objeto JSON.'];
  if (!manifest.targetOrigin) errores.push('falta "targetOrigin" (el host:puerto donde se sirve UNA variante a la vez).');
  if (!Array.isArray(manifest.flows) || manifest.flows.length === 0) {
    errores.push('falta el arreglo "flows" con al menos un flujo.');
    return errores;
  }
  const vistos = new Set();
  manifest.flows.forEach((flow, i) => {
    const donde = `flows[${i}]` + (flow && flow.id ? ` (${flow.id})` : '');
    if (!flow || !flow.id) errores.push(`${donde}: falta "id".`);
    else if (vistos.has(flow.id)) errores.push(`${donde}: "id" repetido.`);
    else vistos.add(flow.id);
    if (!flow || !flow.spec) errores.push(`${donde}: falta "spec" (ruta al spec generado).`);
    if (!flow || !flow.mutantCommand) {
      errores.push(`${donde}: falta "mutantCommand". Sin mutante no hay L3, y L3 es el experimento.`);
    }
    if (flow && flow.origin && flow.origin !== manifest.targetOrigin) {
      errores.push(`${donde}: "origin" distinto de targetOrigin. El url-guard del propio spec ` +
        'bloquearía ese host y el fallo contra la mutante sería espurio. Sirve una variante a la vez en el mismo origen.');
    }
  });
  return errores;
}

// --- Orquestación (efectos inyectados) ---------------------------------------

/**
 * Corre el protocolo. Levanta la buena una vez para todos los specs, y después
 * una mutante por flujo, porque el protocolo pide UN defecto sembrado por
 * flujo.
 * @param {object} manifest
 * @param {{runSpec:Function, startVariant:Function, stopVariant:Function,
 *          lint:Function, listSpec:Function, log?:Function}} io
 */
async function measure(manifest, io) {
  const errores = validateManifest(manifest);
  if (errores.length) throw new Error('Manifiesto inválido:\n  - ' + errores.join('\n  - '));
  const log = io.log || (() => {});

  // L0 y L1 no necesitan app: se resuelven antes de levantar nada.
  const estatico = new Map();
  for (const flow of manifest.flows) {
    estatico.set(flow.id, {
      lists: await io.listSpec(flow.spec),
      lintBlocking: await io.lint(flow.spec),
    });
  }

  // L2/L3 contra la versión buena, una sola vez.
  const buenos = new Map();
  let handle = null;
  try {
    handle = await io.startVariant(manifest.goodCommand, manifest.targetOrigin);
    for (const flow of manifest.flows) {
      if (!estatico.get(flow.id).lists || estatico.get(flow.id).lintBlocking) {
        buenos.set(flow.id, null);
        continue;
      }
      log(`[buena] ${flow.id}`);
      buenos.set(flow.id, await io.runSpec(flow.spec, manifest.targetOrigin));
    }
  } finally {
    if (handle) await io.stopVariant(handle);
  }

  // Una mutante por flujo. Solo para los specs que pasan contra la buena: si
  // no pasa, la mutante no aporta información y se ahorra el arranque.
  const mutantes = new Map();
  for (const flow of manifest.flows) {
    if (buenos.get(flow.id) !== 'passed') {
      mutantes.set(flow.id, null);
      continue;
    }
    let mutanteHandle = null;
    try {
      log(`[mutante] ${flow.id} · ${flow.mutantCommand}`);
      mutanteHandle = await io.startVariant(flow.mutantCommand, manifest.targetOrigin);
      mutantes.set(flow.id, await io.runSpec(flow.spec, manifest.targetOrigin));
    } finally {
      if (mutanteHandle) await io.stopVariant(mutanteHandle);
    }
  }

  const results = manifest.flows.map(flow => {
    const obs = {
      ...estatico.get(flow.id),
      good: buenos.get(flow.id) ?? null,
      mutant: mutantes.get(flow.id) ?? null,
    };
    const veredicto = classifyFlow(obs);
    return {
      id: flow.id,
      mutant: flow.mutantCommand,
      editedLines: typeof flow.editedLines === 'number' ? flow.editedLines : null,
      observed: obs,
      ...veredicto,
    };
  });

  return { results, summary: summarize(results, manifest.minimum ?? 30) };
}

// --- Informe -----------------------------------------------------------------

function format({ results, summary }, manifest = {}) {
  const l = [];
  l.push('════════ EXP 1 · L2/L3 — ¿el spec atrapa un bug sembrado? ════════');
  if (manifest.meta && manifest.meta.app) l.push(`app objetivo: ${manifest.meta.app}`);
  l.push(`origen servido: ${manifest.targetOrigin ?? '(no declarado)'}`);
  l.push(`flujos: ${summary.total}`);
  l.push('');
  l.push('Distribución por peldaño:');
  const etiqueta = {
    'L0-': 'no parsea',
    L0: 'parsea, linter lo bloquea',
    L1: 'linter limpio, no corrió',
    L2: 'corrió, no discrimina',
    L3: 'atrapa el bug sembrado',
  };
  for (const rung of RUNGS) {
    const n = summary.byRung[rung] ?? 0;
    const barra = '█'.repeat(summary.total === 0 ? 0 : Math.round((n / summary.total) * 24));
    l.push(`  ${rung.padEnd(4)} ${String(n).padStart(3)}  ${barra} ${etiqueta[rung]}`);
  }
  l.push('');
  l.push(`MÉTRICA PRIMARIA · L3 = ${summary.l3}/${summary.total} (${pct(summary.l3Rate)})`);
  if (summary.l3SinEdicionRate === null) {
    l.push('  L3 sin edición: NO MEDIDO. Falta "editedLines" por flujo; L4 lo aporta');
    l.push('  quien revisa el spec, no se puede inferir de una corrida.');
  } else {
    l.push(`  L3 sin edición: ${summary.l3SinEdicion}/${summary.total} (${pct(summary.l3SinEdicionRate)})`+
      `, mediana de líneas editadas: ${summary.medianaEdiciones}`);
  }
  l.push(`FALSO VERDE · ${summary.falseGreen}/${summary.falseGreenDenominator} de los que llegaron a la mutante (${pct(summary.falseGreenRate)})`);
  l.push('');

  const falsos = results.filter(r => r.falseGreen);
  if (falsos.length) {
    l.push('Falsos verdes (pasan contra la mutante: no comprueban nada):');
    for (const r of falsos) l.push(`  · ${r.id} → mutante ${r.mutant}`);
    l.push('');
  }
  const malos = results.filter(r => r.rung !== 'L3' && !r.falseGreen);
  if (malos.length) {
    l.push('No llegaron a L3:');
    for (const r of malos) l.push(`  · ${r.id.padEnd(24)} ${r.rung.padEnd(4)} ${r.reason}`);
    l.push('');
  }
  if (summary.warning) {
    l.push(summary.warning);
    l.push('');
  }
  l.push('Cómo leerlo: L3 es el peldaño que define al junior. Un número alto de L2');
  l.push('con falsos verdes es PEOR que un número bajo de L3: significa specs que');
  l.push('dan confianza sin tenerla. El umbral propuesto en el doc es L3 ≥ 70% y');
  l.push('falso verde ≤ 2%; es una propuesta, no un criterio acordado del proyecto.');
  return l.join('\n');
}

// --- Efectos reales ----------------------------------------------------------

function realIo(repoRoot) {
  const { lintGeneratedCode, hasBlockingIssue } = require(
    path.join(repoRoot, 'apps/api/dist/scenarios/spec-linter'));
  const cli = require.resolve('@playwright/test/cli');

  return {
    log: msg => console.log(msg),
    async listSpec(spec) {
      const out = spawnSync(process.execPath, [cli, 'test', '--list', spec],
        { cwd: repoRoot, stdio: 'ignore', timeout: 120000, windowsHide: true });
      return out.status === 0;
    },
    async lint(spec) {
      return hasBlockingIssue(lintGeneratedCode(fs.readFileSync(spec, 'utf8')));
    },
    async runSpec(spec) {
      const out = spawnSync(process.execPath, [cli, 'test', spec, '--reporter=line'],
        { cwd: repoRoot, stdio: 'ignore', timeout: 600000, windowsHide: true });
      if (out.error || out.status === null) return 'error';
      return out.status === 0 ? 'passed' : 'failed';
    },
    startVariant: (command, origin) => startVariant(command, origin),
    stopVariant: handle => stopVariant(handle),
  };
}

/**
 * Levanta una variante y espera a que el origen responda. Devuelve el handle
 * que stopVariant necesita.
 *
 * Esperar a que el puerto conteste no es un detalle: sin eso, el primer spec
 * de cada variante correría contra una app a medio arrancar y fallaría por el
 * motivo equivocado. Contra la mutante, ese fallo se leería como "atrapó el
 * bug" y subiría L3 con un acierto falso.
 */
async function startVariant(command, origin, opts = {}) {
  if (!command) {
    throw new Error('El manifiesto no trae comando para esta variante. Declara "goodCommand" en la ' +
      'raíz y "mutantCommand" en cada flujo.');
  }
  const { spawn } = require('node:child_process');
  const child = spawn(command, {
    shell: true, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
  });
  // stderr a memoria: si no arranca, lo que dijo la app es el diagnóstico.
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  let exited = null;
  child.on('exit', code => { exited = code ?? -1; });

  const handle = { child, command, origin };
  const timeoutMs = opts.timeoutMs ?? 60000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited !== null) {
      throw new Error(`La variante murió al arrancar (exit ${exited}): ${command}` +
        (stderr ? `\n  stderr: ${stderr.trim().split('\n').slice(-5).join('\n  ')}` : ''));
    }
    if (await responds(origin)) return handle;
    await sleep(opts.pollMs ?? 250);
  }
  await stopVariant(handle);
  throw new Error(`La variante no respondió en ${origin} tras ${Math.round(timeoutMs / 1000)} s: ${command}` +
    (stderr ? `\n  stderr: ${stderr.trim().split('\n').slice(-5).join('\n  ')}` : ''));
}

// Errores que prueban que hay ALGO escuchando y hablando TLS, aunque su
// certificado no valga: lo emite un servidor, no una conexión fallida.
const CERT_ERRORS = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_UNTRUSTED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'HOSTNAME_MISMATCH',
]);

function isCertificateError(code) {
  return CERT_ERRORS.has(String(code));
}

/**
 * ¿Contesta algo en ese origen? Cualquier respuesta HTTP vale; no juzgamos el
 * status, solo si el puerto está vivo.
 *
 * No desactivamos la validación del certificado (lo marcó CodeQL, con razón):
 * en vez de eso, un error DE CERTIFICADO cuenta como "sí contesta". Para una
 * sonda de vida es más correcto además de más seguro — que el handshake llegue
 * a rechazar un certificado ya demuestra que hay un servidor ahí, y así una
 * variante local con certificado autofirmado se detecta sin que este script
 * acepte certificados inválidos en ninguna conexión real.
 */
function responds(origin) {
  return new Promise(resolve => {
    let url;
    try { url = new URL(origin); } catch { resolve(false); return; }
    const client = url.protocol === 'https:' ? require('node:https') : require('node:http');
    const req = client.request({
      hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname || '/', method: 'GET', timeout: 2000,
    }, res => { res.resume(); resolve(true); });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', err => resolve(isCertificateError(err && err.code)));
    req.end();
  });
}

async function stopVariant(handle) {
  if (!handle || !handle.child || handle.child.exitCode !== null) return;
  const { child } = handle;
  const muerto = new Promise(resolve => child.once('exit', resolve));
  // shell: true deja un árbol de procesos. En Windows hay que matarlo con
  // taskkill /T; en POSIX, el grupo entero por -pid (de ahí el detached).
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch { /* ya no estaba */ }
  const aTiempo = await Promise.race([muerto.then(() => true), sleep(10000).then(() => false)]);
  if (!aTiempo) {
    try {
      if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { /* nada */ }
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function run(manifestPath) {
  if (!manifestPath) {
    throw new Error('Falta el manifiesto. Uso: node scripts/medicion/exp1-l3.cjs <manifiesto.json>');
  }
  if (!fs.existsSync(manifestPath)) throw new Error(`No existe el manifiesto: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const repoRoot = path.join(__dirname, '..', '..');
  const outcome = await measure(manifest, realIo(repoRoot));
  console.log(format(outcome, manifest));
  return outcome;
}

if (require.main === module) {
  run(process.argv[2]).catch(err => {
    console.error('ERROR:', err.message);
    process.exit(1);
  });
}

module.exports = {
  classifyFlow, summarize, validateManifest, measure, format, run, RUNGS,
  startVariant, stopVariant, responds, isCertificateError,
};
