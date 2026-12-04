// Comprobación previa del worker. La evaluación es pura, así que se prueba
// entera sin VPS: se le pasan los "hechos" a mano.
//
// Importa porque esta es la red que debe cazar los fallos de configuración
// ANTES de arrancar el servicio, no a mitad de un trabajo.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { evaluate, format, summarize, isValidSecretKey, MIN_NODE_MAJOR } =
  require('../explorer-preflight.cjs');

const CLAVE_HEX = 'a'.repeat(64);

// Un entorno sano y completo, del que parten los casos negativos.
function sano() {
  return {
    nodeMajor: 22,
    hasK6: true,
    browsersInstalled: true,
    hasPixelmatch: true,
    env: {
      DATABASE_URL: 'postgresql://u:p@host/db?sslmode=require',
      AUTOQA_EXPLORATIONS_BACKEND: 's3',
      AUTOQA_S3_ENDPOINT: 'https://s3.example.com',
      AUTOQA_S3_REGION: 'auto',
      AUTOQA_S3_BUCKET: 'autoqa',
      AUTOQA_S3_ACCESS_KEY: 'ak',
      AUTOQA_S3_SECRET_KEY: 'sk',
      AUTOQA_SECRET_KEY: CLAVE_HEX,
      AUTOQA_ANTHROPIC_API_KEY: 'sk-ant-xxx',
      PLAYWRIGHT_BROWSERS_PATH: '/var/lib/autoqa/playwright-browsers',
    },
  };
}

function buscar(findings, check) {
  return findings.find(f => f.check === check);
}

test('un entorno completo no produce fallos ni avisos', () => {
  const findings = evaluate(sano());
  const { fallos, avisos } = summarize(findings);
  assert.equal(fallos, 0, JSON.stringify(findings.filter(f => f.severity === 'fallo')));
  assert.equal(avisos, 0, JSON.stringify(findings.filter(f => f.severity === 'aviso')));
});

test('sin DATABASE_URL es un fallo', () => {
  const facts = sano();
  delete facts.env.DATABASE_URL;
  const hallazgo = buscar(evaluate(facts), 'DATABASE_URL');
  assert.equal(hallazgo.severity, 'fallo');
});

test('Node anterior al mínimo es un fallo', () => {
  const facts = sano();
  facts.nodeMajor = MIN_NODE_MAJOR - 2;
  assert.equal(buscar(evaluate(facts), 'node').severity, 'fallo');
});

test('backend s3 sin credenciales completas es un fallo que las nombra', () => {
  const facts = sano();
  delete facts.env.AUTOQA_S3_BUCKET;
  delete facts.env.AUTOQA_S3_SECRET_KEY;
  const hallazgo = buscar(evaluate(facts), 'S3');
  assert.equal(hallazgo.severity, 'fallo');
  assert.match(hallazgo.detail, /AUTOQA_S3_BUCKET/);
  assert.match(hallazgo.detail, /AUTOQA_S3_SECRET_KEY/);
});

test('backend local avisa de que la API tiene que estar en la misma máquina', () => {
  const facts = sano();
  facts.env.AUTOQA_EXPLORATIONS_BACKEND = 'local';
  const hallazgo = buscar(evaluate(facts), 'capturas');
  assert.equal(hallazgo.severity, 'aviso');
  assert.match(hallazgo.detail, /misma máquina/);
});

test('el backend por defecto es local, no s3', () => {
  const facts = sano();
  delete facts.env.AUTOQA_EXPLORATIONS_BACKEND;
  assert.ok(buscar(evaluate(facts), 'capturas'), 'debe tratarse como local');
});

test('sin AUTOQA_SECRET_KEY avisa de las sesiones reusables', () => {
  // Sin la clave el worker no revienta: el try/catch de execution-runner lo
  // deja correr SIN sesión, y el escenario falla como si la app estuviera
  // rota. Aviso, no fallo — pero el detalle tiene que decir eso, porque el
  // síntoma que ve el cliente es un falso positivo, no un error de arranque.
  const facts = sano();
  delete facts.env.AUTOQA_SECRET_KEY;
  const hallazgo = buscar(evaluate(facts), 'AUTOQA_SECRET_KEY');
  assert.equal(hallazgo.severity, 'aviso');
  assert.match(hallazgo.detail, /sesión reusable/);
  assert.match(hallazgo.detail, /como si la app estuviera rota/);
  assert.match(hallazgo.detail, /misma clave que usa la API/);
});

test('una AUTOQA_SECRET_KEY con formato inválido es un fallo, no un aviso', () => {
  const facts = sano();
  facts.env.AUTOQA_SECRET_KEY = 'demasiado-corta';
  assert.equal(buscar(evaluate(facts), 'AUTOQA_SECRET_KEY').severity, 'fallo');
});

test('isValidSecretKey acepta los dos formatos que admite la API', () => {
  assert.equal(isValidSecretKey(CLAVE_HEX), true);
  assert.equal(isValidSecretKey(Buffer.alloc(32, 7).toString('base64')), true);
  // 16 bytes en base64: formato correcto pero longitud equivocada.
  assert.equal(isValidSecretKey(Buffer.alloc(16, 7).toString('base64')), false);
  assert.equal(isValidSecretKey('no-es-ni-hex-ni-base64!!'), false);
  assert.equal(isValidSecretKey(''), false);
});

test('sin k6 avisa de que las pruebas de carga se quedan en cola', () => {
  const facts = sano();
  facts.hasK6 = false;
  const hallazgo = buscar(evaluate(facts), 'k6');
  assert.equal(hallazgo.severity, 'aviso');
  assert.match(hallazgo.detail, /QUEUED/);
});

test('sin navegadores de Playwright es un fallo', () => {
  const facts = sano();
  facts.browsersInstalled = false;
  assert.equal(buscar(evaluate(facts), 'navegadores').severity, 'fallo');
});

test('sin pixelmatch avisa de que la comparación visual cae al hash', () => {
  const facts = sano();
  facts.hasPixelmatch = false;
  const hallazgo = buscar(evaluate(facts), 'comparación visual');
  assert.equal(hallazgo.severity, 'aviso');
  assert.match(hallazgo.detail, /hash/);
});

test('sin ninguna API key de IA avisa, pero lo llama opción válida', () => {
  const facts = sano();
  delete facts.env.AUTOQA_ANTHROPIC_API_KEY;
  const hallazgo = buscar(evaluate(facts), 'IA');
  assert.equal(hallazgo.severity, 'aviso');
  assert.match(hallazgo.detail, /no un error/);
});

test('AUTOQA_AUTO_RETRY=1 avisa del bloqueo del roadmap', () => {
  const facts = sano();
  facts.env.AUTOQA_AUTO_RETRY = '1';
  const hallazgo = buscar(evaluate(facts), 'AUTOQA_AUTO_RETRY');
  assert.equal(hallazgo.severity, 'aviso');
  assert.match(hallazgo.detail, /bug real/);
  // Apagado no debe decir nada.
  facts.env.AUTOQA_AUTO_RETRY = '0';
  assert.equal(buscar(evaluate(facts), 'AUTOQA_AUTO_RETRY'), undefined);
});

test('el informe nombra los fallos y dice que bloquean', () => {
  const facts = sano();
  delete facts.env.DATABASE_URL;
  const texto = format(evaluate(facts));
  assert.match(texto, /FALLO/);
  assert.match(texto, /DATABASE_URL/);
  assert.match(texto, /no va a funcionar bien/);
});

test('el informe de un entorno sano dice que todo está en orden', () => {
  assert.match(format(evaluate(sano())), /Todo en orden/);
});

test('ningún hallazgo filtra el valor de un secreto', () => {
  // El informe se pega en un chat o en un ticket; no puede llevar la clave.
  const facts = sano();
  facts.env.AUTOQA_SECRET_KEY = 'b'.repeat(64);
  facts.env.AUTOQA_S3_SECRET_KEY = 'secreto-de-s3-muy-identificable';
  facts.env.DATABASE_URL = 'postgresql://usuario:clave-secreta@host/db';
  const texto = format(evaluate(facts));
  assert.ok(!texto.includes('b'.repeat(64)), 'la clave de cifrado aparece en el informe');
  assert.ok(!texto.includes('secreto-de-s3-muy-identificable'), 'la secret key de S3 aparece');
  assert.ok(!texto.includes('clave-secreta'), 'la contraseña de la base aparece');
});

// --- Guardas sobre el script de setup y la guía ------------------------------
// Estos dos defectos ya estuvieron en el repo y no los caza ninguna otra
// prueba: el VPS no se levanta en CI, así que nadie se enteraría hasta el
// siguiente despliegue a mano.

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const raiz = join(__dirname, '..', '..');
const leer = rel => readFileSync(join(raiz, rel), 'utf8');
const sinComentarios = texto => texto.split(/\r?\n/)
  .filter(line => !line.trimStart().startsWith('#')).join('\n');

test('explorer-setup.sh no vuelve a usar el flag que npm ignora', () => {
  // `npm ci --omit=dev=false` no es "instala también dev": npm lo rechaza como
  // config inválida, lo IGNORA y sigue. Las devDependencies entraban por
  // accidente, y el worker las necesita: el build de apps/explorer es `tsc`.
  // El comentario del script nombra el flag a propósito, de ahí sinComentarios.
  const setup = leer('scripts/explorer-setup.sh');
  assert.ok(!sinComentarios(setup).includes('--omit=dev=false'), 'volvió el --omit=dev=false');
  assert.match(setup, /npm ci --include=dev/);
});

test('ni el setup ni la guía recomiendan abrir los user namespaces del kernel', () => {
  // El worker corre con chromiumSandbox: false y --no-sandbox, así que poner
  // esos sysctl a 0 no habilita nada y debilita el kernel para toda la
  // máquina. Estuvo recomendado en los dos sitios.
  for (const rel of ['scripts/explorer-setup.sh', 'docs/EXPLORER_DEPLOY.md']) {
    const texto = leer(rel);
    assert.ok(!/apparmor_restrict_unprivileged_userns=0'? *>[^=]/.test(texto),
      rel + ' vuelve a escribir el sysctl de apparmor');
    assert.ok(!/unprivileged_userns_clone=1'? *>[^=]/.test(texto),
      rel + ' vuelve a escribir el sysctl de userns_clone');
  }
});

test('la guía del VPS pide AUTOQA_SECRET_KEY y referencia el preflight', () => {
  // Sin la clave, los escenarios con sesión reusable dan falsos positivos.
  const guia = leer('docs/EXPLORER_DEPLOY.md');
  assert.match(guia, /^AUTOQA_SECRET_KEY=/m);
  assert.match(guia, /explorer-preflight\.cjs/);
});

test('el sandbox que describe la guía es el que usa el código', () => {
  const codigo = leer('apps/explorer/src/explorer.ts') + leer('apps/explorer/src/ux-runner.ts');
  assert.ok(!/chromiumSandbox:\s*true/.test(codigo),
    'el worker activó el sandbox: revisar docs/EXPLORER_DEPLOY.md y la sección 9 del setup');
});
