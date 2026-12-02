'use strict';
// Carga de datasets etiquetados para los experimentos. Un dataset es un JSON
// con { meta, cases }. `cases` es el conjunto que un humano etiquetó a mano.
// El cargador no inventa datos: si falta el archivo, falla con una pista.

const fs = require('node:fs');
const path = require('node:path');

function loadDataset(argvPathOrDefault, defaultRelative) {
  const target = argvPathOrDefault || path.join(__dirname, '..', 'fixtures', defaultRelative);
  if (!fs.existsSync(target)) {
    throw new Error(
      `No existe el dataset: ${target}\n` +
      `Crea uno a partir del seed (…seed.json) y etiqueta los casos a mano. ` +
      `El seed solo sirve para probar el harness, no para sacar conclusiones.`,
    );
  }
  const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
  if (!Array.isArray(raw.cases)) throw new Error(`El dataset ${target} no tiene un arreglo "cases".`);
  return { meta: raw.meta ?? {}, cases: raw.cases, source: target };
}

// Advertencia honesta: con pocos casos las métricas no son concluyentes.
function sampleWarning(n, minimum = 30) {
  if (n >= minimum) return null;
  return `AVISO: solo ${n} casos (< ${minimum}). Resultado NO concluyente; sirve para validar el harness, no para decidir.`;
}

module.exports = { loadDataset, sampleWarning };
