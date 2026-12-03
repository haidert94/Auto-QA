// Serializadores CSV para los paneles de Reportes. Puros: reciben los
// objetos devueltos por los agregadores y producen un string CSV UTF-8.
//
// Formato RFC 4180: separador ',', comillas dobles para escapar, CRLF entre
// líneas. Los consumidores habituales (Excel, Numbers) esperan BOM UTF-8 al
// principio para detectar caracteres acentuados; el endpoint lo añade.

import type { AutorepairOverview } from './autorepair-overview';
import type { RiskOverview } from './risk-overview';

export const CSV_BOM = '﻿';
const EOL = '\r\n';

function escapeField(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Neutraliza inyección de fórmulas (CSV injection): Excel/Sheets ejecutan
  // una celda que empieza por = + - @ (o tab/CR). Prefijamos apóstrofo para que
  // se trate como texto. Solo a strings del tenant (title/tags/label), nunca a
  // números computados, para no corromper celdas numéricas. Ver OWASP.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function toLine(fields: unknown[]): string {
  return fields.map(escapeField).join(',');
}

export function autorepairToCsv(overview: AutorepairOverview): string {
  const header = ['Escenario', 'Etiquetas', 'Último estado', 'Categoría', 'Confianza', 'Estrategia', 'Intentos', 'Flakiness', 'Score flakiness', 'Pasos afectados'];
  const lines = [toLine(header)];
  for (const row of overview.rows) {
    const diag = row.lastResult.diagnosis;
    const repair = diag?.repair ?? null;
    lines.push(toLine([
      row.title,
      row.tags.join(' '),
      row.lastResult.status ?? '',
      diag?.category ?? '',
      diag ? Math.round(diag.confidence * 100) + '%' : '',
      repair?.strategy ?? '',
      repair?.attempts ?? 0,
      row.flakiness?.state ?? 'ACTIVE',
      row.flakiness ? row.flakiness.score.toFixed(2) : '',
      row.semantic?.affectedSteps?.join(' ') ?? '',
    ]));
  }
  return CSV_BOM + lines.join(EOL) + EOL;
}

export function riskToCsv(overview: RiskOverview): string {
  const header = ['Módulo', 'Escenarios', 'Score', 'Fallos recientes', 'Resultados recientes', 'Tasa fallo %', 'En cuarentena', 'En recuperación', 'Requisitos sin cubrir', 'Causa dominante'];
  const lines = [toLine(header)];
  for (const row of overview.rows) {
    lines.push(toLine([
      row.label,
      row.scenarios,
      row.score.toFixed(2),
      row.recentFailures,
      row.recentResults,
      Math.round(row.failureRate * 100),
      row.quarantined,
      row.recovering,
      row.uncoveredRequirements,
      row.topCategory ?? '',
    ]));
  }
  return CSV_BOM + lines.join(EOL) + EOL;
}
