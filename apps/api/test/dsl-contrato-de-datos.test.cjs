// El contrato de datos entre la DSL y el generador, verbo por verbo.
//
// La DSL documenta que un paso es `verbo: objetivo | dato` y el asistente
// visual de la web (dsl-step-assistant.tsx) construye exactamente ese string
// para que el QA lo copie. El generador, en cambio, esperaba el dato en un
// campo aparte y solo lo rescataba del string para fill/fill-label. Los otros
// cinco verbos con dato se quedaban el " | dato" pegado al objetivo:
//
//   press: #buscador | Enter    → keyboard.press('#buscador | Enter')
//   select: #pais | ES          → locator('#pais | ES').selectOption('')
//   drag-to: #a | #b            → locator('#a | #b').dragTo(locator(''))
//
// Nada lo cazaba. El linter exige que haya `expect(` y lo había; step-dsl.test
// comprobaba la DSL contra sí misma (parse ↔ build) y los nombres de los
// verbos contra el generador, pero nunca que el generador USE el dato.
//
// Esta prueba cierra ese hueco por el lado que importa: recorre DSL_VERBS y
// exige un caso por cada verbo con dato, así que añadir un verbo nuevo a la
// DSL rompe aquí hasta que alguien demuestre que el generador lo respeta.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { DSL_VERBS, DSL_DATA_VERBS, DSL_REQUIRED_DATA_VERBS, buildDslAction } = require('../dist/scenarios/step-dsl');
const { readAutomationSteps, generateStepLines, generateSharedSteps } = require('../dist/scenarios/playwright-generator');
const { lintPreparedSteps } = require('../dist/scenarios/spec-linter');

// El código emitido sin los comentarios. Se filtran porque la primera línea de
// cada paso es `// Paso 1: <acción original>`, que sí contiene el " | ": buscar
// el separador sin filtrar daría un falso positivo en todos los casos.
function lineasDe(action, { shared = false, data } = {}) {
  const entrada = { ordinal: 1, action };
  if (data !== undefined) entrada.data = data;
  const pasos = readAutomationSteps([entrada]);
  assert.equal(pasos.length, 1, 'el generador no leyó el paso: ' + action);
  return generateStepLines(pasos[0], '  ', shared);
}

function codigoDe(action, opciones) {
  return lineasDe(action, opciones).filter(linea => !linea.trim().startsWith('//')).join('\n');
}

// Un caso por verbo con dato, escrito como lo escribe el asistente visual.
// `espera` es la prueba de que el dato llegó al código: si el generador lo
// descarta o lo deja pegado al objetivo, no aparece.
const CASOS = {
  'fill': { target: '#email', data: 'comprador@example.com', espera: ".locator('#email').fill('comprador@example.com')" },
  'fill-label': { target: 'Correo', data: 'comprador@example.com', espera: ".getByLabel('Correo', { exact: true }).fill('comprador@example.com')" },
  'press': { target: '#buscador', data: 'Enter', espera: ".locator('#buscador').press('Enter')" },
  'select': { target: '#pais', data: 'ES', espera: ".locator('#pais').selectOption('ES')" },
  'select-label': { target: 'País', data: 'España', espera: ".getByLabel('País', { exact: true }).selectOption('España')" },
  'drag-to': { target: '#origen', data: '#destino', espera: ".locator('#origen').dragTo(page.locator('#destino'))" },
  // El dato de upload no se interpola nunca: se parsea contra la whitelist de
  // fixtures y lo que viaja al spec es el kind. Ver upload-fixtures.ts.
  'upload': { target: '#adjunto', data: 'fixture:pdf', espera: "autoqaFixture('pdf')" },
  'open-tab': { target: '#ver-detalle', data: 'detalle', espera: "tabs.set('detalle'" },
  'expect-text': { target: '.confirmacion', data: 'Pedido confirmado', espera: ".toContainText('Pedido confirmado')" },
};

test('la tabla de casos cubre exactamente los verbos con dato de la DSL', () => {
  // Esta es la guardia de verdad: si mañana la DSL gana un verbo con dato y
  // nadie comprueba que el generador lo use, esta prueba falla.
  const deLaDsl = DSL_VERBS.filter(v => v.needsData).map(v => v.verb).sort();
  assert.deepEqual(Object.keys(CASOS).sort(), deLaDsl,
    'añade un caso en CASOS para cada verbo con needsData, o quítalo de DSL_VERBS');
  assert.deepEqual([...DSL_DATA_VERBS].sort(), deLaDsl);
});

for (const [verb, caso] of Object.entries(CASOS)) {
  test(`${verb}: el dato llega al código generado`, () => {
    // buildDslAction es lo que usa el asistente visual, no un string a mano.
    const action = buildDslAction({ verb, target: caso.target, data: caso.data });
    assert.ok(action.includes(' | '), 'el asistente produce la forma con separador: ' + action);

    const codigo = codigoDe(action);
    assert.ok(codigo.includes(caso.espera),
      `el dato no llegó al código.\nacción: ${action}\nesperaba: ${caso.espera}\nsalió:\n${codigo}`);
    assert.ok(!codigo.includes(' | '),
      `el separador de la DSL se quedó dentro del código:\n${codigo}`);
    assert.ok(!codigo.includes('TODO'),
      `el generador no reconoció la acción:\n${codigo}`);
  });

  test(`${verb}: el dato también llega cuando viene en su propio campo`, () => {
    // El otro camino: el agente deja la acción limpia y el dato aparte.
    const codigo = codigoDe(verb + ': ' + caso.target, { data: caso.data });
    assert.ok(codigo.includes(caso.espera), `esperaba ${caso.espera}, salió:\n${codigo}`);
  });
}

test('los pasos compartidos reciben el dato como argumento', () => {
  // La otra mitad del camino: cuando el paso se factoriza a autoqa-steps.ts,
  // la función tiene que declarar el parámetro y la llamada pasarlo. Si solo
  // una de las dos lo hiciera, el spec no compilaría.
  for (const [verb, caso] of Object.entries(CASOS)) {
    const action = buildDslAction({ verb, target: caso.target, data: caso.data });
    const pasos = readAutomationSteps([{ ordinal: 1, action }]);
    const llamada = generateStepLines(pasos[0], '  ', true).filter(l => !l.trim().startsWith('//')).join('\n');
    const compartidos = generateSharedSteps(pasos);
    if (!compartidos.includes('export async function')) {
      // upload y press-con-dato se emiten siempre inline: su dato se valida
      // con el valor literal (fixture y tecla), imposible dentro de una
      // función que lo recibe como parámetro.
      assert.ok(llamada.includes(caso.espera), verb + ' inline: ' + llamada);
      continue;
    }
    assert.match(compartidos, /export async function step_[a-z_]+_[a-f0-9]+\(page: Page, data: string\)/,
      verb + ': la función compartida no recibe el dato:\n' + compartidos);
    assert.match(llamada, new RegExp("steps\\.step_[a-z_]+_[a-f0-9]+\\(page, '"),
      verb + ': la llamada no pasa el dato:\n' + llamada);
  }
});

test('expect-text con dato comprueba el texto, no solo que algo se vea', () => {
  // El fallo más silencioso de los seis: con dato o sin él emitía
  // toBeVisible() sobre getByText(objetivo), así que el texto esperado se
  // perdía y la aserción comprobaba menos de lo que el paso pedía.
  const codigo = codigoDe('expect-text: .confirmacion | Pedido confirmado');
  assert.ok(codigo.includes("await expect(page.locator('.confirmacion')).toContainText('Pedido confirmado');"), codigo);
  assert.ok(!codigo.includes('toBeVisible'), 'no debe degradar a toBeVisible cuando hay texto esperado');
});

test('las dos formas sin dato siguen generando lo de antes', () => {
  // press y expect-text son los únicos con dato opcional. Sus formas cortas
  // son las que emite el agente y las que hay guardadas, así que no pueden
  // cambiar de significado.
  assert.ok(codigoDe('press: Enter').includes("await page.keyboard.press('Enter');"));
  assert.ok(codigoDe('expect-text: Pedido confirmado')
    .includes("await expect(page.getByText('Pedido confirmado')).toBeVisible();"));
});

test('una tecla que no reconocemos se queda en TODO, no en una llamada que falla', () => {
  // Aquí sí se miran los comentarios: el TODO ES un comentario, que es el
  // punto — queda a la vista en el spec en vez de fallar en ejecución.
  const todo = lineasDe('press: #buscador | Teclado completo').join('\n');
  assert.ok(todo.includes('TODO: press requiere una tecla válida'), todo);
  assert.ok(!todo.includes('.press('), 'no debe emitir press con una tecla inventada:\n' + todo);
});

test('el linter bloquea un objetivo que se quedó con el separador', () => {
  // Red de seguridad en producción, no solo en pruebas: si una ruta futura
  // vuelve a dejar el " | " dentro del objetivo, el spec no se guarda.
  const issues = lintPreparedSteps([
    { ordinal: 1, action: 'select: #pais | ES' },
    { ordinal: 2, action: 'expect-visible: .ok' },
  ]);
  const issue = issues.find(i => i.code === 'data-separator-in-target');
  assert.ok(issue, 'esperaba data-separator-in-target, salió: ' + JSON.stringify(issues));
  assert.equal(issue.severity, 'error');
  assert.match(issue.message, /paso 1/);
});

test('un objetivo con " | " en un verbo sin dato no se toca', () => {
  // click-text no lleva dato, así que un " | " en el objetivo es texto
  // visible de la página, no un separador. Ni el generador lo parte ni el
  // linter se queja.
  const codigo = codigoDe('click-text: Aceptar | Rechazar');
  assert.ok(codigo.includes("getByText('Aceptar | Rechazar', { exact: true }).click()"), codigo);
  assert.equal(lintPreparedSteps([
    { ordinal: 1, action: 'click-text: Aceptar | Rechazar' },
    { ordinal: 2, action: 'expect-visible: .ok' },
  ]).filter(i => i.code === 'data-separator-in-target').length, 0);
});

test('los verbos que exigen dato son los que no tienen forma válida sin él', () => {
  assert.deepEqual([...DSL_REQUIRED_DATA_VERBS].sort(),
    ['drag-to', 'fill', 'fill-label', 'open-tab', 'select', 'select-label', 'upload']);
});
