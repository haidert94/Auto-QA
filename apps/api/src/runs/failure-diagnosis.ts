// Clasificador determinista de fallos de TestResult.
// Entrada: payload mínimo del resultado (status, errorMessage, errorCode,
// presencia de evidencia). Salida: diagnóstico con categoría, confianza 0..1,
// señales detectadas y una sugerencia accionable.
//
// Sin IA ni I/O: reglas revisables y versionables en este archivo. El motor
// se identifica con `engine` para poder re-ejecutar runs antiguos cuando las
// reglas cambien sin confundir diagnósticos nuevos con viejos.
//
// El clasificador NO decide cómo reparar; esa decisión vive en el self-healer
// de la Entrega 3 y se alimenta de este diagnóstico.

export type FailureCategory = 'product' | 'test' | 'environment' | 'data' | 'infra' | 'unknown';

export const FAILURE_CATEGORIES: ReadonlyArray<FailureCategory> = [
  'product', 'test', 'environment', 'data', 'infra', 'unknown',
];

export const FAILURE_DIAGNOSIS_ENGINE = 'autoqa-diagnosis@1';

export type FailureDiagnosisInput = {
  status: 'FAILED' | 'BLOCKED' | 'SKIPPED' | 'PASSED';
  errorMessage: string | null;
  errorCode: string | null;
  durationMs: number | null;
  hasTrace: boolean;
  hasScreenshots: boolean;
};

export type FailureDiagnosisSignal = {
  code: string;
  category: FailureCategory;
  weight: number;
  excerpt?: string;
};

export type FailureDiagnosis = {
  category: FailureCategory;
  confidence: number;
  signals: FailureDiagnosisSignal[];
  suggestedAction: string;
  engine: typeof FAILURE_DIAGNOSIS_ENGINE;
};

type Rule = {
  code: string;
  category: FailureCategory;
  weight: number;
  pattern: RegExp;
};

// Reglas ordenadas por especificidad. Cada regla aporta "puntos de evidencia"
// a una categoría; la categoría ganadora se decide por suma, con un factor de
// margen que castiga empates.
const RULES: ReadonlyArray<Rule> = [
  // --- environment: infraestructura, red, TLS, 5xx de arranque ---
  { code: 'dns-unresolved',       category: 'environment', weight: 5, pattern: /net::ERR_NAME_NOT_RESOLVED/i },
  { code: 'connection-refused',   category: 'environment', weight: 5, pattern: /net::ERR_CONNECTION_REFUSED/i },
  { code: 'connection-reset',     category: 'environment', weight: 4, pattern: /net::ERR_CONNECTION_RESET/i },
  { code: 'tls-invalid',          category: 'environment', weight: 5, pattern: /net::ERR_CERT_|SSL_ERROR_|ERR_SSL/i },
  { code: 'http-5xx',             category: 'environment', weight: 4, pattern: /\b50[0-9]\b|Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error/i },
  { code: 'http-401-403',         category: 'environment', weight: 2, pattern: /\b(401|403)\b|Unauthorized|Forbidden/i },
  // --- data: estado del dataset de prueba ---
  { code: 'duplicate-data',       category: 'data', weight: 4, pattern: /duplicate\s+(key|entry)|already\s+exists|ya\s+existe/i },
  { code: 'missing-data',         category: 'data', weight: 3, pattern: /no\s+records|no\s+results|no\s+hay\s+resultados|sin\s+resultados|no\s+se\s+encontr(ó|o|aron)/i },
  { code: 'empty-count',          category: 'data', weight: 2, pattern: /expected\s+to\s+have\s+count\s+[1-9]\d*\s+but\s+got\s+0|received\s+array:\s*\[\s*\]/i },
  // --- test: el caso está mal escrito o desactualizado ---
  { code: 'selector-not-found',   category: 'test', weight: 4, pattern: /(locator\.|waiting\s+for\s+selector|getByRole|getByText|getByLabel)[^]{0,120}?(not\s+found|not\s+visible|did\s+not\s+find|resolved\s+to\s+0)/i },
  { code: 'strict-mode',          category: 'test', weight: 4, pattern: /strict\s+mode\s+violation|resolved\s+to\s+[2-9]\d*\s+elements/i },
  { code: 'page-closed',          category: 'test', weight: 3, pattern: /Target\s+page[^]{0,40}has\s+been\s+closed|page\.goto[^]{0,40}ERR_ABORTED/i },
  { code: 'navigation-404',       category: 'test', weight: 2, pattern: /\b404\b|Not\s+Found/i },
  // --- product: aserción válida que no encaja con lo visible ---
  { code: 'assertion-text',       category: 'product', weight: 4, pattern: /toHaveText|toContainText|toHaveValue/i },
  { code: 'assertion-count',      category: 'product', weight: 3, pattern: /toHaveCount/i },
  { code: 'assertion-url',        category: 'product', weight: 3, pattern: /toHaveURL/i },
  { code: 'assertion-expected',   category: 'product', weight: 2, pattern: /Expected\s+(string|value|pattern|substring):/i },
  // --- infra: worker, navegador, memoria ---
  { code: 'worker-crashed',       category: 'infra', weight: 5, pattern: /worker-crashed|browser\s+has\s+been\s+closed|browserContext\s+has\s+been\s+closed|out\s+of\s+memory|ENOMEM/i },
  { code: 'playwright-exit',      category: 'infra', weight: 3, pattern: /playwright\s+exit\s+(?!0\b)/i },
];

// Timeouts: por sí solos no categorizan. Solo se cuentan como señal cuando no
// hay ninguna otra evidencia; de lo contrario refuerzan la categoría dominante
// sin falsear el reparto.
const TIMEOUT_PATTERNS: ReadonlyArray<RegExp> = [
  /TimeoutError/i,
  /timeout\s+of\s+\d+\s*ms\s+exceeded/i,
  /exceeded\s+while\s+waiting/i,
];

const SUGGESTIONS: Record<FailureCategory, string> = {
  product: 'Reproduce manualmente el paso que falla y abre un bug con la evidencia. El test parece correcto.',
  test: 'Revisa el selector o el paso: el elemento esperado no apareció como estaba descrito.',
  environment: 'Comprueba disponibilidad, DNS, certificado y credenciales del entorno antes de reintentar.',
  data: 'Revisa los datos de prueba: faltan registros o hay colisión con existentes.',
  infra: 'Falló el worker o el navegador. Reintenta el run y revisa los logs del Explorer.',
  unknown: 'Faltan señales para clasificar. Revisa el trace manualmente.',
};

export function diagnoseFailure(input: FailureDiagnosisInput): FailureDiagnosis {
  if (input.status !== 'FAILED' && input.status !== 'BLOCKED') {
    return emptyDiagnosis();
  }

  const haystack = (input.errorMessage ?? '').slice(0, 4000);
  const signals: FailureDiagnosisSignal[] = [];

  // Señales derivadas del errorCode calculado por el runner. Son más fiables
  // que un regex sobre el mensaje porque las emite nuestro propio código.
  switch (input.errorCode) {
    case 'worker-crashed':
      signals.push({ code: 'errorcode-worker-crashed', category: 'infra', weight: 6 });
      break;
    case 'interrupted':
      signals.push({ code: 'errorcode-interrupted', category: 'infra', weight: 4 });
      break;
    case 'no-results':
      signals.push({ code: 'errorcode-no-results', category: 'infra', weight: 3 });
      break;
    default:
      break;
  }

  for (const rule of RULES) {
    const match = haystack.match(rule.pattern);
    if (match) {
      signals.push({
        code: rule.code,
        category: rule.category,
        weight: rule.weight,
        excerpt: match[0].slice(0, 120),
      });
    }
  }

  const hadTimeout = TIMEOUT_PATTERNS.some(pattern => pattern.test(haystack)) || input.errorCode === 'timeout';
  if (hadTimeout && signals.length === 0) {
    signals.push({ code: 'timeout-only', category: 'unknown', weight: 1 });
  }

  // Un BLOCKED sin ninguna evidencia capturada apunta a infra (el worker ni
  // siquiera llegó a escribir trace o screenshots).
  if (input.status === 'BLOCKED' && !input.hasTrace && !input.hasScreenshots) {
    signals.push({ code: 'no-evidence', category: 'infra', weight: 2 });
  }

  if (signals.length === 0) return emptyDiagnosis();

  const totals = new Map<FailureCategory, number>();
  for (const signal of signals) {
    totals.set(signal.category, (totals.get(signal.category) ?? 0) + signal.weight);
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const [winnerCategory, winnerWeight] = ranked[0];
  const runnerUpWeight = ranked[1]?.[1] ?? 0;
  const totalWeight = ranked.reduce((sum, [, weight]) => sum + weight, 0);
  const share = winnerWeight / totalWeight;
  // marginFactor penaliza empates: con margen 0 cae a 0.4; con margen >=3 llega a 1.
  const marginFactor = Math.min(1, 0.4 + (winnerWeight - runnerUpWeight) * 0.2);
  const confidence = round2(share * marginFactor);

  const category: FailureCategory = confidence >= 0.4 ? winnerCategory : 'unknown';
  return {
    category,
    confidence,
    signals,
    suggestedAction: SUGGESTIONS[category],
    engine: FAILURE_DIAGNOSIS_ENGINE,
  };
}

export function serializeDiagnosis(diagnosis: FailureDiagnosis): Record<string, unknown> {
  return {
    engine: diagnosis.engine,
    category: diagnosis.category,
    confidence: diagnosis.confidence,
    suggestedAction: diagnosis.suggestedAction,
    signals: diagnosis.signals.map(signal => ({
      code: signal.code,
      category: signal.category,
      weight: signal.weight,
      excerpt: signal.excerpt ?? null,
    })),
  };
}

export function readDiagnosis(raw: unknown): FailureDiagnosis | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.engine !== FAILURE_DIAGNOSIS_ENGINE) return null;
  const category = record.category;
  if (typeof category !== 'string' || !FAILURE_CATEGORIES.includes(category as FailureCategory)) return null;
  const confidence = typeof record.confidence === 'number' && Number.isFinite(record.confidence)
    ? Math.min(1, Math.max(0, record.confidence)) : 0;
  const suggestedAction = typeof record.suggestedAction === 'string' ? record.suggestedAction : '';
  const signalsRaw = Array.isArray(record.signals) ? record.signals : [];
  const signals: FailureDiagnosisSignal[] = [];
  for (const entry of signalsRaw) {
    if (!entry || typeof entry !== 'object') continue;
    const signal = entry as Record<string, unknown>;
    const code = typeof signal.code === 'string' ? signal.code : '';
    const signalCategory = signal.category;
    const weight = typeof signal.weight === 'number' ? signal.weight : 0;
    if (!code || typeof signalCategory !== 'string' || !FAILURE_CATEGORIES.includes(signalCategory as FailureCategory)) continue;
    const excerpt = typeof signal.excerpt === 'string' ? signal.excerpt : undefined;
    signals.push({ code, category: signalCategory as FailureCategory, weight, excerpt });
  }
  return { category: category as FailureCategory, confidence, signals, suggestedAction, engine: FAILURE_DIAGNOSIS_ENGINE };
}

function emptyDiagnosis(): FailureDiagnosis {
  return {
    category: 'unknown',
    confidence: 0,
    signals: [],
    suggestedAction: SUGGESTIONS.unknown,
    engine: FAILURE_DIAGNOSIS_ENGINE,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
