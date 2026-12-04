#!/usr/bin/env node
'use strict';

// Comprobación previa del worker (apps/explorer) en el VPS.
//
// Se ejecuta ANTES de arrancar el servicio, o cuando algo no tira, y dice qué
// falta en vez de dejar que falle a mitad de un trabajo. Ese es el punto: casi
// todos los fallos de este despliegue son de configuración, no de código, y se
// manifiestan tarde — una exploración que se queda en RUNNING, un escenario con
// sesión reusable que muere al descifrar.
//
// Uso en el VPS:
//   sudo -u autoqa env $(cat /etc/autoqa/explorer.env | xargs) \
//     node scripts/explorer-preflight.cjs
//
// Sale con 1 si hay algún "fallo" (bloquea el arranque) y con 0 si solo hay
// avisos. La evaluación es pura y está probada en scripts/test/.

const MIN_NODE_MAJOR = 22;

// severidad: 'fallo'  → el worker no funcionará
//            'aviso'  → funcionará, pero con funciones degradadas
//            'ok'     → comprobado
function evaluate(facts) {
  const env = facts.env || {};
  const findings = [];
  const add = (severity, check, detail) => findings.push({ severity, check, detail });

  // --- Node ---
  if (typeof facts.nodeMajor !== 'number') {
    add('fallo', 'node', 'no se pudo determinar la versión de Node.');
  } else if (facts.nodeMajor < MIN_NODE_MAJOR) {
    add('fallo', 'node', `Node ${facts.nodeMajor} es anterior a ${MIN_NODE_MAJOR}; el worker no arranca.`);
  } else {
    add('ok', 'node', `Node ${facts.nodeMajor}.`);
  }

  // --- Base de datos ---
  if (!env.DATABASE_URL) {
    add('fallo', 'DATABASE_URL', 'sin ella el worker reinicia en bucle; debe ser la MISMA base que usa la API.');
  } else {
    add('ok', 'DATABASE_URL', 'presente.');
  }

  // --- Almacenamiento de capturas ---
  const backend = (env.AUTOQA_EXPLORATIONS_BACKEND || 'local').toLowerCase();
  if (backend === 's3') {
    const faltan = ['AUTOQA_S3_ENDPOINT', 'AUTOQA_S3_REGION', 'AUTOQA_S3_BUCKET',
      'AUTOQA_S3_ACCESS_KEY', 'AUTOQA_S3_SECRET_KEY'].filter(name => !env[name]);
    if (faltan.length) add('fallo', 'S3', 'backend s3 seleccionado y falta: ' + faltan.join(', ') + '.');
    else add('ok', 'S3', 'configuración completa. La API debe apuntar al mismo bucket y prefix.');
  } else {
    add('aviso', 'capturas', 'backend local: la API solo verá las capturas si corre en ESTA misma máquina. ' +
      'Con la API en Hostinger hay que usar s3.');
  }

  // --- Cifrado de sesiones reusables ---
  // execution-runner llama SecretCipher().decrypt(storageStateCipher) dentro
  // de un try/catch: sin la clave no revienta, registra "sesión reusable
  // ignorada" y corre el test SIN sesión. Por eso es un aviso y no un fallo,
  // y por eso es de los peores de pillar: el escenario falla como si la app
  // estuviera rota y el informe del cliente lleva un falso positivo.
  if (!env.AUTOQA_SECRET_KEY) {
    add('aviso', 'AUTOQA_SECRET_KEY', 'ausente: los escenarios con sesión reusable corren sin ella, sin ' +
      'error visible, y fallan como si la app estuviera rota. Debe ser EXACTAMENTE la misma clave que usa la API.');
  } else if (!isValidSecretKey(env.AUTOQA_SECRET_KEY)) {
    add('fallo', 'AUTOQA_SECRET_KEY', 'presente pero no son 64 hex ni 32 bytes en base64.');
  } else {
    add('ok', 'AUTOQA_SECRET_KEY', 'presente y con formato válido.');
  }

  // --- Binarios externos ---
  if (facts.hasK6 === false) {
    add('aviso', 'k6', 'no está en el PATH: las pruebas de carga quedarán en QUEUED. Lo instala explorer-setup.sh.');
  } else if (facts.hasK6 === true) {
    add('ok', 'k6', 'en el PATH.');
  }

  if (facts.browsersInstalled === false) {
    add('fallo', 'navegadores', env.PLAYWRIGHT_BROWSERS_PATH
      ? 'no hay motores de Playwright en ' + env.PLAYWRIGHT_BROWSERS_PATH + '. Reinstala los tres con el CLI del repo.'
      : 'PLAYWRIGHT_BROWSERS_PATH sin definir. La unidad systemd la pone; si corres esto a mano, pásala.');
  } else if (facts.browsersInstalled === true) {
    add('ok', 'navegadores', 'motores de Playwright presentes.');
  }

  // --- Comparación visual por píxeles ---
  if (facts.hasPixelmatch === false) {
    add('aviso', 'comparación visual', 'faltan pixelmatch/pngjs: la regresión visual cae a comparación por ' +
      'hash exacto, con falsos positivos. Se arregla con npm ci.');
  } else if (facts.hasPixelmatch === true) {
    add('ok', 'comparación visual', 'pixelmatch y pngjs disponibles.');
  }

  // --- IA (opcional) ---
  if (!env.AUTOQA_ANTHROPIC_API_KEY && !env.AUTOQA_OPENAI_API_KEY) {
    add('aviso', 'IA', 'sin API key: la generación y las auditorías UX degradan al proveedor por reglas. ' +
      'Es una opción válida, no un error.');
  } else {
    add('ok', 'IA', 'hay al menos una API key.');
  }

  // --- Reintento con reparación ---
  // No encender hasta medir el enmascaramiento (ver docs/ROADMAP.md).
  if ((env.AUTOQA_AUTO_RETRY || '0') === '1') {
    add('aviso', 'AUTOQA_AUTO_RETRY', 'activado globalmente. El roadmap lo deja bloqueado hasta medir que una ' +
      'reparación no ponga en verde un bug real.');
  }

  return findings;
}

function isValidSecretKey(value) {
  const raw = String(value).trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) return true;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return false;
  try { return Buffer.from(raw, 'base64').length === 32; }
  catch { return false; }
}

function summarize(findings) {
  const count = severity => findings.filter(f => f.severity === severity).length;
  return { ok: count('ok'), avisos: count('aviso'), fallos: count('fallo') };
}

function format(findings) {
  const icon = { ok: '  ok  ', aviso: ' aviso', fallo: ' FALLO' };
  const lines = findings.map(f => `[${icon[f.severity]}] ${f.check}: ${f.detail}`);
  const { ok, avisos, fallos } = summarize(findings);
  lines.push('');
  lines.push(`${ok} comprobado(s), ${avisos} aviso(s), ${fallos} fallo(s).`);
  if (fallos) lines.push('Hay fallos: el worker no va a funcionar bien. Corrígelos antes de arrancarlo.');
  else if (avisos) lines.push('Sin fallos. Revisa los avisos: cada uno apaga una parte del producto.');
  else lines.push('Todo en orden.');
  return lines.join('\n');
}

// --- Recolección de hechos (lo único que toca el sistema) -------------------

function gatherFacts() {
  const { existsSync, readdirSync } = require('node:fs');
  const { execFileSync } = require('node:child_process');
  const { resolve } = require('node:path');

  const nodeMajor = Number(process.versions.node.split('.')[0]);

  let hasK6 = false;
  try {
    execFileSync('k6', ['version'], { stdio: 'ignore', timeout: 10000 });
    hasK6 = true;
  } catch { hasK6 = false; }

  let browsersInstalled = false;
  const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
  try {
    browsersInstalled = Boolean(browsersPath) && existsSync(browsersPath)
      && readdirSync(browsersPath).some(name => /^(chromium|firefox|webkit)/.test(name));
  } catch { browsersInstalled = false; }

  let hasPixelmatch = false;
  try {
    const root = resolve(__dirname, '..');
    hasPixelmatch = existsSync(resolve(root, 'node_modules', 'pixelmatch'))
      && existsSync(resolve(root, 'node_modules', 'pngjs'));
  } catch { hasPixelmatch = false; }

  return { env: process.env, nodeMajor, hasK6, browsersInstalled, hasPixelmatch };
}

if (require.main === module) {
  const findings = evaluate(gatherFacts());
  console.log(format(findings));
  process.exit(summarize(findings).fallos > 0 ? 1 : 0);
}

module.exports = { evaluate, format, summarize, isValidSecretKey, MIN_NODE_MAJOR };
