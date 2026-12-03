// Puente entre el runtime (Playwright) y la persistencia del snapshot
// semántico. Recibe un snapshot crudo del browser, lo normaliza, lo compara
// con el último del mismo (scenarioId, environmentId) y guarda la nueva fila.
//
// El runner llamará a `recordSemanticSnapshot` cuando la captura desde
// page.accessibility.snapshot() esté disponible (ver RUNTIME_CONTRACT en
// semantic-diff.ts). Hasta entonces, el endpoint y el helper siguen siendo
// útiles para alimentar snapshots por API o por una herramienta auxiliar.

import { Prisma, type PrismaClient } from '@prisma/client';
import { diffSnapshots, mapDiffToSteps, normalizeSnapshot, serializeDiff, type SemanticSnapshot } from './semantic-diff';

export type RecordSemanticSnapshotInput = {
  scenarioId: string;
  environmentId: string | null;
  rawSnapshot: unknown;
  // Pasos del escenario (ordinal + action + data) para marcar afectados.
  steps: ReadonlyArray<{ ordinal: number; action: string; data?: string | null }>;
};

export type RecordSemanticSnapshotResult = {
  snapshotId: string;
  affectedSteps: number[];
  diffScore: number | null;
  reason?: 'invalid-snapshot' | 'first-capture';
};

export async function recordSemanticSnapshot(
  tx: PrismaClient | Prisma.TransactionClient,
  input: RecordSemanticSnapshotInput,
): Promise<RecordSemanticSnapshotResult | null> {
  const normalized = normalizeSnapshot(input.rawSnapshot);
  if (!normalized) return { snapshotId: '', affectedSteps: [], diffScore: null, reason: 'invalid-snapshot' };

  const previous = await tx.scenarioSemanticSnapshot.findFirst({
    where: { scenarioId: input.scenarioId, environmentId: input.environmentId },
    orderBy: { capturedAt: 'desc' },
    select: { snapshot: true },
  });

  const previousNormalized: SemanticSnapshot | null = previous
    ? normalizeSnapshot(previous.snapshot)
    : null;

  const diff = diffSnapshots(previousNormalized, normalized);
  const affectedSteps = mapDiffToSteps(diff, input.steps);

  const created = await tx.scenarioSemanticSnapshot.create({
    data: {
      scenarioId: input.scenarioId,
      environmentId: input.environmentId,
      snapshot: normalized as unknown as Prisma.InputJsonValue,
      diff: previousNormalized ? (serializeDiff(diff) as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      affectedSteps,
      diffScore: previousNormalized ? diff.score : null,
    },
    select: { id: true },
  });

  // Marca el escenario cuando hay pasos afectados por un cambio real de UI
  // (comparación contra un snapshot previo). No sobreescribe la fecha si ya
  // estaba marcado, para que el QA sepa desde cuándo quedó pendiente.
  if (previousNormalized && affectedSteps.length > 0 && typeof tx.testScenario?.update === 'function') {
    await tx.testScenario.update({
      where: { id: input.scenarioId },
      data: {
        uiReviewRequiredAt: new Date(),
        uiReviewSteps: affectedSteps,
      },
    }).catch(() => null);
  }

  return {
    snapshotId: created.id,
    affectedSteps,
    diffScore: previousNormalized ? diff.score : null,
    ...(previousNormalized ? {} : { reason: 'first-capture' as const }),
  };
}
