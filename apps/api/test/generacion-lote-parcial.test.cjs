// El lote parcial: dejar de perder lo que sí se generó.
//
// Hasta ahora la generación era todo o nada. Si faltaba un solo requisito por
// cubrir, el job se marcaba FAILED, `totalCreated` se forzaba a 0 y
// `saveGeneratedBatch` no llegaba a llamarse: los casos que habían salido bien
// vivían en memoria y se perdían. El usuario tenía que regenerarlo todo desde
// cero para volver exactamente al mismo sitio.
//
// Ahora solo se descarta cuando no hay nada que guardar. Las dos decisiones
// que hacen eso posible están aquí, fuera del runner, para poder comprobarlas
// sin base de datos:
//
//   - qué tipos de prueba cuentan como incompletos, y
//   - contra qué conjunto se comprueba si se perdió cobertura.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  incompleteGenerationTypes, expectedCoverageIds,
} = require('../dist/automation/generation-result');

// --- Qué cuenta como tipo incompleto ---------------------------------------

function outcome(type, created, model = 'haiku') {
  return { type, created, model };
}

test('un tipo exigible que no produjo nada está incompleto', () => {
  assert.deepEqual(
    incompleteGenerationTypes(['functional_web', 'manual'],
      [outcome('functional_web', 3), outcome('manual', 0)]),
    ['manual'],
  );
  assert.deepEqual(
    incompleteGenerationTypes(['functional_web'], [outcome('functional_web', 3)]),
    [],
  );
});

test('un tipo sin outcome está incompleto', () => {
  // Que el agente ni siquiera figure en los resultados es peor que producir
  // cero, no mejor.
  assert.deepEqual(incompleteGenerationTypes(['ux'], []), ['ux']);
});

test('un agente al que no le quedaba nada que hacer NO está incompleto', () => {
  // Esta es la pieza que permite el reintento. En la segunda corrida los
  // tipos ya completos no reciben requisitos, el agente devuelve
  // model: 'not-called', y si eso contara como incompleto el reintento
  // fallaría siempre — justo por el trabajo que ya estaba bien hecho.
  assert.deepEqual(
    incompleteGenerationTypes(['functional_web', 'manual'],
      [outcome('functional_web', 0, 'not-called'), outcome('manual', 2)]),
    [],
  );
});

test('la diferencia entre "no se le llamó" y "se le llamó y no dio nada"', () => {
  assert.deepEqual(incompleteGenerationTypes(['ux'], [outcome('ux', 0, 'not-called')]), []);
  assert.deepEqual(incompleteGenerationTypes(['ux'], [outcome('ux', 0, 'haiku')]), ['ux'],
    'si se le pidió y volvió con las manos vacías, eso sí es un hueco');
});

// --- Contra qué se comprueba la cobertura perdida --------------------------

const SCOPED = [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }];

test('los huecos conocidos salen del conjunto esperado', () => {
  // Sin esto, el guard de cobertura perdida del runner volvería a descartar
  // el lote por la puerta de atrás: todo requisito sin prueba contaría como
  // "perdido" y el arreglo no serviría de nada.
  assert.deepEqual(
    [...expectedCoverageIds(SCOPED, [{ id: 'r3' }])].sort(),
    ['r1', 'r2'],
  );
});

test('sin huecos, se espera cubrir todo el alcance', () => {
  assert.deepEqual([...expectedCoverageIds(SCOPED, [])].sort(), ['r1', 'r2', 'r3']);
});

test('si todo quedó sin cubrir, no se espera nada', () => {
  // Y entonces el guard no puede disparar. Quien decide en ese caso es la
  // comprobación de lote vacío del runner, que sí sigue fallando.
  assert.equal(expectedCoverageIds(SCOPED, SCOPED).size, 0);
});

test('un hueco que no está en el alcance no altera lo esperado', () => {
  assert.deepEqual([...expectedCoverageIds(SCOPED, [{ id: 'ajeno' }])].sort(),
    ['r1', 'r2', 'r3']);
});
