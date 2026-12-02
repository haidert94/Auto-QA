// Deuda técnica de accesibilidad: agrega todas las violaciones axe-core de
// los últimos TestResult del proyecto, agrupadas por regla, con el peor
// impacto observado y los escenarios afectados.
//
// Ventana acotada (últimos 200 results en total) para que el cálculo sea
// barato incluso en proyectos grandes. No persiste nada; se lee on-demand.

import type { PrismaClient } from '@prisma/client';

export const ACCESSIBILITY_WINDOW_SIZE = 200;
export const MAX_RULES = 50;
export const MAX_SCENARIOS_PER_RULE = 10;

export type AxeImpact = 'minor' | 'moderate' | 'serious' | 'critical';

export type AccessibilityRuleRow = {
  id: string;
  impact: AxeImpact | null;
  help: string;
  helpUrl?: string;
  occurrences: number;       // total de veces que la regla aparece en la ventana
  totalNodes: number;        // suma de nodos afectados
  scenarios: Array<{ scenarioId: string; title: string; caseCode: string | null }>;
};

export type AccessibilityIgnoreRow = {
  ruleId: string;
  reason: string | null;
  createdAt: string;
};

export type AccessibilityOverview = {
  generatedAt: string;
  windowSize: number;
  resultsScanned: number;
  resultsWithAxe: number;
  rules: AccessibilityRuleRow[];
  ignored: AccessibilityIgnoreRow[];
  summary: {
    rulesWithViolations: number;
    byImpact: Record<AxeImpact, number>;
    scenariosAffected: number;
  };
};

const IMPACT_RANK: Record<AxeImpact, number> = { minor: 1, moderate: 2, serious: 3, critical: 4 };

function worseImpact(a: AxeImpact | null, b: AxeImpact | null): AxeImpact | null {
  if (!a) return b;
  if (!b) return a;
  return IMPACT_RANK[a] >= IMPACT_RANK[b] ? a : b;
}

export async function readAccessibilityOverview(prisma: PrismaClient, projectId: string): Promise<AccessibilityOverview> {
  const ignoresRaw = typeof prisma.projectAxeIgnore?.findMany === 'function'
    ? await prisma.projectAxeIgnore.findMany({ where: { projectId }, select: { ruleId: true, reason: true, createdAt: true } })
    : [];
  const ignoredSet = new Set(ignoresRaw.map(i => i.ruleId));
  const ignored: AccessibilityIgnoreRow[] = ignoresRaw.map(i => ({
    ruleId: i.ruleId, reason: i.reason ?? null, createdAt: i.createdAt.toISOString(),
  }));

  const results = await prisma.testResult.findMany({
    where: { scenario: { projectId, archivedAt: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: ACCESSIBILITY_WINDOW_SIZE,
    select: {
      evidence: true,
      scenario: { select: { id: true, title: true, caseCode: true } },
    },
  });

  type Bucket = {
    id: string;
    impact: AxeImpact | null;
    help: string;
    helpUrl?: string;
    occurrences: number;
    totalNodes: number;
    scenarios: Map<string, { scenarioId: string; title: string; caseCode: string | null }>;
  };

  const rules = new Map<string, Bucket>();
  const scenariosAffected = new Set<string>();
  let resultsWithAxe = 0;

  for (const result of results) {
    const evidence = result.evidence && typeof result.evidence === 'object' && !Array.isArray(result.evidence)
      ? result.evidence as Record<string, unknown> : null;
    const axe = evidence?.axe && typeof evidence.axe === 'object' && !Array.isArray(evidence.axe)
      ? evidence.axe as Record<string, unknown> : null;
    const violations = Array.isArray(axe?.violations) ? axe.violations : [];
    if (violations.length === 0) continue;
    resultsWithAxe++;
    let affectedThisResult = false;
    for (const raw of violations) {
      if (!raw || typeof raw !== 'object') continue;
      const violation = raw as Record<string, unknown>;
      const id = String(violation.id ?? '').trim();
      if (!id) continue;
      if (ignoredSet.has(id)) continue;
      const impact = ['minor', 'moderate', 'serious', 'critical'].includes(violation.impact as string)
        ? violation.impact as AxeImpact : null;
      const help = typeof violation.help === 'string' ? violation.help : '';
      const helpUrl = typeof violation.helpUrl === 'string' ? violation.helpUrl : undefined;
      const nodes = Array.isArray(violation.nodes) ? violation.nodes.length : 0;

      let bucket = rules.get(id);
      if (!bucket) {
        bucket = { id, impact, help, helpUrl, occurrences: 0, totalNodes: 0, scenarios: new Map() };
        rules.set(id, bucket);
      }
      bucket.occurrences++;
      bucket.totalNodes += nodes;
      bucket.impact = worseImpact(bucket.impact, impact);
      if (!bucket.help && help) bucket.help = help;
      if (!bucket.helpUrl && helpUrl) bucket.helpUrl = helpUrl;
      const scenario = result.scenario;
      if (scenario && !bucket.scenarios.has(scenario.id)) {
        bucket.scenarios.set(scenario.id, { scenarioId: scenario.id, title: scenario.title, caseCode: scenario.caseCode ?? null });
      }
      affectedThisResult = true;
    }
    if (affectedThisResult && result.scenario) scenariosAffected.add(result.scenario.id);
  }

  const emptyByImpact: Record<AxeImpact, number> = { minor: 0, moderate: 0, serious: 0, critical: 0 };
  const byImpact = { ...emptyByImpact };
  const rows: AccessibilityRuleRow[] = [...rules.values()].map(bucket => {
    if (bucket.impact) byImpact[bucket.impact]++;
    return {
      id: bucket.id,
      impact: bucket.impact,
      help: bucket.help,
      helpUrl: bucket.helpUrl,
      occurrences: bucket.occurrences,
      totalNodes: bucket.totalNodes,
      scenarios: [...bucket.scenarios.values()].slice(0, MAX_SCENARIOS_PER_RULE),
    };
  }).sort((a, b) => {
    // Primero por impact (critical > serious > ...), luego por occurrences.
    const impactDelta = (b.impact ? IMPACT_RANK[b.impact] : 0) - (a.impact ? IMPACT_RANK[a.impact] : 0);
    if (impactDelta !== 0) return impactDelta;
    return b.occurrences - a.occurrences;
  }).slice(0, MAX_RULES);

  return {
    generatedAt: new Date().toISOString(),
    windowSize: ACCESSIBILITY_WINDOW_SIZE,
    resultsScanned: results.length,
    resultsWithAxe,
    rules: rows,
    ignored,
    summary: {
      rulesWithViolations: rows.length,
      byImpact,
      scenariosAffected: scenariosAffected.size,
    },
  };
}
