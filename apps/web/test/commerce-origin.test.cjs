// Comprobación de origen de los handlers de /api/commerce/members.
//
// POST /claim es el único handler mutante que no pasa por projectProxy: crea
// la cuenta y abre sesión por su cuenta, así que no heredaba la comprobación
// de origen que projectProxy hace para todo lo demás. Sin ella era alcanzable
// desde cualquier sitio web, y la respuesta trae una cookie de sesión.
//
// La prueba levanta el servidor real de Next contra la compilación de
// apps/web y habla con él por HTTP. No necesita API ni base de datos: el 403
// se decide antes de llamar al backend, y cuando la comprobación deja pasar
// la solicitud el backend inexistente responde 502. Esa diferencia entre 403
// y 502 es la que distingue "bloqueado por origen" de "rechazado por
// cualquier otro motivo"; una prueba que solo mirase el 403 pasaría también
// con un handler que rechazara todo.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { after, before, test } = require('node:test');
const { resolve } = require('node:path');

const build = resolve(__dirname, '..', '.next');
if (!existsSync(build)) {
  throw new Error('Falta la compilación de apps/web. Ejecuta `npm --workspace apps/web run build` (test:ci ya lo hace).');
}

const port = Number(process.env.AUTOQA_TEST_WEB_PORT ?? 3180);
const site = 'http://127.0.0.1:' + port;
// Puerto sin nada escuchando: si la comprobación de origen deja pasar la
// solicitud, el fetch al backend falla y el handler responde 502.
const backend = 'http://127.0.0.1:3181/api';

let web;

before(async () => {
  web = spawn(process.execPath, [resolve(__dirname, '..', '..', '..', 'node_modules', 'next', 'dist', 'bin', 'next'),
    'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: resolve(__dirname, '..'), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', AUTOQA_DEPLOYMENT: 'local',
      AUTOQA_ACCOUNT_ORIGIN: site, AUTOQA_INTERNAL_API_URL: backend },
  });
  for (let attempt = 0; attempt < 120 && web.exitCode === null; attempt++) {
    try { await fetch(site, { signal: AbortSignal.timeout(2000) }); return; } catch {}
    await new Promise(wait => setTimeout(wait, 250));
  }
  throw new Error('El servidor de Next no respondió en ' + site);
});

after(() => {
  web?.kill();
});

function post(path, headers) {
  return fetch(site + path, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', ...headers } });
}

test('POST /claim desde otro sitio se rechaza con 403', async () => {
  const response = await post('/api/commerce/members/claim',
    { origin: 'https://atacante.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(response.status, 403);
  assert.match((await response.json()).message, /fuera del origen/);
});

test('POST /claim desde el propio origen atraviesa la comprobación', async () => {
  // 502 y no 403: la solicitud llegó hasta el fetch al backend, que no existe.
  const response = await post('/api/commerce/members/claim', { origin: site, 'sec-fetch-site': 'same-origin' });
  assert.equal(response.status, 502);
});

test('sec-fetch-site cross-site manda aunque el origin coincida', async () => {
  const response = await post('/api/commerce/members/claim', { origin: site, 'sec-fetch-site': 'cross-site' });
  assert.equal(response.status, 403);
});

test('POST /claim sin cabecera origin se rechaza con 403', async () => {
  // Un formulario cross-site sin origin tampoco pasa: la comprobación exige
  // que coincida con AUTOQA_ACCOUNT_ORIGIN y para POST no admite su ausencia.
  const response = await post('/api/commerce/members/claim', {});
  assert.equal(response.status, 403);
});

test('el resto de handlers mutantes sigue protegido por projectProxy', async () => {
  const response = await post('/api/commerce/members/invite',
    { origin: 'https://atacante.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(response.status, 403);
});
