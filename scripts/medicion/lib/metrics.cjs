'use strict';
// Métricas deterministas para los experimentos de medición de capacidad.
// Sin BD ni red: recibe pares etiqueta/predicción y devuelve números.
// Reutilizado por exp2 (diagnóstico, flakiness) y exp3 (reparación).

/**
 * Matriz de confusión multiclase.
 * @param {Array<{expected:string, predicted:string}>} pairs
 * @param {string[]} labels orden fijo de clases
 * @returns {{labels:string[], matrix:number[][]}} matrix[i][j] = expected=i, predicted=j
 */
function confusionMatrix(pairs, labels) {
  const index = new Map(labels.map((label, i) => [label, i]));
  const matrix = labels.map(() => labels.map(() => 0));
  for (const { expected, predicted } of pairs) {
    const i = index.get(expected);
    const j = index.get(predicted);
    if (i === undefined) throw new Error(`Etiqueta esperada fuera del conjunto: ${expected}`);
    if (j === undefined) throw new Error(`Predicción fuera del conjunto: ${predicted}`);
    matrix[i][j] += 1;
  }
  return { labels, matrix };
}

function round(value, decimals = 3) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Precision/recall/F1 por clase a partir de una matriz de confusión.
 * @returns {Array<{label:string, tp:number, fp:number, fn:number, support:number, precision:number, recall:number, f1:number}>}
 */
function classMetrics({ labels, matrix }) {
  return labels.map((label, i) => {
    const tp = matrix[i][i];
    let fp = 0;
    let fn = 0;
    for (let k = 0; k < labels.length; k++) {
      if (k !== i) {
        fp += matrix[k][i];
        fn += matrix[i][k];
      }
    }
    const support = tp + fn;
    const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
    const recall = support === 0 ? 0 : tp / support;
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    return { label, tp, fp, fn, support, precision: round(precision), recall: round(recall), f1: round(f1) };
  });
}

/** Macro-promedio (media simple sobre clases con soporte > 0). */
function macroAverage(perClass) {
  const withSupport = perClass.filter(c => c.support > 0);
  if (withSupport.length === 0) return { precision: 0, recall: 0, f1: 0, classes: 0 };
  const sum = withSupport.reduce(
    (acc, c) => ({ precision: acc.precision + c.precision, recall: acc.recall + c.recall, f1: acc.f1 + c.f1 }),
    { precision: 0, recall: 0, f1: 0 },
  );
  const n = withSupport.length;
  return { precision: round(sum.precision / n), recall: round(sum.recall / n), f1: round(sum.f1 / n), classes: n };
}

/** Exactitud global = aciertos / total. */
function accuracy({ matrix }) {
  let correct = 0;
  let total = 0;
  for (let i = 0; i < matrix.length; i++) {
    for (let j = 0; j < matrix.length; j++) {
      total += matrix[i][j];
      if (i === j) correct += matrix[i][j];
    }
  }
  return { correct, total, accuracy: total === 0 ? 0 : round(correct / total) };
}

/**
 * Métricas binarias (detección sí/no). Clase positiva = true.
 * @param {Array<{expected:boolean, predicted:boolean}>} pairs
 */
function binaryMetrics(pairs) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  for (const { expected, predicted } of pairs) {
    if (expected && predicted) tp += 1;
    else if (!expected && predicted) fp += 1;
    else if (expected && !predicted) fn += 1;
    else tn += 1;
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const fpr = fp + tn === 0 ? 0 : fp / (fp + tn);
  const total = tp + fp + fn + tn;
  return {
    tp, fp, fn, tn, total,
    precision: round(precision), recall: round(recall), f1: round(f1),
    falsePositiveRate: round(fpr),
    accuracy: total === 0 ? 0 : round((tp + tn) / total),
  };
}

/**
 * Curva de calibración: agrupa por buckets de confianza y mide exactitud real.
 * Un motor bien calibrado tiene exactitud ≈ confianza media en cada bucket.
 * @param {Array<{confidence:number, correct:boolean}>} cases
 */
function calibration(cases, bucketSize = 0.2) {
  const buckets = [];
  for (let lo = 0; lo < 1; lo += bucketSize) {
    const hi = round(lo + bucketSize, 4);
    const inBucket = cases.filter(c => c.confidence >= lo && (hi >= 1 ? c.confidence <= hi : c.confidence < hi));
    const n = inBucket.length;
    const meanConfidence = n === 0 ? 0 : round(inBucket.reduce((s, c) => s + c.confidence, 0) / n);
    const acc = n === 0 ? 0 : round(inBucket.filter(c => c.correct).length / n);
    buckets.push({ range: `${round(lo, 2)}-${round(hi, 2)}`, n, meanConfidence, accuracy: acc, gap: round(Math.abs(meanConfidence - acc)) });
  }
  return buckets;
}

function pct(value) {
  return `${(value * 100).toFixed(1)}%`;
}

module.exports = {
  confusionMatrix, classMetrics, macroAverage, accuracy, binaryMetrics, calibration, round, pct,
};
