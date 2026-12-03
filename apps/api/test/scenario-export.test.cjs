// Exportación de un set de pruebas a PDF y Excel. Sin BD ni red: se le pasan
// escenarios en memoria y se comprueba lo que sale.
//
// Esta suite existe porque scenario-export.ts era el único consumidor de
// pdfkit y NO lo ejercitaba ninguna prueba. Se vio el 2026-12-03 al subir
// pdfkit de 0.15.2 a 0.21.0: seis minors dentro de un 0.x, donde por semver
// un minor puede romper, y el CI habría salido verde igual. Un paquete que
// nadie ejecuta en las pruebas no está verificado por mucho verde que haya
// al lado.
//
// No se compara el PDF byte a byte: eso rompería con cualquier cambio de
// pdfkit sin indicar nada útil. Se extrae el texto con pdfjs-dist, que ya es
// dependencia de apps/api (lo usa document-parser.worker.ts), y se comprueban
// las propiedades que importan: que es un PDF, cuántas páginas tiene y qué
// texto contiene. Lo mismo con el XLSX, que se vuelve a leer con ExcelJS.

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { buildTestSetPdf, buildTestSetXlsx } = require('../dist/scenarios/scenario-export');

const SECRETO = 'Tr0ncoVerde!2026';

// Un escenario con dato sensible y otro con acentos. El primero cubre el
// enmascarado; el segundo cubre que la codificación del texto sobrevive, que
// es lo primero que se rompe al cambiar de versión de pdfkit.
const escenarios = [
  {
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    title: 'Alta de usuario con datos válidos',
    tags: ['humo', 'alta'],
    expectedResult: 'El usuario queda registrado y recibe el correo',
    requirement: { externalKey: 'RF-01', title: 'Registro de usuarios' },
    steps: [
      { ordinal: 1, action: 'Abrir el formulario de alta', data: 'ruta=/registro', expected: 'Se ve el formulario' },
      { ordinal: 2, action: 'Escribir la contraseña', data: SECRETO, expected: 'El campo queda relleno' },
      { ordinal: 3, action: 'Enviar', data: null, expected: 'Mensaje de éxito' },
    ],
  },
  {
    id: '11111111-2222-3333-4444-555555555555',
    title: 'Acentos y eñes: á é í ó ú ñ Ñ ü',
    tags: [],
    expectedResult: null,
    requirement: null,
    steps: [
      { ordinal: 1, action: 'Paso único sin dato ni resultado', data: null, expected: null },
    ],
  },
];

async function textoDelPdf(pdf) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const documento = await getDocument({
    data: Uint8Array.from(pdf), stopAtErrors: true, disableFontFace: true,
    useSystemFonts: false, useWasm: false, verbosity: 0,
  }).promise;
  const partes = [];
  for (let i = 1; i <= documento.numPages; i++) {
    const { items } = await (await documento.getPage(i)).getTextContent();
    for (const item of items) if ('str' in item) partes.push(item.str);
  }
  // Se juntan los fragmentos sin separador y se normalizan los espacios:
  // pdfjs parte una línea en varios items y dónde la parte depende de la
  // versión. Comparar por substring sobre el texto normalizado es estable.
  return { paginas: documento.numPages, texto: partes.join('').replace(/\s+/g, ' ') };
}

test('el PDF sale válido, con portada y una página por escenario', async () => {
  const pdf = await buildTestSetPdf('Proyecto de prueba', escenarios);

  assert.ok(Buffer.isBuffer(pdf), 'debería devolver un Buffer');
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');

  const { paginas } = await textoDelPdf(pdf);
  assert.equal(paginas, 1 + escenarios.length, 'portada + una página por escenario');
});

test('el PDF lleva el proyecto, los títulos y el requisito', async () => {
  const { texto } = await textoDelPdf(await buildTestSetPdf('Proyecto de prueba', escenarios));

  assert.ok(texto.includes('Set de pruebas'), 'falta el encabezado de portada');
  assert.ok(texto.includes('Proyecto de prueba'), 'falta el nombre del proyecto');
  assert.ok(texto.includes('Total escenarios: 2'), 'falta el recuento de escenarios');
  assert.ok(texto.includes('Total pasos: 4'), 'falta el recuento de pasos');
  assert.ok(texto.includes('Alta de usuario con datos válidos'), 'falta el título del escenario 1');
  assert.ok(texto.includes('RF-01'), 'falta la clave del requisito');
  assert.ok(texto.includes('El usuario queda registrado'), 'falta el resultado esperado del caso');
});

test('el PDF conserva acentos y eñes', async () => {
  const { texto } = await textoDelPdf(await buildTestSetPdf('Proyecto de prueba', escenarios));
  assert.ok(texto.includes('á é í ó ú ñ Ñ ü'), 'la codificación del texto se perdió');
});

test('el PDF enmascara el dato sensible y deja pasar el normal', async () => {
  const { texto } = await textoDelPdf(await buildTestSetPdf('Proyecto de prueba', escenarios));

  assert.ok(!texto.includes(SECRETO), 'la contraseña acabó en el PDF');
  assert.ok(texto.includes('•••'), 'falta la marca de dato oculto');
  assert.ok(texto.includes('ruta=/registro'), 'un dato no sensible no debería ocultarse');
});

test('el XLSX sale válido, con las tres hojas y sus filas', async () => {
  const ExcelJS = require('exceljs');
  const xlsx = await buildTestSetXlsx('Proyecto de prueba', escenarios);

  assert.ok(Buffer.isBuffer(xlsx), 'debería devolver un Buffer');
  assert.equal(xlsx.subarray(0, 2).toString('latin1'), 'PK', 'un xlsx es un zip');

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx);
  const hojas = wb.worksheets.map(h => h.name);
  assert.deepEqual(hojas, ['Resumen', 'Escenarios', 'Pasos']);

  // Una fila por escenario y una por paso, más la de cabecera en cada hoja.
  assert.equal(wb.getWorksheet('Escenarios').rowCount, 1 + escenarios.length);
  assert.equal(wb.getWorksheet('Pasos').rowCount, 1 + 4);
});

test('el XLSX enmascara el mismo dato sensible que el PDF', async () => {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await buildTestSetXlsx('Proyecto de prueba', escenarios));

  const celdas = [];
  wb.eachSheet(hoja => hoja.eachRow(fila => fila.eachCell(c => celdas.push(String(c.value ?? '')))));
  const todo = celdas.join('\n');

  assert.ok(!todo.includes(SECRETO), 'la contraseña acabó en el Excel');
  assert.ok(todo.includes('•••'), 'falta la marca de dato oculto');
  assert.ok(todo.includes('ruta=/registro'), 'un dato no sensible no debería ocultarse');
});

test('un set vacío no revienta', async () => {
  const pdf = await buildTestSetPdf('Proyecto sin escenarios', []);
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  const { paginas, texto } = await textoDelPdf(pdf);
  assert.equal(paginas, 1, 'solo la portada');
  assert.ok(texto.includes('Total escenarios: 0'));

  const xlsx = await buildTestSetXlsx('Proyecto sin escenarios', []);
  assert.equal(xlsx.subarray(0, 2).toString('latin1'), 'PK');
});
