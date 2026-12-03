// Resuelve qué escenarios de un proyecto deberían correrse como gate de un PR.
// Entrada: módulos explícitos y/o un diff (changedPaths + patrones de módulo).
// Salida: lista de escenarios impactados con su razón (module-match /
// semantic-diff), y un resumen para el CI.
//
// La función es pura; el caller se encarga del ensureProject.

import type { PrismaClient } from '@prisma/client';

export type ModulePathPattern = { code: string; prefix: string };

export type PrImpactInput = {
  modules?: readonly string[];
  changedPaths?: readonly string[];
  modulePathPatterns?: readonly ModulePathPattern[];
};

export type PrImpactReason = 'module-match' | 'semantic-diff';

export type PrImpactRow = {
  scenarioId: string;
  caseCode: string | null;
  title: string;
  module: string | null;
  reasons: PrImpactReason[];
  affectedSteps: number[];
};

export type PrImpactReport = {
  generatedAt: string;
  resolvedModules: string[];
  scenarios: PrImpactRow[];
  summary: { total: number; byReason: Record<PrImpactReason, number> };
};

const MODULE_CODE = /^TC-([A-Z0-9]+)-\d+$/i;
const MAX_INPUT = 200;

export function resolveModules(input: PrImpactInput): string[] {
  const modules = new Set<string>();
  for (const code of (input.modules ?? []).slice(0, MAX_INPUT)) {
    const trimmed = code.trim().toUpperCase();
    if (trimmed) modules.add(trimmed);
  }
  const patterns = (input.modulePathPatterns ?? []).slice(0, MAX_INPUT);
  for (const path of (input.changedPaths ?? []).slice(0, MAX_INPUT)) {
    const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
    for (const { code, prefix } of patterns) {
      if (!code || !prefix) continue;
      const normalizedPrefix = prefix.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
      if (normalized === normalizedPrefix || normalized.startsWith(normalizedPrefix + '/')) {
        modules.add(code.trim().toUpperCase());
        break;
      }
    }
  }
  return [...modules].sort();
}

export async function readPrImpact(
  prisma: PrismaClient,
  projectId: string,
  input: PrImpactInput,
): Promise<PrImpactReport> {
  const resolvedModules = resolveModules(input);
  const scenarios = await prisma.testScenario.findMany({
    where: { projectId, archivedAt: null },
    select: {
      id: true, caseCode: true, title: true,
      semanticSnapshots: {
        orderBy: { capturedAt: 'desc' },
        take: 1,
        select: { affectedSteps: true },
      },
    },
  });

  const moduleSet = new Set(resolvedModules);
  const rows: PrImpactRow[] = [];
  const byReason: Record<PrImpactReason, number> = { 'module-match': 0, 'semantic-diff': 0 };

  for (const scenario of scenarios) {
    const match = scenario.caseCode?.match(MODULE_CODE);
    const module = match ? match[1].toUpperCase() : null;
    const reasons: PrImpactReason[] = [];
    if (module && moduleSet.has(module)) reasons.push('module-match');
    const affectedSteps = scenario.semanticSnapshots[0]?.affectedSteps ?? [];
    const hasAffected = Array.isArray(affectedSteps) && affectedSteps.length > 0;
    if (hasAffected) reasons.push('semantic-diff');
    if (reasons.length === 0) continue;
    for (const reason of reasons) byReason[reason]++;
    rows.push({
      scenarioId: scenario.id,
      caseCode: scenario.caseCode ?? null,
      title: scenario.title,
      module,
      reasons,
      affectedSteps: hasAffected ? [...affectedSteps] : [],
    });
  }

  rows.sort((a, b) => {
    const aScore = a.reasons.length + a.affectedSteps.length * 0.01;
    const bScore = b.reasons.length + b.affectedSteps.length * 0.01;
    return bScore - aScore;
  });

  return {
    generatedAt: new Date().toISOString(),
    resolvedModules,
    scenarios: rows,
    summary: { total: rows.length, byReason },
  };
}
