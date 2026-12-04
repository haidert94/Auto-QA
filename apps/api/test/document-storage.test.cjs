// Backend S3 de documentos. No toca red: se inyecta un S3Client falso, igual
// que en screenshot-storage.test.cjs.
//
// Lo que más importa aquí es que un documento y una captura con la MISMA
// clave de 32 hex no apunten al mismo objeto: los dos espacios comparten
// formato de clave y pueden compartir bucket.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Readable } = require('node:stream');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const {
  DOCUMENT_NAMESPACE, LocalDocumentStorage, S3DocumentStorage,
  createDocumentStorage, isDocumentsS3Enabled, resolveDocumentObjectKey,
} = require('../dist/documents/document-storage');
const { resolveObjectKey } = require('../dist/exploration/s3-config');

const { NoSuchKey, NotFound, S3ServiceException } = require('@aws-sdk/client-s3');

const CLAVE = 'a'.repeat(32);
const config = { bucket: 'autoqa', prefix: 'prod/' };

function withEnv(values, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return fn(); }
  finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function makeClient(behavior) {
  return {
    sent: [],
    async send(command) {
      this.sent.push(command);
      return behavior(command);
    },
  };
}

function nombre(command) {
  return command.constructor.name;
}

function asBody(buffer) {
  const stream = Readable.from([buffer]);
  stream.transformToByteArray = async () => new Uint8Array(buffer);
  return stream;
}

function notFound() {
  return new NotFound({ $metadata: { httpStatusCode: 404 }, message: 'no está' });
}

test('el backend se elige con AUTOQA_DOCUMENTS_BACKEND, local por defecto', () => {
  assert.equal(withEnv({ AUTOQA_DOCUMENTS_BACKEND: undefined }, isDocumentsS3Enabled), false);
  assert.equal(withEnv({ AUTOQA_DOCUMENTS_BACKEND: 'local' }, isDocumentsS3Enabled), false);
  assert.equal(withEnv({ AUTOQA_DOCUMENTS_BACKEND: 's3' }, isDocumentsS3Enabled), true);
  assert.equal(withEnv({ AUTOQA_DOCUMENTS_BACKEND: 'S3' }, isDocumentsS3Enabled), true);
  // Un valor con una errata no debe activar S3 por accidente.
  assert.equal(withEnv({ AUTOQA_DOCUMENTS_BACKEND: 's33' }, isDocumentsS3Enabled), false);
});

test('es independiente del backend de exploraciones', () => {
  const soloCapturas = withEnv(
    { AUTOQA_DOCUMENTS_BACKEND: undefined, AUTOQA_EXPLORATIONS_BACKEND: 's3' }, isDocumentsS3Enabled);
  assert.equal(soloCapturas, false, 'activar S3 para capturas no debe mover los documentos');
});

test('un documento y una captura con la misma clave no comparten objeto', () => {
  const documento = resolveDocumentObjectKey(config, CLAVE);
  const captura = resolveObjectKey(config, CLAVE);
  assert.equal(documento, 'prod/' + DOCUMENT_NAMESPACE + CLAVE);
  assert.equal(captura, 'prod/' + CLAVE);
  assert.notEqual(documento, captura);
});

test('resolveDocumentObjectKey rechaza cualquier clave que no sea 32 hex', () => {
  assert.equal(resolveDocumentObjectKey(config, '../../etc/passwd'), null);
  assert.equal(resolveDocumentObjectKey(config, CLAVE.slice(0, 31)), null);
  assert.equal(resolveDocumentObjectKey(config, CLAVE.toUpperCase()), null);
  assert.equal(resolveDocumentObjectKey(config, ''), null);
});

test('put comprueba que no existe y entonces escribe', async () => {
  const client = makeClient(command => {
    if (nombre(command) === 'HeadObjectCommand') throw notFound();
    return {};
  });
  const storage = new S3DocumentStorage(client, config);
  await storage.put(CLAVE, Buffer.from('contrato'));
  assert.deepEqual(client.sent.map(nombre), ['HeadObjectCommand', 'PutObjectCommand']);
  const put = client.sent[1];
  assert.equal(put.input.Bucket, 'autoqa');
  assert.equal(put.input.Key, 'prod/' + DOCUMENT_NAMESPACE + CLAVE);
  assert.equal(put.input.Body.toString(), 'contrato');
});

test('put se niega a sobrescribir un documento existente', async () => {
  const client = makeClient(() => ({}));
  const storage = new S3DocumentStorage(client, config);
  await assert.rejects(() => storage.put(CLAVE, Buffer.from('otro')), error => {
    assert.equal(error.code, 'EEXIST');
    return true;
  });
  assert.deepEqual(client.sent.map(nombre), ['HeadObjectCommand'], 'no debe llegar a escribir');
});

test('put rechaza una clave inválida sin tocar el cliente', async () => {
  const client = makeClient(() => ({}));
  const storage = new S3DocumentStorage(client, config);
  await assert.rejects(() => storage.put('no-valida', Buffer.from('x')), /Clave de almacenamiento no válida/);
  assert.deepEqual(client.sent, []);
});

test('get devuelve el contenido', async () => {
  const client = makeClient(() => ({ Body: asBody(Buffer.from('memoria técnica')) }));
  const storage = new S3DocumentStorage(client, config);
  assert.equal((await storage.get(CLAVE)).toString(), 'memoria técnica');
  assert.equal(client.sent[0].input.Key, 'prod/' + DOCUMENT_NAMESPACE + CLAVE);
});

test('get lanza si el documento no está, como hace el backend local', async () => {
  const client = makeClient(() => { throw new NoSuchKey({ $metadata: {}, message: 'no está' }); });
  const storage = new S3DocumentStorage(client, config);
  await assert.rejects(() => storage.get(CLAVE));
});

test('remove es idempotente cuando el objeto ya no está', async () => {
  for (const fallo of [notFound(), new S3ServiceException({ name: 'NoSuchKey', $fault: 'client', $metadata: { httpStatusCode: 404 } })]) {
    const client = makeClient(() => { throw fallo; });
    const storage = new S3DocumentStorage(client, config);
    await storage.remove(CLAVE);
  }
});

test('remove propaga un fallo que no sea "no existe"', async () => {
  const client = makeClient(() => {
    throw new S3ServiceException({ name: 'AccessDenied', $fault: 'client', $metadata: { httpStatusCode: 403 } });
  });
  const storage = new S3DocumentStorage(client, config);
  await assert.rejects(() => storage.remove(CLAVE));
});

test('createDocumentStorage da el backend local mientras no se pida S3', () => {
  const storage = withEnv(
    { AUTOQA_DOCUMENTS_BACKEND: undefined, AUTOQA_DOCUMENTS_DIR: undefined },
    createDocumentStorage);
  assert.ok(storage instanceof LocalDocumentStorage);
});

test('el backend local sigue guardando y leyendo igual', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'autoqa-docs-'));
  const storage = withEnv({ AUTOQA_DOCUMENTS_DIR: dir }, () => new LocalDocumentStorage());
  await storage.put(CLAVE, Buffer.from('pliego'));
  assert.equal((await storage.get(CLAVE)).toString(), 'pliego');
  assert.equal((await readFile(join(dir, CLAVE))).toString(), 'pliego');
  // Mismo contrato que el adaptador S3: ni sobrescribe ni falla al borrar dos veces.
  await assert.rejects(() => storage.put(CLAVE, Buffer.from('otro')));
  await storage.remove(CLAVE);
  await storage.remove(CLAVE);
  await assert.rejects(() => storage.get(CLAVE));
});

test('los dos backends rechazan igual una clave con travesía de rutas', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'autoqa-docs-'));
  await writeFile(join(dir, 'secreto.txt'), 'no me leas');
  const local = withEnv({ AUTOQA_DOCUMENTS_DIR: dir }, () => new LocalDocumentStorage());
  const s3 = new S3DocumentStorage(makeClient(() => ({})), config);
  // Rechazo de la promesa, no excepción síncrona: si `get` lanzara de forma
  // síncrona, el `.catch(...)` de documents.service no atraparía nada y los
  // dos backends dejarían de ser intercambiables.
  for (const storage of [local, s3]) {
    await assert.rejects(() => storage.get('../secreto.txt'), /Clave de almacenamiento no válida/);
  }
});
