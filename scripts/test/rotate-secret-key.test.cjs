'use strict';
// Pruebas de la rotación de AUTOQA_SECRET_KEY.
//
// Todo lo que decide qué se escribe es puro, así que se prueba sin base de
// datos. Importa más que casi cualquier otra prueba del repo: un error aquí no
// da un fallo visible, deja las credenciales de los clientes ilegibles y sin
// vuelta atrás (docs/DEPLOY.md: no hay flujo de recuperación).

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomBytes } = require('node:crypto');

const {
  parseKey, rotateBlob, planRotation, describeDatabase, parseArgs, encryptWith, decryptWith,
} = require('../rotate-secret-key.cjs');

const VIEJA = parseKey('a'.repeat(64));
const NUEVA = parseKey('b'.repeat(64));
const TERCERA = parseKey('c'.repeat(64));

// --- parseKey: mismos formatos que SecretCipher ------------------------------

test('parseKey acepta 64 hex y 32 bytes en base64, y rechaza el resto', () => {
  assert.equal(parseKey('a'.repeat(64)).length, 32);
  assert.equal(parseKey(randomBytes(32).toString('base64')).length, 32);
  assert.equal(parseKey(randomBytes(16).toString('base64')), null, '16 bytes no son una clave AES-256');
  assert.equal(parseKey('a'.repeat(63)), null);
  assert.equal(parseKey(''), null);
  assert.equal(parseKey(undefined), null);
  assert.equal(parseKey('  ' + 'a'.repeat(64) + '  ').length, 32, 'debe tolerar espacios al pegarla');
});

// --- rotateBlob --------------------------------------------------------------

test('recifra un blob de la clave vieja a la nueva, y el texto se conserva', () => {
  const secreto = 'contraseña-de-prueba-del-cliente';
  const blob = encryptWith(VIEJA, secreto);
  const r = rotateBlob(blob, VIEJA, NUEVA);
  assert.equal(r.action, 'rotar');
  assert.equal(decryptWith(NUEVA, r.cipher), secreto);
  // Y deja de abrirse con la vieja: eso es lo que hace que rotar sirva.
  assert.throws(() => decryptWith(VIEJA, r.cipher));
});

test('no devuelve el texto en claro en ningún campo del veredicto', () => {
  // El veredicto se imprime y se loguea. Si llevara el secreto, rotar la clave
  // sería la operación que filtra todas las contraseñas.
  const secreto = 'SECRETO-IRREPETIBLE-12345';
  const r = rotateBlob(encryptWith(VIEJA, secreto), VIEJA, NUEVA);
  assert.ok(!JSON.stringify(r).includes(secreto), 'el veredicto incluye el texto en claro');
});

test('un blob ya rotado se detecta y se salta: el script es reanudable', () => {
  // Caso real: una corrida anterior murió a mitad. Volver a correrlo no debe
  // cifrar dos veces ni dar el blob por perdido.
  const blob = encryptWith(NUEVA, 'ya-estaba-rotado');
  const r = rotateBlob(blob, VIEJA, NUEVA);
  assert.equal(r.action, 'ya-rotado');
  assert.match(r.detail, /clave nueva/);
  assert.equal(r.cipher, undefined, 'no debe proponer escritura');
});

test('correrlo dos veces seguidas no cifra dos veces', () => {
  const secreto = 'idempotencia';
  const primera = rotateBlob(encryptWith(VIEJA, secreto), VIEJA, NUEVA);
  const segunda = rotateBlob(primera.cipher, VIEJA, NUEVA);
  assert.equal(segunda.action, 'ya-rotado');
  assert.equal(decryptWith(NUEVA, primera.cipher), secreto);
});

test('un blob de una tercera clave perdida se marca ilegible, no se toca', () => {
  const r = rotateBlob(encryptWith(TERCERA, 'de-una-clave-anterior'), VIEJA, NUEVA);
  assert.equal(r.action, 'ilegible');
  assert.equal(r.cipher, undefined);
});

test('un blob corrupto o truncado se marca ilegible sin lanzar', () => {
  for (const basura of ['no-es-base64-ni-nada', 'AAAA', Buffer.alloc(5).toString('base64')]) {
    const r = rotateBlob(basura, VIEJA, NUEVA);
    assert.equal(r.action, 'ilegible', 'con ' + basura);
  }
});

test('un blob manipulado se detecta: el tag GCM lo caza', () => {
  const blob = encryptWith(VIEJA, 'integridad');
  const bytes = Buffer.from(blob, 'base64');
  bytes[bytes.length - 1] ^= 0xff;
  assert.equal(rotateBlob(bytes.toString('base64'), VIEJA, NUEVA).action, 'ilegible');
});

test('null, undefined y cadena vacía no son trabajo ni problema', () => {
  for (const vacio of [null, undefined, '']) {
    const r = rotateBlob(vacio, VIEJA, NUEVA);
    assert.equal(r.action, 'ya-rotado');
    assert.equal(r.detail, 'vacío');
  }
});

test('conserva un blob con JSON grande y acentos (el storageState real)', () => {
  const sesion = JSON.stringify({
    cookies: Array.from({ length: 40 }, (_, i) => ({ name: 'c' + i, value: 'áé' + 'x'.repeat(200) })),
    origins: [{ origin: 'https://ejemplo.com', localStorage: [{ name: 'ñ', value: '€' }] }],
  });
  const r = rotateBlob(encryptWith(VIEJA, sesion), VIEJA, NUEVA);
  assert.equal(r.action, 'rotar');
  assert.deepEqual(JSON.parse(decryptWith(NUEVA, r.cipher)), JSON.parse(sesion));
});

test('dos cifrados del mismo texto dan blobs distintos (IV aleatorio)', () => {
  const a = encryptWith(NUEVA, 'mismo');
  const b = encryptWith(NUEVA, 'mismo');
  assert.notEqual(a, b, 'reusar el IV con GCM rompe la confidencialidad');
});

// --- planRotation ------------------------------------------------------------

test('planifica los dos campos de cada entorno por separado', () => {
  const rows = [
    { id: 'e1', credentialCipher: encryptWith(VIEJA, 'clave1'), storageStateCipher: encryptWith(VIEJA, 'sesion1') },
    { id: 'e2', credentialCipher: encryptWith(VIEJA, 'clave2'), storageStateCipher: null },
    { id: 'e3', credentialCipher: null, storageStateCipher: encryptWith(NUEVA, 'ya-rotada') },
  ];
  const { updates, totals, problemas } = planRotation(rows, VIEJA, NUEVA);
  assert.equal(totals.rotar, 3);
  assert.equal(totals.yaRotados, 1);
  assert.equal(totals.ilegibles, 0);
  assert.deepEqual(problemas, []);
  // e3 no tiene nada que escribir: no debe aparecer en las actualizaciones.
  assert.deepEqual(updates.map(u => u.id), ['e1', 'e2']);
  assert.deepEqual(Object.keys(updates[0].data).sort(), ['credentialCipher', 'storageStateCipher']);
  assert.deepEqual(Object.keys(updates[1].data), ['credentialCipher']);
});

test('un campo ilegible no impide rotar el otro campo del mismo entorno', () => {
  // Si una sesión vieja no abre, la contraseña de ese entorno sí debe rotarse:
  // dejar las dos sin rotar por una sería perder datos recuperables.
  const rows = [{
    id: 'e1',
    credentialCipher: encryptWith(VIEJA, 'recuperable'),
    storageStateCipher: encryptWith(TERCERA, 'perdida'),
  }];
  const { updates, totals, problemas } = planRotation(rows, VIEJA, NUEVA);
  assert.equal(totals.rotar, 1);
  assert.equal(totals.ilegibles, 1);
  assert.deepEqual(Object.keys(updates[0].data), ['credentialCipher']);
  assert.equal(problemas[0].field, 'storageStateCipher');
  assert.equal(problemas[0].id, 'e1');
});

test('el plan no propone escritura cuando no hay nada que rotar', () => {
  const rows = [{ id: 'e1', credentialCipher: null, storageStateCipher: null }];
  const { updates, totals } = planRotation(rows, VIEJA, NUEVA);
  assert.deepEqual(updates, []);
  assert.equal(totals.rotar, 0);
});

test('el plan sobre cero filas no revienta', () => {
  const { updates, totals } = planRotation([], VIEJA, NUEVA);
  assert.deepEqual(updates, []);
  assert.equal(totals.filas, 0);
});

test('ningún texto en claro aparece en el plan completo', () => {
  const rows = [{
    id: 'e1',
    credentialCipher: encryptWith(VIEJA, 'PASSWORD-DEL-CLIENTE-XYZ'),
    storageStateCipher: encryptWith(VIEJA, 'TOKEN-DE-SESION-ABC'),
  }];
  const plan = JSON.stringify(planRotation(rows, VIEJA, NUEVA));
  assert.ok(!plan.includes('PASSWORD-DEL-CLIENTE-XYZ'));
  assert.ok(!plan.includes('TOKEN-DE-SESION-ABC'));
});

// --- describeDatabase: nombrar la base sin filtrar credenciales --------------

test('describeDatabase nombra host y base, y nunca la contraseña', () => {
  const texto = describeDatabase('postgresql://usuario:CLAVE-SECRETA@ep-x.aws.neon.tech/neondb?sslmode=require');
  assert.ok(!texto.includes('CLAVE-SECRETA'), 'filtra la contraseña de la base');
  assert.ok(!texto.includes('usuario'), 'filtra el usuario de la base');
  assert.match(texto, /ep-x\.aws\.neon\.tech/);
  assert.match(texto, /neondb/);
});

test('describeDatabase no revienta con una URL rara o ausente', () => {
  assert.match(describeDatabase(undefined), /sin definir/);
  assert.match(describeDatabase('esto no es una url'), /no reconocible/);
});

// --- parseArgs ---------------------------------------------------------------

test('por defecto es un ensayo: nunca escribe sin --apply', () => {
  assert.equal(parseArgs([]).apply, false);
  assert.equal(parseArgs(['--apply']).apply, true);
});

test('parseArgs lee el lote y rechaza argumentos desconocidos', () => {
  assert.equal(parseArgs(['--batch', '10']).batch, 10);
  assert.equal(parseArgs([]).batch, 50);
  // Un lote inválido se rechaza en vez de caer al default en silencio.
  for (const malo of ['0', '-5', 'diez', '', '2.5']) {
    assert.throws(() => parseArgs(['--batch', malo]), /--batch/, 'aceptó --batch ' + malo);
  }
  assert.equal(parseArgs(['--yes']).yes, true);
  // Un typo como --aply no debe pasar por "ensayo" silencioso.
  assert.throws(() => parseArgs(['--aply']), /no reconocido/);
});

// --- Guardas sobre la documentación -----------------------------------------

test('DEPLOY.md ya no dice que el script no existe', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const deploy = readFileSync(join(__dirname, '..', '..', 'docs', 'DEPLOY.md'), 'utf8');
  assert.ok(!/script a[úu]n no existe/i.test(deploy), 'DEPLOY.md sigue diciendo que falta el script');
  assert.match(deploy, /rotate-secret-key\.cjs/);
});
