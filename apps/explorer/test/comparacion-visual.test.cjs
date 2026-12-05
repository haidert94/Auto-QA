// La comparación visual, ejecutada de verdad.
//
// Hasta ahora pixelmatch no se ejecutaba en ninguna prueba del proyecto. La
// única que lo nombraba, `visual-diff-hook.test.cjs`, comprueba que el spec
// generado contiene el texto `import('pixelmatch')` — y lo dice en su propia
// cabecera. Eso basta para saber que el hook se emite; no dice nada sobre si
// la comparación distingue un cambio real del ruido de render.
//
// La diferencia importa porque hay un número decidiendo por nosotros:
// VISUAL_MAX_DIFF_RATIO (0.01 por defecto). Por debajo, un cambio visual se
// archiva como 'unchanged' y nadie lo mira. Ese 0.01 nunca tuvo una prueba
// detrás, así que al subir pixelmatch de mayor no había forma de saber si
// seguía significando lo mismo. Las notas de la v8 avisan de ello: cambian la
// métrica de color de YIQ a OKLab/HyAB y «los conteos de diferencias van a
// cambiar; si tus pruebas dependen de un umbral afinado, revísalo».
//
// Estas pruebas construyen PNG reales, los pasan por el mismo camino que el
// spec generado (codificar, releer, pixelmatch con las mismas opciones) y
// comprueban de qué lado del umbral cae cada caso. No fijan los conteos
// exactos de pixelmatch, que son suyos y pueden cambiar entre versiones: fijan
// lo que el proyecto necesita que sea cierto con cualquier métrica razonable.

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { before, test } = require('node:test');
const { PNG } = require('pngjs');

const {
  VISUAL_MAX_DIFF_RATIO, visualChangeExceedsTolerance,
} = require('../dist/explorer/src/execution-runner');

// Las mismas que hornea el spec generado. Si allí cambian y aquí no, la
// última prueba de este fichero lo canta.
const OPCIONES = { threshold: 0.1 };

const ANCHO = 200;
const ALTO = 150;
const TOTAL = ANCHO * ALTO;

let pixelmatch;
before(async () => {
  // pixelmatch es ESM puro desde la v6, igual que en el spec generado.
  const mod = await import('pixelmatch');
  pixelmatch = mod.default ?? mod;
});

function lienzo(r = 255, g = 255, b = 255) {
  const png = new PNG({ width: ANCHO, height: ALTO });
  for (let i = 0; i < TOTAL; i++) {
    png.data[i * 4] = r;
    png.data[i * 4 + 1] = g;
    png.data[i * 4 + 2] = b;
    png.data[i * 4 + 3] = 255;
  }
  return png;
}

function pintarPixel(png, indice, [r, g, b]) {
  png.data[indice * 4] = r;
  png.data[indice * 4 + 1] = g;
  png.data[indice * 4 + 2] = b;
}

/**
 * El mismo camino que el afterEach del spec generado: los dos lados llegan
 * como ficheros PNG, se releen con pngjs y se comparan con pixelmatch. Se
 * hace el viaje completo a bytes a propósito; comparar los búferes en memoria
 * se saltaría la codificación, que es por donde pasa el caso real.
 */
function comparar(antes, despues) {
  const a = PNG.sync.read(PNG.sync.write(antes));
  const b = PNG.sync.read(PNG.sync.write(despues));
  const diff = new PNG({ width: a.width, height: a.height });
  const diffPixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, OPCIONES);
  return { diffPixels, diffRatio: diffPixels / TOTAL };
}

test('dos capturas idénticas no producen ninguna diferencia', () => {
  const { diffPixels, diffRatio } = comparar(lienzo(), lienzo());
  assert.equal(diffPixels, 0);
  assert.equal(visualChangeExceedsTolerance(diffRatio), false);
});

test('un bloque sólido del 4% de la pantalla es un cambio', () => {
  // 1200 píxeles de 30000. Cualquier métrica de color sensata cuenta los
  // 1200: es negro sobre blanco, no un matiz.
  const despues = lienzo();
  let pintados = 0;
  for (let y = 10; y < 30; y++) {
    for (let x = 20; x < 80; x++) { pintarPixel(despues, y * ANCHO + x, [0, 0, 0]); pintados++; }
  }
  assert.equal(pintados, 1200);

  const { diffPixels, diffRatio } = comparar(lienzo(), despues);
  assert.equal(visualChangeExceedsTolerance(diffRatio), true,
    `un 4% de la pantalla en negro tiene que salir como cambio; salió ratio ${diffRatio}`);
  // Horquilla amplia a propósito: no fija el conteo de pixelmatch, solo
  // descarta que la métrica se haya vuelto loca en cualquier dirección.
  assert.ok(diffPixels >= 1000 && diffPixels <= 1400,
    `se esperaban ~1200 píxeles distintos y salieron ${diffPixels}`);
});

test('ruido disperso por debajo del umbral NO es un cambio', () => {
  // 150 píxeles de 30000 = 0.5%. Negros sobre blanco, así que pixelmatch los
  // cuenta sin dudar: lo que se comprueba aquí no es su sensibilidad, es que
  // el umbral de ratio los archiva como ruido. Es el caso que justifica que
  // VISUAL_MAX_DIFF_RATIO exista.
  const despues = lienzo();
  for (let i = 0; i < 150; i++) pintarPixel(despues, i * 177, [0, 0, 0]);

  const { diffPixels, diffRatio } = comparar(lienzo(), despues);
  assert.ok(diffPixels > 0, 'si pixelmatch no ve estos píxeles, esta prueba no prueba nada');
  assert.ok(diffRatio < VISUAL_MAX_DIFF_RATIO);
  assert.equal(visualChangeExceedsTolerance(diffRatio), false,
    `0.5% de la pantalla tenía que quedar por debajo del umbral; salió ratio ${diffRatio}`);
});

test('justo en el umbral todavía no es un cambio, y un píxel más sí', () => {
  // La comparación es `>`, no `>=`. Lo fija una prueba porque es la clase de
  // detalle que alguien cambia «limpiando» y nadie nota.
  const justo = TOTAL * VISUAL_MAX_DIFF_RATIO;
  assert.equal(justo, 300, 'si el umbral por defecto cambia, esta prueba hay que releerla, no ajustarla');
  assert.equal(visualChangeExceedsTolerance(justo / TOTAL), false);
  assert.equal(visualChangeExceedsTolerance((justo + 1) / TOTAL), true);
});

test('sin comparación por píxeles, cualquier diferencia cuenta como cambio', () => {
  // Es el caso del worker sin pixelmatch o sin baseline: se cae a comparar
  // hashes y ahí no hay forma de descartar ruido.
  assert.equal(visualChangeExceedsTolerance(null), true);
});

test('el spec generado usa las mismas opciones que esta prueba', () => {
  // Sin esto, la prueba podría estar midiendo una configuración que el
  // producto no usa, y seguiría verde.
  const generador = path.join(__dirname, '..', '..', 'api', 'src', 'scenarios', 'playwright-generator.ts');
  const fuente = readFileSync(generador, 'utf8');
  assert.ok(
    fuente.includes('{ threshold: ' + OPCIONES.threshold + ' }'),
    'el hook visual del spec generado ya no usa { threshold: ' + OPCIONES.threshold + '}: actualiza OPCIONES aquí',
  );
});
