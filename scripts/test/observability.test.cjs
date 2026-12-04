// Observabilidad del proceso único (scripts/observability.cjs).
//
// Lo que más importa aquí es la redacción: `AGENTS.md` prohíbe registrar
// credenciales, y un stack de Prisma trae la cadena de conexión entera. Si
// estas pruebas se caen, el riesgo no es un log feo, es un secreto en los
// logs del hosting.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  redact, describe: describeError, logLine,
  isHealthPath, healthPayload, handleHealth, installProcessHandlers,
} = require('../observability.cjs');

test('redact borra las credenciales embebidas en una URL', () => {
  const texto = 'Error: P1001 en postgresql://autoqa:s3cr3t0@ep-winter.neon.tech/neondb?sslmode=require';
  const limpio = redact(texto, {});
  assert.ok(!limpio.includes('s3cr3t0'), 'la contraseña sigue en el texto');
  assert.ok(!limpio.includes('autoqa:'), 'el usuario sigue en el texto');
  assert.ok(limpio.includes('ep-winter.neon.tech'), 'el host se conserva para poder diagnosticar');
  assert.ok(limpio.includes('***:***@'));
});

test('redact sustituye el valor de cada variable secreta', () => {
  const env = { AUTOQA_SECRET_KEY: 'a'.repeat(64), AUTOQA_SMTP_PASS: 'clave-de-correo-larga' };
  const limpio = redact('fallo con ' + env.AUTOQA_SECRET_KEY + ' y ' + env.AUTOQA_SMTP_PASS, env);
  assert.equal(limpio, 'fallo con *** y ***');
});

test('redact no destroza texto por un valor secreto demasiado corto', () => {
  // Un valor de 4 caracteres como "true" aparecería por todas partes.
  const limpio = redact('modo true activado', { AUTOQA_LEGACY_MODE: 'true' });
  assert.equal(limpio, 'modo true activado');
});

test('redact trunca los textos enormes', () => {
  const limpio = redact('x'.repeat(5000), {});
  assert.ok(limpio.length <= 2001, 'longitud ' + limpio.length);
  assert.ok(limpio.endsWith('…'));
});

test('describe conserva el stack pero redactado', () => {
  const env = { DATABASE_URL: 'postgresql://u:p@host/db?sslmode=require' };
  const error = new Error('no conecta a ' + env.DATABASE_URL);
  const texto = describeError(error, env);
  assert.ok(texto.includes('Error: no conecta'), 'se pierde el mensaje');
  assert.ok(texto.includes('observability.test'), 'se pierde el stack');
  assert.ok(!texto.includes('sslmode'), 'la cadena de conexión sigue entera');
});

test('describe aguanta que lancen algo que no es un Error', () => {
  assert.equal(describeError('texto suelto', {}), 'texto suelto');
  assert.equal(describeError(null, {}), '');
});

test('logLine emite una sola línea JSON y omite los campos undefined', () => {
  const linea = logLine('info', 'server-listening', { port: 8080, ausente: undefined },
    new Date('2026-12-03T10:00:00.000Z'));
  assert.ok(!linea.includes('\n'), 'una línea por evento o el log se descuadra');
  const leido = JSON.parse(linea);
  assert.deepEqual(leido, { ts: '2026-12-03T10:00:00.000Z', level: 'info', event: 'server-listening', port: 8080 });
  assert.ok(!('ausente' in leido));
});

test('isHealthPath acepta /healthz con query y rechaza el resto', () => {
  assert.equal(isHealthPath('/healthz'), true);
  assert.equal(isHealthPath('/healthz/'), true);
  assert.equal(isHealthPath('/healthz?from=uptime'), true);
  assert.equal(isHealthPath('/healthzz'), false);
  assert.equal(isHealthPath('/api/projects'), false);
  assert.equal(isHealthPath(undefined), false);
});

test('healthPayload informa del tiempo en marcha', () => {
  const arranque = Date.parse('2026-12-03T10:00:00.000Z');
  const cuerpo = healthPayload(arranque, arranque + 90_000);
  assert.equal(cuerpo.status, 'ok');
  assert.equal(cuerpo.uptimeSeconds, 90);
  assert.equal(cuerpo.startedAt, '2026-12-03T10:00:00.000Z');
});

function fakeRes() {
  return {
    status: null, headers: null, body: undefined, ended: false,
    writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
    end(chunk) { this.body = chunk; this.ended = true; return this; },
  };
}

test('handleHealth responde 200 con JSON válido y sin caché', () => {
  const res = fakeRes();
  const arranque = Date.now() - 5000;
  assert.equal(handleHealth({ url: '/healthz', method: 'GET' }, res, arranque), true);
  assert.equal(res.status, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.match(res.headers['Content-Type'], /application\/json/);
  const cuerpo = JSON.parse(res.body);
  assert.equal(cuerpo.status, 'ok');
  // Content-Length tiene que cuadrar con el cuerpo o el cliente se cuelga.
  assert.equal(res.headers['Content-Length'], String(Buffer.byteLength(res.body)));
});

test('handleHealth atiende HEAD sin cuerpo', () => {
  const res = fakeRes();
  assert.equal(handleHealth({ url: '/healthz', method: 'HEAD' }, res, Date.now()), true);
  assert.equal(res.status, 200);
  assert.equal(res.body, undefined);
});

test('handleHealth no toca ninguna otra ruta ni otros verbos', () => {
  const res = fakeRes();
  assert.equal(handleHealth({ url: '/api/projects', method: 'GET' }, res, Date.now()), false);
  assert.equal(handleHealth({ url: '/healthz', method: 'POST' }, res, Date.now()), false);
  assert.equal(res.ended, false, 'no debe escribir nada si no atiende');
});

test('unhandledRejection se registra y el proceso sigue vivo', () => {
  const eventos = [];
  const salidas = [];
  const { onUnhandledRejection, onUncaughtException } = installProcessHandlers(
    (level, event, fields) => eventos.push({ level, event, fields }),
    (code) => salidas.push(code));
  try {
    onUnhandledRejection(new Error('promesa suelta'));
    assert.equal(eventos.length, 1);
    assert.equal(eventos[0].event, 'unhandled-rejection');
    assert.equal(eventos[0].level, 'error');
    assert.ok(eventos[0].fields.detail.includes('promesa suelta'));
    assert.deepEqual(salidas, [], 'una promesa suelta no debe tirar el sitio');
  } finally {
    process.removeListener('unhandledRejection', onUnhandledRejection);
    process.removeListener('uncaughtException', onUncaughtException);
  }
});

test('uncaughtException se registra y sale con 1 para que el hosting reinicie', () => {
  const eventos = [];
  const salidas = [];
  const { onUnhandledRejection, onUncaughtException } = installProcessHandlers(
    (level, event, fields) => eventos.push({ level, event, fields }),
    (code) => salidas.push(code));
  try {
    onUncaughtException(new Error('estado roto'));
    assert.equal(eventos[0].event, 'uncaught-exception');
    assert.deepEqual(salidas, [1]);
  } finally {
    process.removeListener('unhandledRejection', onUnhandledRejection);
    process.removeListener('uncaughtException', onUncaughtException);
  }
});

test('/healthz funciona sobre HTTP real, con el mismo cableado que server.js', async () => {
  // El `res` falso de arriba no reproduce las manías del ServerResponse real
  // (Content-Length, cuerpo vacío en HEAD, cabeceras ya enviadas). Aquí se
  // monta un servidor de verdad con las dos líneas que usa server.js.
  const http = require('node:http');
  const arranque = Date.now() - 3000;
  let llegoANext = false;
  const server = http.createServer((req, res) => {
    if (handleHealth(req, res, arranque)) return;
    llegoANext = true;
    res.writeHead(404).end('next');
  });
  await new Promise(listo => server.listen(0, '127.0.0.1', listo));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const salud = await fetch(base + '/healthz');
    assert.equal(salud.status, 200);
    assert.equal(salud.headers.get('cache-control'), 'no-store');
    const cuerpo = await salud.json();
    assert.equal(cuerpo.status, 'ok');
    assert.equal(cuerpo.uptimeSeconds, 3);
    assert.equal(llegoANext, false, '/healthz no debe llegar a Next');

    const cabeza = await fetch(base + '/healthz', { method: 'HEAD' });
    assert.equal(cabeza.status, 200);
    assert.equal(await cabeza.text(), '');

    // Control: cualquier otra ruta sí pasa de largo hacia Next.
    const otra = await fetch(base + '/projects');
    assert.equal(otra.status, 404);
    assert.equal(llegoANext, true);
  } finally {
    await new Promise(cerrado => server.close(cerrado));
  }
});

test('server.js requiere el módulo que el paquete de release debe incluir', () => {
  // scripts/observability.cjs se carga en el arranque de server.js. Si alguien
  // lo saca del array `payload` de ci.yml, el despliegue muere con
  // MODULE_NOT_FOUND y esta prueba es el único aviso previo.
  const { readFileSync } = require('node:fs');
  const { resolve } = require('node:path');
  const raiz = resolve(__dirname, '..', '..');
  assert.match(readFileSync(resolve(raiz, 'server.js'), 'utf8'),
    /require\('\.\/scripts\/observability\.cjs'\)/);
  assert.match(readFileSync(resolve(raiz, '.github', 'workflows', 'ci.yml'), 'utf8'),
    /payload=\([\s\S]*scripts\/observability\.cjs/);
});
