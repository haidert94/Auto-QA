// Puente entre el screenshot visual que captura el spec harness y el baseline
// persistido en ScenarioVisualBaseline. Puro en la parte determinista (hash)
// y delegado en Prisma para el upsert.
//
// Política conservadora: cuando el hash difiere del baseline previo, NO lo
// reemplazamos. Reportamos "changed" y dejamos que el humano apruebe el nuevo
// baseline (acción futura). Así un cambio involuntario no queda enmascarado.

import { Prisma, type PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';

export type VisualResult = {
  status: 'first-baseline' | 'unchanged' | 'changed';
  hash: string;
  previousHash?: string;
  capturedAt: string;
};

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// Aprobación manual del baseline: el QA confirma que el hash observado es
// el nuevo estado deseado. Actualiza la fila existente o la crea si falta.
// Devuelve el estado anterior cuando existía, para que la UI pueda informar.
export async function approveVisualBaseline(
  tx: PrismaClient | Prisma.TransactionClient,
  input: { scenarioId: string; environmentId: string | null; expectedHash: string; newHash: string; newImageKey?: string | null },
): Promise<{ previousHash: string | null; hash: string; capturedAt: string }> {
  const existing = await tx.scenarioVisualBaseline.findFirst({
    where: { scenarioId: input.scenarioId, environmentId: input.environmentId },
    select: { id: true, hash: true },
  });
  if (existing && input.expectedHash && existing.hash !== input.expectedHash) {
    const err: Error & { code?: string } = new Error('El baseline ya no coincide con el hash esperado.');
    err.code = 'VISUAL_BASELINE_STALE';
    throw err;
  }
  if (existing) {
    const updated = await tx.scenarioVisualBaseline.update({
      where: { id: existing.id },
      data: {
        hash: input.newHash,
        capturedAt: new Date(),
        ...(input.newImageKey ? { imageKey: input.newImageKey } : {}),
      },
      select: { capturedAt: true },
    });
    return { previousHash: existing.hash, hash: input.newHash, capturedAt: updated.capturedAt.toISOString() };
  }
  const created = await tx.scenarioVisualBaseline.create({
    data: {
      scenarioId: input.scenarioId,
      environmentId: input.environmentId,
      hash: input.newHash,
      imageKey: input.newImageKey ?? null,
    },
    select: { capturedAt: true },
  });
  return { previousHash: null, hash: input.newHash, capturedAt: created.capturedAt.toISOString() };
}

export async function recordVisualBaseline(
  tx: PrismaClient | Prisma.TransactionClient,
  input: { scenarioId: string; environmentId: string | null; imageBytes: Buffer },
): Promise<VisualResult> {
  const hash = sha256(input.imageBytes);
  const existing = await tx.scenarioVisualBaseline.findFirst({
    where: { scenarioId: input.scenarioId, environmentId: input.environmentId },
    select: { id: true, hash: true },
  });

  if (!existing) {
    const created = await tx.scenarioVisualBaseline.create({
      data: {
        scenarioId: input.scenarioId,
        environmentId: input.environmentId,
        hash,
      },
      select: { capturedAt: true },
    });
    return { status: 'first-baseline', hash, capturedAt: created.capturedAt.toISOString() };
  }

  if (existing.hash === hash) {
    return { status: 'unchanged', hash, capturedAt: new Date().toISOString() };
  }

  return {
    status: 'changed',
    hash,
    previousHash: existing.hash,
    capturedAt: new Date().toISOString(),
  };
}
