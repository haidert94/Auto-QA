'use strict';
// Regresión de un bug visto en producción (journal del VPS, 2026-12-04):
//
//   [explorer] tick falló: Cannot read properties of undefined (reading 'catch')
//       at stopChrome (apps/explorer/dist/explorer/src/audit-runner.js:15:38)
//
// audit-runner hacía `chrome.kill().catch(() => {})`, pero chrome-launcher
// declara `kill(): void`. El TypeError saltaba en el `finally` de runAudit, así
// que SUSTITUÍA al resultado real: toda auditoría Lighthouse terminaba en error
// aunque hubiera ido bien, y el error no decía nada de Lighthouse.
//
// tsc no lo vio porque audit-runner declara su propio tipo para el módulo y lo
// carga con un cast `as unknown as {...}`, de modo que el tipo escrito a mano
// gana sobre el real. Por eso estas comprobaciones miran el .d.ts de verdad: es
// lo único que detecta que el contrato cambió bajo nuestros pies.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const raiz = path.join(__dirname, '..', '..', '..');
const fuente = fs.readFileSync(path.join(raiz, 'apps/explorer/src/audit-runner.ts'), 'utf8');

test('chrome-launcher sigue declarando kill(): void, no una promesa', () => {
  const tipos = fs.readFileSync(
    path.join(raiz, 'node_modules/chrome-launcher/dist/chrome-launcher.d.ts'), 'utf8');
  assert.match(tipos, /kill\(\):\s*void/,
    'chrome-launcher ya no declara kill(): void; revisa stopChrome en audit-runner.');
  assert.doesNotMatch(tipos, /kill\(\):\s*Promise/,
    'si kill() pasa a devolver promesa, el workaround de stopChrome sobra.');
});

test('el tipo local no miente sobre kill()', () => {
  const m = fuente.match(/type LaunchedChrome = \{[^}]*\}/);
  assert.ok(m, 'no encuentro el tipo LaunchedChrome');
  assert.match(m[0], /kill\(\):\s*void/,
    'LaunchedChrome debe declarar kill(): void, igual que chrome-launcher.');
});

test('no se encadena .catch() directamente sobre kill()', () => {
  assert.doesNotMatch(fuente, /\.kill\(\)\s*\.catch/,
    'kill() devuelve undefined: .catch() sobre su resultado lanza TypeError.');
});

test('stopChrome envuelve kill() de forma que tolera void y excepción síncrona', async () => {
  // Reproduce la forma que usa stopChrome y comprueba sus dos casos límite.
  // Lo que importa es que `closing` sea siempre una promesa que se resuelve:
  // runAudit hace `await closing` en el finally.
  function cerrar(lanzado) {
    return (async () => { await lanzado.kill(); })().catch(() => {});
  }

  let matado = false;
  const devuelveVoid = { kill() { matado = true; } };
  const r1 = cerrar(devuelveVoid);
  assert.ok(r1 instanceof Promise, 'debe devolver una promesa aunque kill() no la devuelva');
  await assert.doesNotReject(() => r1);
  assert.ok(matado, 'kill() tiene que haberse llamado de verdad');

  const lanzaSincrono = { kill() { throw new Error('chrome ya no existe'); } };
  await assert.doesNotReject(() => cerrar(lanzaSincrono),
    'un throw síncrono de kill() no debe tumbar la auditoría');

  const devuelvePromesaRota = { kill() { return Promise.reject(new Error('fallo al matar')); } };
  await assert.doesNotReject(() => cerrar(devuelvePromesaRota),
    'si algún día kill() devuelve promesa, un rechazo tampoco debe propagarse');
});
