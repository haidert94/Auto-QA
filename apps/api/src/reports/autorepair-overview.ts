// Agregado del "panel de autoreparación" por escenario para la pestaña
// Reportes. Combina tres fuentes vivas:
//   - último TestResult (status + diagnosis con category/confidence/repair)
//   - ScenarioFlakiness (estado + score)
//   - último ScenarioSemanticSnapshot (diffScore + affectedSteps)
//
// Devuelve solo escenarios activos (archivedAt IS NULL) y un máximo razonable.
// La lectura es puro `select`: no toca strings crudos ni expone evidencia
// interna más allá de lo que ya mostramos en Reportes.

import type { PrismaClient } from '@prisma/client';
import { readDiagnosis } from '../runs/failure-diagnosis';
import type { FailureCategory } from '../runs/failure-diagnosis';
import type { FlakinessState } from '../runs/flakiness-tracker';

export type AutorepairOverviewRow = {
  scenarioId: string;
  title: string;
  tags: string[];
  lastResult: {
    status: 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED' | null;
    at: string | null;
    diagnosis: {
      category: FailureCategory;
      confidence: number;
      suggestedAction: string;
      repair: {
        strategy: string;
        executor: string;
        rationale: string;
        attempts: number;
      } | null;
    } | null;
  };
  flakiness: {
    state: FlakinessState;
    score: number;
    consecutivePasses: number;
    windowSize: number;
  } | null;
  semantic: {
    at: string | null;
    diffScore: number | null;
    affectedSteps: number[];
  } | null;
};

export type AutorepairOverview = {
  generatedAt: string;
  rows: AutorepairOverviewRow[];
  summary: {
    byCategory: Record<FailureCategory, number>;
    byFlakiness: Record<FlakinessState, number>;
    scenariosWithAffectedSteps: number;
  };
};

const EMPTY_CATEGORIES: Record<FailureCategory, number> = {
  product: 0, test: 0, environment: 0, data: 0, infra: 0, unknown: 0,
};
const EMPTY_FLAKINESS: Record<FlakinessState, number> = {
  ACTIVE: 0, QUARANTINED: 0, RECOVERING: 0,
};

const MAX_ROWS = 200;

export async function readAutorepairOverview(
  prisma: PrismaClient,
  projectId: string,
): Promise<AutorepairOverview> {
  const scenarios = await prisma.testScenario.findMany({
    where: { projectId, archivedAt: null },
    orderBy: [{ title: 'asc' }, { id: 'asc' }],
    take: MAX_ROWS,
    select: {
      id: true, title: true, tags: true,
      results: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { status: true, diagnosis: true, run: { select: { createdAt: true } } },
      },
      flakiness: {
        select: { state: true, score: true, consecutivePasses: true, windowSize: true },
      },
      semanticSnapshots: {
        orderBy: { capturedAt: 'desc' },
        take: 1,
        select: { capturedAt: true, diffScore: true, affectedSteps: true },
      },
    },
  });

  const byCategory = { ...EMPTY_CATEGORIES };
  const byFlakiness = { ...EMPTY_FLAKINESS };
  let scenariosWithAffectedSteps = 0;

  const rows: AutorepairOverviewRow[] = scenarios.map(scenario => {
    const latestResult = scenario.results[0] ?? null;
    const diagnosis = latestResult ? readDiagnosis(latestResult.diagnosis) : null;
    const repairRaw = latestResult && latestResult.diagnosis && typeof latestResult.diagnosis === 'object'
      ? (latestResult.diagnosis as Record<string, unknown>).repair
      : null;
    const repairSerialized = repairRaw && typeof repairRaw === 'object' ? repairRaw as Record<string, unknown> : null;
    const attemptsArray = repairSerialized && Array.isArray(repairSerialized.attempts) ? repairSerialized.attempts : [];
    const repair = repairSerialized ? {
      strategy: String(repairSerialized.strategy ?? ''),
      executor: String(repairSerialized.executor ?? ''),
      rationale: String(repairSerialized.rationale ?? ''),
      attempts: attemptsArray.length,
    } : null;

    if (diagnosis) byCategory[diagnosis.category]++;
    if (scenario.flakiness) byFlakiness[scenario.flakiness.state as FlakinessState]++;
    else byFlakiness.ACTIVE++;
    const semantic = scenario.semanticSnapshots[0] ?? null;
    if (semantic && Array.isArray(semantic.affectedSteps) && semantic.affectedSteps.length > 0) {
      scenariosWithAffectedSteps++;
    }

    return {
      scenarioId: scenario.id,
      title: scenario.title,
      tags: [...scenario.tags],
      lastResult: {
        status: latestResult?.status ?? null,
        at: latestResult?.run?.createdAt ? latestResult.run.createdAt.toISOString() : null,
        diagnosis: diagnosis ? {
          category: diagnosis.category,
          confidence: diagnosis.confidence,
          suggestedAction: diagnosis.suggestedAction,
          repair,
        } : null,
      },
      flakiness: scenario.flakiness ? {
        state: scenario.flakiness.state as FlakinessState,
        score: scenario.flakiness.score,
        consecutivePasses: scenario.flakiness.consecutivePasses,
        windowSize: scenario.flakiness.windowSize,
      } : null,
      semantic: semantic ? {
        at: semantic.capturedAt.toISOString(),
        diffScore: semantic.diffScore,
        affectedSteps: [...semantic.affectedSteps],
      } : null,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    rows,
    summary: { byCategory, byFlakiness, scenariosWithAffectedSteps },
  };
}
