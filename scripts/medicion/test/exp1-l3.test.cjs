'use strict';
// Pruebas del runner de Exp 1 L2/L3.
//
// El runner no se puede probar con la app objetivo (no la tenemos), pero sí
// entero: la clasificación y las métricas son puras, y la orquestación recibe
// sus efectos por parámetro. El arranque de variantes se prueba contra un
// servidor de juguete que esta misma prueba levanta.
//
// Importa porque un error aquí no produce un fallo: produce un número que
// parece válido y decide si el producto "cubre al junior".

const assert = require('node:assert/strict');
const { test } = require('node:test');
const http = require('node:http');
const path = require('node:path');

const {
  classifyFlow, summarize, validateManifest, measure, format, startVariant, stopVariant, responds,
} = require('../exp1-l3.cjs');

// --- classifyFlow ------------------------------------------------------------

const obs = extra => ({ lists: true, lintBlocking: false, good: 'passed', mutant: 'failed', ...extra });

test('L3 es pasar contra la buena y fallar contra la mutante', () => {
  const v = classifyFlow(obs());
  assert.equal(v.rung, 'L3');
  assert.equal(v.falseGreen, false);
});

test('pasar contra las dos es falso verde, y no cuenta como L3', () => {
  // Es el caso más peligroso del experimento: el spec da confianza sin tenerla.
  const v = classifyFlow(obs({ mutant: 'passed' }));
  assert.equal(v.rung, 'L2');
  assert.equal(v.falseGreen, true);
  assert.match(v.reason, /FALSO VERDE/);
});

test('fallar contra la buena se queda en L2 y señala al spec, no a la app', () => {
  const v = classifyFlow(obs({ good: 'failed', mutant: 'failed' }));
  assert.equal(v.rung, 'L2');
  assert.equal(v.falseGreen, false);
  assert.match(v.reason, /el spec está mal, no la app/);
});

test('un spec que no parsea no llega ni a L0, aunque el linter esté limpio', () => {
  assert.equal(classifyFlow(obs({ lists: false })).rung, 'L0-');
});

test('el linter bloqueante corta en L0 aunque el spec corriera', () => {
  assert.equal(classifyFlow(obs({ lintBlocking: true })).rung, 'L0');
});

test('si la buena no se pudo ejecutar, se queda en L1', () => {
  assert.equal(classifyFlow(obs({ good: 'error' })).rung, 'L1');
  assert.equal(classifyFlow(obs({ good: null })).rung, 'L1');
});

test('pasar contra la buena sin poder correr la mutante NO es L3', () => {
  // Sin la mutante no hay evidencia de que el test discrimine. Darlo por L3
  // inflaría la métrica principal con casos no medidos.
  const v = classifyFlow(obs({ mutant: null }));
  assert.equal(v.rung, 'L2');
  assert.equal(v.falseGreen, false);
  assert.match(v.reason, /la mutante no se pudo ejecutar/);
});

// --- summarize ---------------------------------------------------------------

function resultado(id, rung, extra = {}) {
  return { id, rung, falseGreen: false, editedLines: null, ...extra };
}

test('la tasa de L3 se calcula sobre el total de flujos', () => {
  const s = summarize([
    resultado('a', 'L3'), resultado('b', 'L3'), resultado('c', 'L2'), resultado('d', 'L0-'),
  ]);
  assert.equal(s.l3, 2);
  assert.equal(s.l3Rate, 0.5);
});

test('el falso verde se mide sobre los que llegaron a la mutante, no sobre el total', () => {
  // Sobre el total, añadir specs que ni compilan bajaría la tasa de falso
  // verde y haría parecer más seguro un generador peor.
  const s = summarize([
    resultado('a', 'L3'),
    resultado('b', 'L2', { falseGreen: true }),
    resultado('c', 'L0-'), resultado('d', 'L0-'), resultado('e', 'L0-'),
  ]);
  assert.equal(s.falseGreen, 1);
  assert.equal(s.falseGreenDenominator, 2);
  assert.equal(s.falseGreenRate, 0.5);
});

test('L3 sin edición es null mientras nadie etiquete las líneas editadas', () => {
  // No medido no es cero. Reportar 0% sería inventar un dato de L4.
  const s = summarize([resultado('a', 'L3'), resultado('b', 'L3')]);
  assert.equal(s.l3SinEdicion, null);
  assert.equal(s.l3SinEdicionRate, null);
  assert.equal(s.medianaEdiciones, null);
});

test('con líneas editadas distingue L3 de L3 sin edición', () => {
  const s = summarize([
    resultado('a', 'L3', { editedLines: 0 }),
    resultado('b', 'L3', { editedLines: 4 }),
    resultado('c', 'L2', { editedLines: 9 }),
    resultado('d', 'L3', { editedLines: 0 }),
  ]);
  assert.equal(s.l3, 3);
  assert.equal(s.l3SinEdicion, 2);
  assert.equal(s.l3SinEdicionRate, 0.5);
  assert.equal(s.medianaEdiciones, 2);
});

test('avisa cuando hay menos de 30 flujos y calla cuando hay 30', () => {
  assert.match(summarize([resultado('a', 'L3')]).warning, /NO concluyente/);
  const treinta = Array.from({ length: 30 }, (_, i) => resultado('f' + i, 'L3'));
  assert.equal(summarize(treinta).warning, null);
});

test('un conjunto vacío no divide por cero', () => {
  const s = summarize([]);
  assert.equal(s.l3Rate, 0);
  assert.equal(s.falseGreenRate, 0);
});

// --- validateManifest --------------------------------------------------------

const manifiesto = extra => ({
  targetOrigin: 'http://127.0.0.1:4700',
  goodCommand: 'node app.js',
  flows: [{ id: 'login', spec: 'specs/login.spec.ts', mutantCommand: 'node app.js --bug=login' }],
  ...extra,
});

test('un manifiesto completo no produce errores', () => {
  assert.deepEqual(validateManifest(manifiesto()), []);
});

test('un flujo sin mutante se rechaza: sin mutante no hay experimento', () => {
  const m = manifiesto();
  delete m.flows[0].mutantCommand;
  const errores = validateManifest(m);
  assert.equal(errores.length, 1);
  assert.match(errores[0], /mutantCommand/);
});

test('rechaza una mutante en otro origen y explica que el url-guard la bloquearía', () => {
  // generateHarnessedSpec hornea el baseURL y un filtro de hosts. Apuntar la
  // mutante a otro host haría que el spec la bloqueara, y ese fallo se leería
  // como "atrapó el bug": un L3 falso.
  const m = manifiesto();
  m.flows[0].origin = 'http://127.0.0.1:4999';
  const errores = validateManifest(m);
  assert.equal(errores.length, 1);
  assert.match(errores[0], /url-guard/);
  assert.match(errores[0], /una variante a la vez/);
});

test('rechaza ids repetidos, falta de spec y la ausencia de targetOrigin', () => {
  const m = manifiesto({
    flows: [
      { id: 'a', spec: 's.ts', mutantCommand: 'm' },
      { id: 'a', mutantCommand: 'm' },
    ],
  });
  delete m.targetOrigin;
  const errores = validateManifest(m).join(' | ');
  assert.match(errores, /targetOrigin/);
  assert.match(errores, /repetido/);
  assert.match(errores, /falta "spec"/);
});

test('sin flujos no se corre nada', () => {
  assert.match(validateManifest(manifiesto({ flows: [] })).join(' '), /al menos un flujo/);
});

// --- measure (orquestación con efectos falsos) -------------------------------

function ioFalso(guion) {
  const eventos = [];
  let variante = null;
  return {
    eventos,
    io: {
      log: () => {},
      listSpec: async spec => guion[spec].lists !== false,
      lint: async spec => guion[spec].lintBlocking === true,
      async startVariant(command) {
        eventos.push(['start', command]);
        variante = command;
        return { command };
      },
      async stopVariant(handle) {
        eventos.push(['stop', handle.command]);
        variante = null;
      },
      async runSpec(spec) {
        // Clave del experimento: el resultado depende de QUÉ variante está
        // levantada. Si el runner no las alternara, esto lo delataría.
        assert.ok(variante, 'runSpec corrió sin ninguna variante levantada');
        eventos.push(['run', spec, variante]);
        return variante.includes('--bug') ? guion[spec].mutant : guion[spec].good;
      },
    },
  };
}

test('mide el protocolo completo: buena una vez, una mutante por flujo', async () => {
  const guion = {
    'a.spec.ts': { good: 'passed', mutant: 'failed' },
    'b.spec.ts': { good: 'passed', mutant: 'passed' },
    'c.spec.ts': { good: 'failed', mutant: 'failed' },
  };
  const m = {
    targetOrigin: 'http://127.0.0.1:4700',
    goodCommand: 'node app.js',
    flows: [
      { id: 'a', spec: 'a.spec.ts', mutantCommand: 'node app.js --bug=a' },
      { id: 'b', spec: 'b.spec.ts', mutantCommand: 'node app.js --bug=b' },
      { id: 'c', spec: 'c.spec.ts', mutantCommand: 'node app.js --bug=c' },
    ],
  };
  const { eventos, io } = ioFalso(guion);
  const { results, summary } = await measure(m, io);

  assert.equal(results.find(r => r.id === 'a').rung, 'L3');
  assert.equal(results.find(r => r.id === 'b').falseGreen, true);
  assert.equal(results.find(r => r.id === 'c').rung, 'L2');
  assert.equal(summary.l3, 1);

  // La buena se levanta UNA vez para los tres specs.
  assert.equal(eventos.filter(e => e[0] === 'start' && e[1] === 'node app.js').length, 1);
  // 'c' falla contra la buena: su mutante no se levanta, porque no aportaría nada.
  assert.ok(!eventos.some(e => e[0] === 'start' && e[1].includes('--bug=c')),
    'levantó la mutante de un spec que ya falla contra la buena');
  assert.ok(eventos.some(e => e[0] === 'start' && e[1].includes('--bug=a')));
  // Cada variante levantada se para.
  const starts = eventos.filter(e => e[0] === 'start').length;
  const stops = eventos.filter(e => e[0] === 'stop').length;
  assert.equal(starts, stops, 'quedó una variante sin parar');
});

test('un spec que no parsea no levanta ninguna variante para él', async () => {
  const guion = { 'roto.spec.ts': { lists: false, good: 'passed', mutant: 'failed' } };
  const m = {
    targetOrigin: 'http://127.0.0.1:4700', goodCommand: 'node app.js',
    flows: [{ id: 'roto', spec: 'roto.spec.ts', mutantCommand: 'node app.js --bug=x' }],
  };
  const { eventos, io } = ioFalso(guion);
  const { results } = await measure(m, io);
  assert.equal(results[0].rung, 'L0-');
  assert.ok(!eventos.some(e => e[0] === 'run'), 'ejecutó un spec que no parsea');
});

test('la variante buena se para aunque un spec reviente a mitad', async () => {
  const m = {
    targetOrigin: 'http://127.0.0.1:4700', goodCommand: 'node app.js',
    flows: [{ id: 'a', spec: 'a.spec.ts', mutantCommand: 'node app.js --bug=a' }],
  };
  const eventos = [];
  const io = {
    log: () => {},
    listSpec: async () => true,
    lint: async () => false,
    startVariant: async command => { eventos.push(['start', command]); return { command }; },
    stopVariant: async h => { eventos.push(['stop', h.command]); },
    runSpec: async () => { throw new Error('el runner de Playwright murió'); },
  };
  await assert.rejects(() => measure(m, io), /el runner de Playwright murió/);
  assert.deepEqual(eventos, [['start', 'node app.js'], ['stop', 'node app.js']]);
});

test('measure rechaza un manifiesto inválido antes de levantar nada', async () => {
  const io = {
    log: () => {}, listSpec: async () => true, lint: async () => false,
    startVariant: async () => { throw new Error('no debería levantar nada'); },
    stopVariant: async () => {}, runSpec: async () => 'passed',
  };
  await assert.rejects(() => measure({ flows: [] }, io), /Manifiesto inválido/);
});

// --- format ------------------------------------------------------------------

test('el informe nombra los falsos verdes y dice que son peores que un L3 bajo', () => {
  const results = [
    { id: 'a', rung: 'L3', falseGreen: false, editedLines: null, mutant: 'm1', reason: 'ok' },
    { id: 'b', rung: 'L2', falseGreen: true, editedLines: null, mutant: 'm2', reason: 'FALSO VERDE: …' },
  ];
  const texto = format({ results, summary: summarize(results) }, { targetOrigin: 'http://x', meta: { app: 'demo' } });
  assert.match(texto, /Falsos verdes/);
  assert.match(texto, /b → mutante m2/);
  assert.match(texto, /es PEOR que un número bajo de L3/);
  assert.match(texto, /propuesta, no un criterio acordado/);
});

test('el informe dice NO MEDIDO cuando falta la edición, en vez de 0%', () => {
  const results = [{ id: 'a', rung: 'L3', falseGreen: false, editedLines: null, mutant: 'm', reason: 'ok' }];
  const texto = format({ results, summary: summarize(results) }, {});
  assert.match(texto, /L3 sin edición: NO MEDIDO/);
});

// --- Arranque real de una variante -------------------------------------------
// Con un servidor de juguete, no con la app objetivo. Lo que se prueba es la
// máquina de esperar y matar, que es donde un error produciría mediciones
// falsas en silencio.

function puertoLibre() {
  return new Promise(resolve => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const servidorDeJuguete = path.join(__dirname, 'fixtures', 'servidor-de-juguete.cjs');

test('startVariant espera a que el origen responda, y stopVariant lo baja', async () => {
  const port = await puertoLibre();
  const origin = `http://127.0.0.1:${port}`;
  // 400 ms de arranque: si startVariant no esperara, el primer spec correría
  // contra una app que todavía no escucha.
  const handle = await startVariant(
    `"${process.execPath}" "${servidorDeJuguete}" ${port} 400`, origin, { timeoutMs: 20000 });
  try {
    assert.equal(await responds(origin), true, 'startVariant volvió antes de que el origen respondiera');
  } finally {
    await stopVariant(handle);
  }
  assert.equal(await responds(origin), false, 'el servidor siguió vivo después de stopVariant');
});

test('startVariant falla con un mensaje útil si la variante muere al arrancar', async () => {
  const port = await puertoLibre();
  await assert.rejects(
    () => startVariant(`"${process.execPath}" -e "console.error('falta la BD'); process.exit(3)"`,
      `http://127.0.0.1:${port}`, { timeoutMs: 20000 }),
    err => {
      assert.match(err.message, /murió al arrancar \(exit 3\)/);
      assert.match(err.message, /falta la BD/);
      return true;
    });
});

test('startVariant no espera para siempre a un origen que nunca contesta', async () => {
  const port = await puertoLibre();
  await assert.rejects(
    () => startVariant(`"${process.execPath}" -e "setTimeout(()=>{}, 60000)"`,
      `http://127.0.0.1:${port}`, { timeoutMs: 1500, pollMs: 100 }),
    /no respondió en http:\/\/127\.0\.0\.1:\d+/);
});

test('startVariant exige un comando: una variante que no se levanta no se mide', async () => {
  await assert.rejects(() => startVariant('', 'http://127.0.0.1:1'), /goodCommand/);
});

test('stopVariant es idempotente y no falla sin handle', async () => {
  await stopVariant(null);
  await stopVariant(undefined);
  const port = await puertoLibre();
  const handle = await startVariant(
    `"${process.execPath}" "${servidorDeJuguete}" ${port} 0`, `http://127.0.0.1:${port}`, { timeoutMs: 20000 });
  await stopVariant(handle);
  await stopVariant(handle);
});

// --- Validación de certificado en la sonda de vida ---------------------------
// CodeQL marcó un `rejectUnauthorized: false` en responds(). Se quitó: ahora un
// error DE CERTIFICADO cuenta como "sí contesta", porque que el handshake
// llegue a rechazar un certificado ya prueba que hay un servidor ahí. Un error
// de conexión sigue siendo "no contesta".

const { isCertificateError } = require('../exp1-l3.cjs');

test('un certificado inválido significa que el origen SÍ contesta', () => {
  for (const code of [
    'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED',
    'ERR_TLS_CERT_ALTNAME_INVALID',
  ]) {
    assert.equal(isCertificateError(code), true, code + ' debería contar como vivo');
  }
});

test('un error de conexión significa que el origen NO contesta', () => {
  // Si estos contaran como vivos, startVariant daría por arrancada una variante
  // muerta y el primer spec fallaría contra nada. Contra la mutante, ese fallo
  // se leería como "atrapó el bug".
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EHOSTUNREACH', 'ETIMEDOUT']) {
    assert.equal(isCertificateError(code), false, code + ' no debería contar como vivo');
  }
  assert.equal(isCertificateError(undefined), false);
  assert.equal(isCertificateError(null), false);
});

test('el script no desactiva la validación de certificados en ningún sitio', () => {
  const { readFileSync } = require('node:fs');
  const fuente = readFileSync(require.resolve('../exp1-l3.cjs'), 'utf8');
  const ejecutable = fuente.split(/\r?\n/)
    .filter(l => !l.trimStart().startsWith('//') && !l.trimStart().startsWith('*')).join('\n');
  assert.ok(!ejecutable.includes('rejectUnauthorized'), 'volvió el rejectUnauthorized');
});
