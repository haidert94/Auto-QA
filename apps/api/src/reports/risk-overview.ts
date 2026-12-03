// Agregador de riesgo por módulo del proyecto. Lee de BD y produce un ranking
// que responde a "dónde debería meter esfuerzo humano un senior esta semana".
//
// Señales ponderadas (0..1, mayor = más riesgo):
//   - failureRate       (40%) → tasa de fallos propios en la ventana reciente,
//                               excluyendo environment/infra via diagnosis.
//   - quarantineRatio   (30%) → cuántos escenarios del módulo están en
//                               cuarentena vs. activos.
//   - uncoveredRatio    (20%) → requisitos del módulo sin escenario activo.
//   - recoveringRatio   (10%) → módulos con recuperación en curso siguen
//                               mereciendo atención.
//
// No reemplaza decisiones; prioriza. El senior sigue decidiendo qué hacer.

import type { PrismaClient } from '@prisma/client';
import type { FailureCategory } from '../runs/failure-diagnosis';
import { readDiagnosis } from '../runs/failure-diagnosis';

export const RISK_WINDOW_SIZE = 50;
export const MAX_RISK_ROWS = 50;

export type RiskRow = {
  module: string;
  label: string;
  scenarios: number;
  quarantined: number;
  recovering: number;
  recentResults: number;
  recentFailures: number;
  failureRate: number;
  uncoveredRequirements: number;
  score: number;
  topCategory: FailureCategory | null;
};

export type RiskOverview = {
  generatedAt: string;
  windowSize: number;
  rows: RiskRow[];
  summary: {
    uncoveredRequirements: number;
    scenariosQuarantined: number;
    topModules: string[];
  };
};

const MODULE_CODE = /^TC-([A-Z0-9]+)-\d+$/i;
const NO_MODULE = '__none__';

export async function readRiskOverview(prisma: PrismaClient, projectId: string): Promise<RiskOverview> {
  const scenarios = await prisma.testScenario.findMany({
    where: { projectId, archivedAt: null },
    select: {
      id: true, caseCode: true,
      flakiness: { select: { state: true } },
      results: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: RISK_WINDOW_SIZE,
        select: { status: true, diagnosis: true },
      },
    },
  });

  const requirements = await prisma.requirement.findMany({
    where: { projectId },
    select: {
      id: true, externalKey: true,
      scenarios: { where: { archivedAt: null }, select: { id: true } },
    },
  });

  type Bucket = {
    module: string;
    label: string;
    scenarios: number;
    quarantined: number;
    recovering: number;
    recentResults: number;
    recentFailures: number;
    uncoveredRequirements: number;
    categoryCounts: Record<FailureCategory, number>;
  };

  const buckets = new Map<string, Bucket>();
  function ensure(module: string, label: string): Bucket {
    const existing = buckets.get(module);
    if (existing) return existing;
    const fresh: Bucket = {
      module, label,
      scenarios: 0, quarantined: 0, recovering: 0,
      recentResults: 0, recentFailures: 0, uncoveredRequirements: 0,
      categoryCounts: { product: 0, test: 0, environment: 0, data: 0, infra: 0, unknown: 0 },
    };
    buckets.set(module, fresh);
    return fresh;
  }

  for (const scenario of scenarios) {
    const match = scenario.caseCode?.match(MODULE_CODE);
    const module = match ? match[1].toUpperCase() : NO_MODULE;
    const label = match ? match[1].toUpperCase() : 'Sin módulo';
    const bucket = ensure(module, label);
    bucket.scenarios++;
    if (scenario.flakiness?.state === 'QUARANTINED') bucket.quarantined++;
    else if (scenario.flakiness?.state === 'RECOVERING') bucket.recovering++;

    for (const result of scenario.results) {
      const diagnosis = readDiagnosis(result.diagnosis);
      const category: FailureCategory = diagnosis?.category ?? 'unknown';
      if (result.status === 'FAILED' || result.status === 'BLOCKED') {
        // Fallos "propios": excluyen environment/infra para no contaminar el
        // score con caídas externas, en línea con flakiness-tracker.
        if (category !== 'environment' && category !== 'infra') {
          bucket.recentFailures++;
          bucket.categoryCounts[category]++;
        }
      }
      if (result.status !== 'SKIPPED') bucket.recentResults++;
    }
  }

  for (const req of requirements) {
    if (req.scenarios.length > 0) continue;
    const match = req.externalKey?.match(MODULE_CODE);
    const module = match ? match[1].toUpperCase() : NO_MODULE;
    const label = match ? match[1].toUpperCase() : 'Sin módulo';
    const bucket = ensure(module, label);
    bucket.uncoveredRequirements++;
  }

  const totals = {
    uncoveredRequirements: requirements.filter(r => r.scenarios.length === 0).length,
    scenariosQuarantined: scenarios.filter(s => s.flakiness?.state === 'QUARANTINED').length,
  };

  const rows: RiskRow[] = [...buckets.values()].map(bucket => {
    const failureRate = bucket.recentResults === 0 ? 0 : bucket.recentFailures / bucket.recentResults;
    const quarantineRatio = bucket.scenarios === 0 ? 0 : bucket.quarantined / bucket.scenarios;
    const recoveringRatio = bucket.scenarios === 0 ? 0 : bucket.recovering / bucket.scenarios;
    const uncoveredRatio = bucket.scenarios + bucket.uncoveredRequirements === 0
      ? 0
      : bucket.uncoveredRequirements / (bucket.scenarios + bucket.uncoveredRequirements);
    const score = Math.round((0.4 * failureRate + 0.3 * quarantineRatio + 0.2 * uncoveredRatio + 0.1 * recoveringRatio) * 100) / 100;
    const topCategory = pickTopCategory(bucket.categoryCounts);
    return {
      module: bucket.module,
      label: bucket.label,
      scenarios: bucket.scenarios,
      quarantined: bucket.quarantined,
      recovering: bucket.recovering,
      recentResults: bucket.recentResults,
      recentFailures: bucket.recentFailures,
      failureRate: Math.round(failureRate * 100) / 100,
      uncoveredRequirements: bucket.uncoveredRequirements,
      score,
      topCategory,
    };
  }).sort((a, b) => b.score - a.score || b.recentFailures - a.recentFailures).slice(0, MAX_RISK_ROWS);

  return {
    generatedAt: new Date().toISOString(),
    windowSize: RISK_WINDOW_SIZE,
    rows,
    summary: {
      uncoveredRequirements: totals.uncoveredRequirements,
      scenariosQuarantined: totals.scenariosQuarantined,
      topModules: rows.slice(0, 3).map(row => row.label),
    },
  };
}

function pickTopCategory(counts: Record<FailureCategory, number>): FailureCategory | null {
  let winner: FailureCategory | null = null;
  let maxCount = 0;
  for (const category of ['product', 'test', 'data'] as const) {
    if (counts[category] > maxCount) {
      maxCount = counts[category];
      winner = category;
    }
  }
  return winner;
}
