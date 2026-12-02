// Observabilidad del propio AutoQA. Mide cuánto está trabajando el loop de
// autoreparación vs. cuánto termina generando valor real: reintentos que
// salvaron un run, promociones desde cuarentena, categorías dominantes de
// fallo, retries por estrategia. Nada se persiste; se lee on demand.

import type { PrismaClient } from '@prisma/client';
import { readDiagnosis } from '../runs/failure-diagnosis';

export const METRICS_WINDOW_SIZE = 500;

export type AutoQaMetrics = {
  generatedAt: string;
  windowSize: number;
  diagnosed: {
    total: number;
    byCategory: Record<'product' | 'test' | 'environment' | 'data' | 'infra' | 'unknown', number>;
    averageConfidence: number | null;
  };
  repairs: {
    attemptsMade: number;         // suma de intentos extra (>1) persistidos
    resultsWithRetry: number;     // results donde hubo al menos 1 reintento
    recoveredByRetry: number;     // results con reintentos que acabaron en PASSED
    byStrategy: Record<string, number>;
  };
  flakiness: {
    active: number;
    quarantined: number;
    recovering: number;
  };
};

const CATEGORY_KEYS = ['product', 'test', 'environment', 'data', 'infra', 'unknown'] as const;

export async function readAutoqaMetrics(prisma: PrismaClient, projectId: string): Promise<AutoQaMetrics> {
  const [results, flakiness] = await Promise.all([
    prisma.testResult.findMany({
      where: { scenario: { projectId, archivedAt: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: METRICS_WINDOW_SIZE,
      select: { status: true, diagnosis: true },
    }),
    (typeof prisma.scenarioFlakiness?.groupBy === 'function'
      ? prisma.scenarioFlakiness.groupBy({
          by: ['state'], where: { scenario: { projectId } }, _count: { _all: true },
        }).catch(() => [])
      : Promise.resolve([] as Array<{ state: string; _count: { _all: number } }>)),
  ]);

  const byCategory: AutoQaMetrics['diagnosed']['byCategory'] = {
    product: 0, test: 0, environment: 0, data: 0, infra: 0, unknown: 0,
  };
  const byStrategy: Record<string, number> = {};
  let diagnosedTotal = 0;
  let confidenceSum = 0;
  let confidenceCount = 0;
  let attemptsMade = 0;
  let resultsWithRetry = 0;
  let recoveredByRetry = 0;

  for (const result of results) {
    const diagnosis = readDiagnosis(result.diagnosis);
    if (diagnosis && CATEGORY_KEYS.includes(diagnosis.category)) {
      byCategory[diagnosis.category]++;
      diagnosedTotal++;
      if (typeof diagnosis.confidence === 'number') {
        confidenceSum += diagnosis.confidence;
        confidenceCount++;
      }
    }
    // El diagnosis.repair.attempts es un array poblado por el runner cuando
    // el bucle hace más de un intento.
    const repair = result.diagnosis && typeof result.diagnosis === 'object'
      ? (result.diagnosis as Record<string, unknown>).repair : null;
    const attempts = repair && typeof repair === 'object' && Array.isArray((repair as Record<string, unknown>).attempts)
      ? (repair as Record<string, unknown>).attempts as unknown[] : [];
    if (attempts.length > 1) {
      resultsWithRetry++;
      attemptsMade += attempts.length - 1;
      if (result.status === 'PASSED') recoveredByRetry++;
    }
    const strategy = repair && typeof repair === 'object' && typeof (repair as Record<string, unknown>).strategy === 'string'
      ? (repair as Record<string, string>).strategy : null;
    if (strategy) byStrategy[strategy] = (byStrategy[strategy] ?? 0) + 1;
  }

  const flakinessCounts = { active: 0, quarantined: 0, recovering: 0 };
  for (const row of flakiness) {
    if (row.state === 'ACTIVE') flakinessCounts.active = row._count._all;
    else if (row.state === 'QUARANTINED') flakinessCounts.quarantined = row._count._all;
    else if (row.state === 'RECOVERING') flakinessCounts.recovering = row._count._all;
  }

  return {
    generatedAt: new Date().toISOString(),
    windowSize: results.length,
    diagnosed: {
      total: diagnosedTotal,
      byCategory,
      averageConfidence: confidenceCount > 0 ? Math.round((confidenceSum / confidenceCount) * 100) / 100 : null,
    },
    repairs: {
      attemptsMade, resultsWithRetry, recoveredByRetry, byStrategy,
    },
    flakiness: flakinessCounts,
  };
}
