// El segundo eje del análisis documental: si AutoQA sabe EJECUTAR el
// requisito, no si está bien escrito.
//
// Nace de un fallo real (04/12/2026): HU-M03 "quiero poder girar el
// dispositivo sin perder mis datos" pasó el análisis como verificable —no
// admite más de una interpretación, no deja roles sin definir, no depende de
// nada no declarado—, el proyecto marcó PREPARACIÓN 100/100, y el problema
// apareció al generar, cuando ya era tarde: un requisito sin prueba descarta
// el lote entero. No había verbo en el DSL para girar nada, y nadie lo
// comprobó en ningún punto del recorrido.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { readiness } = require('../dist/documents/readiness');
const { AiDocumentAnalyzer } = require('../dist/documents/ai-document-analyzer');
const { DSL_VERBS } = require('../dist/scenarios/step-dsl');

// --- readiness -------------------------------------------------------------

function env() {
  return {
    id: 'env-a', projectId: 'p1', type: 'QA', baseUrl: 'https://app.example.com',
    accessMode: 'PUBLIC', authorizationConfirmed: true, authorizedAt: new Date(), position: 0,
    allowedHosts: ['app.example.com'], allowedPaths: [{ host: 'app.example.com', path: '/' }],
    excludedPaths: [], prohibitedActions: [], testData: null, readOnly: true, createdAt: new Date(),
  };
}

function project() {
  return {
    id: 'p1', name: 'Demo', description: null, status: 'READY',
    authorizationConfirmed: true, authorizedAt: new Date(), ownerLabel: 'QA Lead',
    priorityModules: [], executionSettings: null, revision: 1, ownerId: null, organizationId: null,
    createdAt: new Date(), updatedAt: new Date(), environments: [env()], roles: [],
  };
}

const docs = [{ id: 'doc1', filename: 'spec.pdf', versions: [{ id: 'v1', number: 1,
  uploadedAt: new Date(), processedAt: new Date(), validatedAt: new Date(), hasText: true }] }];

function finding(overrides = {}) {
  return {
    id: 'f1', kind: 'USER_STORY', pendingConfirmation: false, text: 'Requisito ejemplo',
    locator: '/doc.pdf#/requirements/0', documentId: 'doc1', documentFilename: 'spec.pdf',
    versionId: 'v1', versionNumber: 1, requirementId: 'req1', hasCriteria: true,
    ...overrides,
  };
}

// Trazable y completo: este es el escenario que daba 100 antes del cambio.
function conHistoria(story) {
  return readiness(project(), docs, [story,
    { ...finding({ id: 'f-criterion', kind: 'ACCEPTANCE_CRITERION' }), requirementId: story.requirementId }]);
}

test('un requisito sin juicio de ejecutabilidad no mueve el puntaje', () => {
  // El histórico y el analizador por reglas dejan la columna en null. Si eso
  // penalizara, cada proyecto existente perdería puntos sin que nada cambie.
  assert.equal(conHistoria(finding()).score, 100);
  assert.equal(conHistoria(finding({ executability: null })).score, 100);
});

test('un requisito que AutoQA no sabe ejecutar impide el 100', () => {
  const ipa = conHistoria(finding({
    executability: 'UNSUPPORTED',
    executabilityReason: 'No hay forma de cambiar la orientación del dispositivo.',
  }));
  assert.ok(ipa.score < 100, 'con un requisito inejecutable el puntaje no puede ser 100, era ' + ipa.score);
  const signal = ipa.signals.find(s => s.criterion === 'Documentación funcional');
  assert.ok(signal.missing.some(m => /no sabe ejecutar 1 requisito/i.test(m)),
    'el aviso tiene que decir cuántos y qué hacer: ' + JSON.stringify(signal.missing));
  assert.ok(signal.anchors.some(a => a.id === 'f1'),
    'el hallazgo inejecutable necesita ancla, o no se puede llegar a él desde el informe');
});

test('un requisito solo manual no penaliza: un caso manual también es un escenario', () => {
  const ipa = conHistoria(finding({
    executability: 'MANUAL_ONLY',
    executabilityReason: 'Hay que abrir el PDF descargado fuera del navegador.',
  }));
  assert.equal(ipa.score, 100);
  const signal = ipa.signals.find(s => s.criterion === 'Documentación funcional');
  assert.ok(signal.available.some(a => /caso manual: 1/i.test(a)),
    'debe verse cuántos salen como manuales: ' + JSON.stringify(signal.available));
});

test('la ambigüedad y la ejecutabilidad son ejes independientes', () => {
  // Este es el malentendido que originó todo: "verificable" y "ejecutable"
  // se leían como lo mismo. Un requisito puede estar impecable y no tener
  // verbo, y el puntaje tiene que notarlo igual.
  const impecable = conHistoria(finding({ executability: 'UNSUPPORTED' }));
  const ambiguo = conHistoria(finding({ pendingConfirmation: true, executability: 'AUTOMATABLE' }));
  assert.ok(impecable.score < 100 && ambiguo.score < 100);
});

// --- analizador ------------------------------------------------------------

function analizadorCon(respuesta) {
  const visto = {};
  const router = { dispatch: async request => { visto.request = request; return { text: respuesta, usedFallback: false }; } };
  return { analyzer: new AiDocumentAnalyzer(router), visto };
}

const MARKDOWN = 'Como comprador, quiero poder girar el dispositivo sin perder mis datos.';
const EVIDENCIA = { versionId: 'v1', blocks: [], markdown: MARKDOWN, filename: 'spec.md' };
const CONTEXTO = { organizationId: null, projectId: null, runKey: null };

test('el prompt ofrece los verbos reales del DSL, no una copia', () => {
  // Si alguien añade un verbo a step-dsl.ts y el prompt no lo ofrece, el
  // modelo marcará como no soportado algo que sí se puede hacer. Es el mismo
  // fallo que ya costó cinco requisitos: una lista copiada que se quedó atrás.
  const { analyzer, visto } = analizadorCon('{"findings":[]}');
  return analyzer.extract(EVIDENCIA, CONTEXTO).then(() => {
    for (const { verb } of DSL_VERBS) {
      assert.ok(visto.request.systemPrompt.includes(verb),
        'el prompt no ofrece el verbo "' + verb + '", así que el modelo no sabe que existe');
    }
  });
});

test('el juicio se lee y se guarda con su motivo', async () => {
  const { analyzer } = analizadorCon(JSON.stringify({ findings: [{
    kind: 'USER_STORY', text: MARKDOWN, key: 'HU-M03',
    pendingConfirmation: false,
    executability: 'unsupported',
    executabilityReason: 'No hay verbo para girar el dispositivo.',
  }] }));
  const [hallazgo] = await analyzer.extract(EVIDENCIA, CONTEXTO);
  assert.equal(hallazgo.pendingConfirmation, false, 'el texto se entiende: ese eje no se toca');
  assert.equal(hallazgo.executability, 'UNSUPPORTED', 'el valor se normaliza a mayúsculas');
  assert.match(hallazgo.executabilityReason, /girar el dispositivo/);
});

test('un valor inventado se descarta en vez de adivinarse', async () => {
  const { analyzer } = analizadorCon(JSON.stringify({ findings: [{
    kind: 'USER_STORY', text: MARKDOWN, pendingConfirmation: false, executability: 'QUIZAS',
  }] }));
  const [hallazgo] = await analyzer.extract(EVIDENCIA, CONTEXTO);
  assert.equal(hallazgo.executability, undefined,
    'sin juicio válido se deja null, que es honesto; elegir por el modelo no lo es');
});

test('AUTOMATABLE no arrastra motivo', async () => {
  const { analyzer } = analizadorCon(JSON.stringify({ findings: [{
    kind: 'USER_STORY', text: MARKDOWN, pendingConfirmation: false,
    executability: 'AUTOMATABLE', executabilityReason: 'sobra',
  }] }));
  const [hallazgo] = await analyzer.extract(EVIDENCIA, CONTEXTO);
  assert.equal(hallazgo.executability, 'AUTOMATABLE');
  assert.equal(hallazgo.executabilityReason, undefined);
});

test('el eje solo aplica a historias y requisitos', async () => {
  // Un rol o un criterio de aceptación no se "ejecutan": pedirles el juicio
  // sería ruido, y guardarlo haría que los contadores dejaran de cuadrar.
  const { analyzer } = analizadorCon(JSON.stringify({ findings: [{
    kind: 'ACCEPTANCE_CRITERION', text: MARKDOWN, pendingConfirmation: false, executability: 'UNSUPPORTED',
  }] }));
  const [hallazgo] = await analyzer.extract(EVIDENCIA, CONTEXTO);
  assert.equal(hallazgo.executability, undefined);
});
