// El eje de ejecutabilidad enruta la generación.
//
// El análisis documental ya juzgaba, requisito por requisito, si AutoQA sabe
// ejecutarlo (PR #43). Ese juicio solo se pintaba en Datos: la generación no
// lo leía. Así que a un requisito marcado como inejecutable se le pedía igual
// un caso automatizado al agente, el agente no podía, y como un solo requisito
// sin prueba descarta el lote entero, se llevaba por delante todo lo que sí
// había salido bien. Fue lo que pasó en el lote d4ae2c0a.
//
// Lo que se comprueba aquí es que el juicio llegue a decidir:
//   - UNSUPPORTED no entra en la generación.
//   - MANUAL_ONLY va al agente manual y no al automatizable.
//   - ninguno de los dos cuenta como "sin prueba".

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { runDocumentAgents } = require('../dist/automation/agents');
const {
  requirementExecutability, agentAcceptsRequirement, belongsToManualAgent,
} = require('../dist/automation/executability-routing');

// --- El juicio del requisito a partir de sus fuentes -----------------------

test('gana la fuente más restrictiva, y su motivo', () => {
  // Un requisito puede venir de varios documentos. Basta que UNA fuente
  // nombre una acción que no existe para que el requisito no se pueda
  // automatizar entero, y el motivo útil es el de esa fuente.
  assert.deepEqual(
    requirementExecutability([
      { executability: 'AUTOMATABLE', executabilityReason: 'formulario normal' },
      { executability: 'UNSUPPORTED', executabilityReason: 'hay que abrir el PDF descargado' },
      { executability: 'MANUAL_ONLY', executabilityReason: 'juicio visual' },
    ]),
    { executability: 'UNSUPPORTED', executabilityReason: 'hay que abrir el PDF descargado' },
  );
  assert.deepEqual(
    requirementExecutability([{ executability: 'AUTOMATABLE' }, { executability: 'MANUAL_ONLY', executabilityReason: 'girar el teléfono' }]),
    { executability: 'MANUAL_ONLY', executabilityReason: 'girar el teléfono' },
  );
});

test('sin juicio queda null, y null no es "inejecutable"', () => {
  // Las columnas se añadieron nulables y sin backfill: todo lo analizado
  // antes del eje las tiene vacías. Tratar null como inejecutable dejaría sin
  // generar proyectos enteros en silencio, que es peor que el problema que
  // este módulo viene a resolver.
  assert.deepEqual(requirementExecutability([{ executability: null }, {}]),
    { executability: null, executabilityReason: null });
  assert.deepEqual(requirementExecutability([]), { executability: null, executabilityReason: null });
  assert.equal(agentAcceptsRequirement('functional_web', null), true);
  assert.equal(agentAcceptsRequirement('functional_web', undefined), true);
});

test('el eje solo vincula a los agentes que escriben pasos DSL', () => {
  // El analizador emite su juicio contra el catálogo de verbos, así que habla
  // solo de automatización de navegador. Un monitor de disponibilidad, una
  // auditoría de rendimiento o un análisis de accesibilidad no dependen de
  // esos verbos: un requisito que el navegador no puede *comprobar paso a
  // paso* sigue teniendo una página que responde y que tarda.
  for (const type of ['availability', 'performance', 'ux']) {
    assert.equal(agentAcceptsRequirement(type, 'UNSUPPORTED'), true, type);
    assert.equal(agentAcceptsRequirement(type, 'MANUAL_ONLY'), true, type);
  }
  for (const type of ['functional_web', 'mobile_emulated', 'compatibility', 'manual']) {
    assert.equal(agentAcceptsRequirement(type, 'UNSUPPORTED'), false, type);
  }
  assert.equal(agentAcceptsRequirement('manual', 'MANUAL_ONLY'), true);
  assert.equal(agentAcceptsRequirement('functional_web', 'MANUAL_ONLY'), false);
  assert.equal(agentAcceptsRequirement('mobile_emulated', 'MANUAL_ONLY'), false);
});

// --- El enrutado completo --------------------------------------------------

const PASO_AUTOMATIZABLE = [{ action: 'navigate: /' }, { action: 'expect-text: Inicio' }];
const PASO_MANUAL = [{ action: 'Comprueba el resultado en pantalla.', expected: 'Se ve el total.' }];

function requisito(id, externalKey, title, executability, executabilityReason) {
  return {
    id, externalKey, title, criteria: [{ text: 'Criterio observable de ' + externalKey + '.' }],
    ...(executability ? { executability, executabilityReason: executabilityReason ?? null } : {}),
  };
}

function contexto(requirements, extra) {
  return {
    projectId: 'p1', organizationId: null, runKey: null,
    url: 'https://demo.test', description: 'Tienda demo',
    review: { stories: [] },
    documentTestTypesConfirmed: true,
    requirements,
    ...extra,
  };
}

// Devuelve un caso válido por cada requisito que el prompt mencione, para que
// "no salió caso" solo pueda significar "el requisito no llegó al agente".
function routerComplaciente(llamadas) {
  return { dispatch: async ({ prompt }) => {
    const manual = /una persona pueda ejecutar paso a paso/.test(prompt);
    const ids = [...prompt.matchAll(/^- (\S+)/gm)].map(match => match[1]);
    llamadas.push({ agente: manual ? 'manual' : 'automatizable', ids });
    return { model: 't', text: JSON.stringify({ scenarios: ids.map(id => ({
      title: 'Caso de ' + id, requirementId: id, mode: manual ? 'manual' : 'playwright',
      expectedResult: 'El resultado esperado es observable.',
      steps: manual ? PASO_MANUAL : PASO_AUTOMATIZABLE,
    })) }) };
  } };
}

// Un requisito sin categoria declarada es elegible para el agente
// automatizable Y para el manual, asi que este router complaciente produce
// un caso por cada uno. Lo que importa aqui es QUE requisitos llegaron al
// lote, no cuantas variantes salieron de ellos.
function requisitosDelLote(batch) {
  return [...new Set(batch.map(item => item.data.requirementId))].sort();
}

function idsVistosPor(llamadas, agente) {
  return new Set(llamadas.filter(llamada => llamada.agente === agente).flatMap(llamada => llamada.ids));
}

test('un requisito UNSUPPORTED no entra en la generación y no tumba el lote', async () => {
  const llamadas = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web', 'manual'], contexto([
    requisito('r-auto', 'HU-01', 'Iniciar sesión con credenciales válidas'),
    requisito('r-pdf', 'HU-23', 'Descargar la factura en PDF y comprobar su contenido',
      'UNSUPPORTED', 'requiere abrir un archivo descargado fuera del navegador'),
  ]), { router: routerComplaciente(llamadas), batch });

  assert.ok(!idsVistosPor(llamadas, 'automatizable').has('r-pdf'),
    'al agente automatizable no se le puede pedir lo que el análisis ya dijo que no sabe hacer');
  assert.ok(!idsVistosPor(llamadas, 'manual').has('r-pdf'),
    'UNSUPPORTED tampoco es un caso manual: el análisis no encontró forma de comprobarlo');

  assert.deepEqual(resultado.coverage.missing, [],
    'el inejecutable no es un fallo de generación, y era lo que descartaba el lote entero');
  assert.deepEqual(resultado.coverage.notExecutable.map(item => [item.id, item.reason, item.detail]),
    [['r-pdf', 'unsupported', 'requiere abrir un archivo descargado fuera del navegador']]);
  assert.equal(resultado.coverage.total, 2, 'el total sigue siendo el universo del alcance');

  assert.deepEqual(requisitosDelLote(batch), ['r-auto'],
    'lo que sí se podía generar tenía que sobrevivir');
  assert.ok(!resultado.scopedRequirements.some(item => item.id === 'r-pdf'),
    'si estuviera en el alcance, el runner lo contaría como cobertura perdida y descartaría el lote igual');
});

test('un requisito MANUAL_ONLY va al agente manual, y solo a él', async () => {
  const llamadas = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web', 'manual'], contexto([
    requisito('r-auto', 'HU-01', 'Iniciar sesión con credenciales válidas'),
    requisito('r-giro', 'HU-M03', 'Girar el teléfono y comprobar que el carrito se conserva',
      'MANUAL_ONLY', 'no hay forma de girar el aparato desde el navegador'),
  ]), { router: routerComplaciente(llamadas), batch });

  assert.ok(!idsVistosPor(llamadas, 'automatizable').has('r-giro'),
    'pedirle un caso automatizado a un requisito que ya sabemos que no se puede automatizar es el viaje de ida y vuelta que sobra');
  assert.ok(idsVistosPor(llamadas, 'manual').has('r-giro'), 'el agente manual sí tenía que verlo');

  assert.deepEqual(resultado.coverage.missing, []);
  assert.equal(resultado.coverage.notExecutable, undefined,
    'lo cubrió el agente manual, así que no quedó fuera de nada');
  assert.deepEqual(requisitosDelLote(batch), ['r-auto', 'r-giro']);
});

test('MANUAL_ONLY llega al agente manual aunque el documento lo declare funcional', async () => {
  // La trampa: el documento clasificó HU-M03 como funcional web y el análisis
  // concluyó después que el navegador no puede comprobarlo. Si respetáramos la
  // categoría declarada, el requisito no sería elegible para ningún agente y
  // saldría del alcance con un motivo falso ("el proyecto no genera casos
  // manuales") cuando el proyecto sí los genera.
  const llamadas = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web', 'manual'], contexto(
    [requisito('r-giro', 'HU-M03', 'Girar el teléfono y comprobar el carrito', 'MANUAL_ONLY', 'no se puede girar el aparato')]
      .map(item => ({ ...item, documentVersionIds: ['v1'] })),
    { documentRequirementTypes: { v1: { functional_web: ['HU-M03'], manual: ['HU-OTRA'] } } },
  ), { router: routerComplaciente(llamadas), batch });

  assert.equal(belongsToManualAgent('manual', 'MANUAL_ONLY'), true);
  assert.equal(belongsToManualAgent('functional_web', 'MANUAL_ONLY'), false);
  assert.ok(idsVistosPor(llamadas, 'manual').has('r-giro'));
  assert.deepEqual(resultado.coverage.missing, []);
  assert.deepEqual(requisitosDelLote(batch), ['r-giro']);
});

test('MANUAL_ONLY sin casos manuales seleccionados queda fuera, no roto', async () => {
  // Generar un tipo de prueba que el usuario no pidió sería peor que no
  // generar nada. Pero informar del hueco no puede costar el lote entero.
  const llamadas = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web'], contexto([
    requisito('r-auto', 'HU-01', 'Iniciar sesión con credenciales válidas'),
    requisito('r-giro', 'HU-M03', 'Girar el teléfono', 'MANUAL_ONLY', 'hace falta un aparato físico'),
  ]), { router: routerComplaciente(llamadas), batch });

  assert.ok(!llamadas.some(llamada => llamada.agente === 'manual'), 'no se pidió generación manual');
  assert.deepEqual(resultado.coverage.missing, []);
  assert.deepEqual(resultado.coverage.notExecutable.map(item => [item.id, item.reason]),
    [['r-giro', 'manual-not-available']]);
  assert.deepEqual(requisitosDelLote(batch), ['r-auto']);
});

test('un tipo al que no le queda nada ejecutable deja de ser exigible', async () => {
  // `requiredTypes` es lo que el runner usa para decidir si faltaron casos.
  // Un tipo cuyos requisitos quedaron todos fuera generaría 0 casos por
  // definición, y el lote se descartaría por un tipo que no tenía nada que
  // hacer.
  const llamadas = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web', 'manual'], contexto([
    requisito('r-pdf', 'HU-23', 'Descargar la factura en PDF', 'UNSUPPORTED', 'archivo fuera del navegador'),
  ]), { router: routerComplaciente(llamadas), batch });

  assert.deepEqual(resultado.requiredTypes, []);
  assert.deepEqual(llamadas, [], 'no había nada que pedirle a ningún agente');
  assert.deepEqual(resultado.coverage.missing, []);
  assert.deepEqual(resultado.coverage.notExecutable.map(item => item.id), ['r-pdf']);
});

test('sin el eje la generación se comporta igual que antes', async () => {
  // Regresión del camino de vuelta: todos los proyectos analizados antes de
  // PR #43 tienen el eje vacío.
  const llamadas = [];
  const batch = [];
  const resultado = await runDocumentAgents(['functional_web', 'manual'], contexto([
    requisito('r1', 'HU-01', 'Iniciar sesión'),
    requisito('r2', 'HU-02', 'Añadir al carrito'),
  ]), { router: routerComplaciente(llamadas), batch });

  assert.deepEqual(resultado.requiredTypes, ['functional_web', 'manual']);
  assert.equal(resultado.coverage.notExecutable, undefined);
  assert.deepEqual(resultado.coverage.missing, []);
  assert.deepEqual(requisitosDelLote(batch), ['r1', 'r2']);
});
