// Guarda de configuración: toda dependencia declarada con un rango 0.x tiene
// que estar en los `exclude-patterns` de los grupos de .github/dependabot.yml,
// y nadie más.
//
// Por qué existe. Los grupos usan `update-types: [minor, patch]`, que NO
// distingue 0.x de 1.x+. En 0.x un minor es rompiente por semver — por eso
// `^0.14.1` no acepta 0.15.0 — así que sin excluirlas, un cambio rompiente
// viaja dentro del PR semanal "seguro" junto a bumps triviales. Pasó el
// 2026-12-03: class-validator 0.14 -> 0.15 entró en el grupo del PR #3,
// tumbó seis suites de API y bloqueó las otras cinco dependencias del PR,
// que estaban perfectamente bien.
//
// Una lista escrita a mano se pudre: una dependencia 0.x nueva se cuela en el
// grupo sin que nadie lo note, y una que llega a 1.0 se queda excluida para
// siempre sin motivo. Esta prueba es lo que mantiene la lista honesta; sin
// ella el arreglo dura hasta la siguiente dependencia.
//
// No necesita BD, red ni build.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');

const raiz = path.resolve(__dirname, '..', '..');

const MANIFIESTOS = [
  'package.json',
  'apps/api/package.json',
  'apps/web/package.json',
  'apps/explorer/package.json',
];

// Un rango 0.x, con o sin ^ o ~. Las versiones fijadas sin prefijo ('0.1.2')
// también cuentan: Dependabot propone igualmente subirlas.
const RANGO_CERO_EQUIS = /^[\^~]?0\./;

function dependenciasCeroEquis() {
  const encontradas = new Map();
  for (const relativo of MANIFIESTOS) {
    const fichero = path.join(raiz, relativo);
    if (!fs.existsSync(fichero)) continue;
    const pkg = JSON.parse(fs.readFileSync(fichero, 'utf8'));
    for (const campo of ['dependencies', 'devDependencies']) {
      for (const [nombre, rango] of Object.entries(pkg[campo] || {})) {
        if (RANGO_CERO_EQUIS.test(rango)) encontradas.set(nombre, `${relativo} (${rango})`);
      }
    }
  }
  return encontradas;
}

function gruposNpm() {
  const config = YAML.parse(fs.readFileSync(path.join(raiz, '.github/dependabot.yml'), 'utf8'));
  const npm = (config.updates || []).find(u => u['package-ecosystem'] === 'npm');
  assert.ok(npm, 'no hay entrada de npm en dependabot.yml');
  assert.ok(npm.groups, 'la entrada de npm no declara grupos');
  return npm.groups;
}

test('cada grupo de npm excluye todas las dependencias 0.x', () => {
  const ceroEquis = dependenciasCeroEquis();
  assert.ok(ceroEquis.size > 0, 'la heurística no encontró ninguna 0.x; revisa MANIFIESTOS');

  for (const [grupo, definicion] of Object.entries(gruposNpm())) {
    const excluidas = new Set(definicion['exclude-patterns'] || []);
    for (const [nombre, origen] of ceroEquis) {
      assert.ok(
        excluidas.has(nombre),
        `${nombre} es 0.x en ${origen} y el grupo "${grupo}" no la excluye. ` +
        'En 0.x un minor es rompiente: añádela a exclude-patterns para que ' +
        'llegue en su propio PR.',
      );
    }
  }
});

test('ningún grupo excluye una dependencia que ya no es 0.x', () => {
  const ceroEquis = dependenciasCeroEquis();

  for (const [grupo, definicion] of Object.entries(gruposNpm())) {
    for (const nombre of definicion['exclude-patterns'] || []) {
      assert.ok(
        ceroEquis.has(nombre),
        `el grupo "${grupo}" excluye ${nombre}, que ya no está declarada como 0.x. ` +
        'Si llegó a 1.0 o se retiró, quítala de exclude-patterns: excluirla de ' +
        'más la saca del PR agrupado sin ninguna razón.',
      );
    }
  }
});

test('los grupos siguen usando update-types minor y patch', () => {
  // Si alguien cambia esto, el razonamiento de arriba deja de aplicar y hay
  // que revisar la guarda entera en vez de arrastrarla por inercia.
  for (const [grupo, definicion] of Object.entries(gruposNpm())) {
    assert.deepEqual(
      [...(definicion['update-types'] || [])].sort(),
      ['minor', 'patch'],
      `el grupo "${grupo}" cambió de update-types; revisa por qué existe esta guarda`,
    );
  }
});
