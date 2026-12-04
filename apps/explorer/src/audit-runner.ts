// Ejecuta una auditoría Lighthouse contra una URL autorizada:
// lanza Chromium headless (chrome-launcher), llama a la librería Lighthouse,
// parsea el reporte y guarda las métricas y el JSON crudo.

import type { PrismaClient } from '@prisma/client';
import { LIGHTHOUSE_CATEGORIES, parseLighthouseReport, type LighthouseMetrics } from '../../api/src/performance/lighthouse-report';
import { type ScreenshotStorage } from './screenshot-storage';
import { runnableQualityAttempt, suiteAttempt } from './quality-attempt';

// chrome-launcher v1 y lighthouse v12 son ESM; el explorer está en CJS
// (Node16 module). Los cargamos con import() dinámico.
// `kill(): void` es lo que declara chrome-launcher 1.2.3 de verdad. Antes aquí
// ponía `Promise<void>`, y como el módulo se carga con un cast el compilador se
// creía la versión falsa: ver stopChrome.
type LaunchedChrome = { port: number; kill(): void };

export type AuditClaim = {
  id: string;
  projectId: string;
  environmentId: string | null;
  url: string;
  runKey: string | null;
};

type Logger = (level: 'INFO' | 'WARN' | 'ERROR', detail: string) => void;

export async function runAudit(
  prisma: PrismaClient,
  claim: AuditClaim,
  storage: ScreenshotStorage,
  log: Logger = () => {}, signal?: AbortSignal,
): Promise<void> {
  const startedAt = Date.now();
  let chrome: LaunchedChrome | null = null;
  let closing: Promise<void> | undefined;
  function stopChrome() {
    if (!chrome) return;
    const lanzado = chrome;
    // chrome-launcher 1.2.3 declara `kill(): void`: NO devuelve promesa. El
    // `.catch()` que había aquí lanzaba "Cannot read properties of undefined
    // (reading 'catch')" en el finally de CADA auditoría, y como era el
    // finally, ese TypeError sustituía al resultado real de la auditoría.
    // Visto en el journal del VPS el 2026-12-04. El tipo local mentía al
    // compilador (`kill(): Promise<void>`), por eso tsc nunca lo vio.
    // El IIFE async convierte también un throw síncrono en rechazo.
    closing ??= (async () => { await lanzado.kill(); })().catch(() => {});
  }
  signal?.addEventListener('abort', stopChrome, { once: true });
  try {
    const launcherModule = await import('chrome-launcher');
    const launch = (launcherModule as unknown as {
      launch: (opts: unknown) => Promise<LaunchedChrome>;
    }).launch;
    chrome = await launch({
      chromeFlags: [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
    // Importamos dinámicamente para no cargar Lighthouse en memoria si el
    // worker nunca procesa audits.
    signal?.throwIfAborted();
    const imported = await import('lighthouse');
    const lighthouseFn = ((imported as unknown as { default?: unknown }).default ?? imported) as (
      url: string, opts: unknown,
    ) => Promise<{ lhr: unknown; report: string | string[] } | undefined>;
    signal?.throwIfAborted();
    const result = await lighthouseFn(claim.url, {
      port: chrome.port,
      output: 'json',
      logLevel: 'error',
      onlyCategories: LIGHTHOUSE_CATEGORIES,
    });
    if (!result) throw new Error('Lighthouse no produjo resultado.');
    const metrics: LighthouseMetrics = parseLighthouseReport(result.lhr);
    const reportText = Array.isArray(result.report) ? result.report[0] : result.report;
    const reportKey = await storage.put(Buffer.from(reportText, 'utf8'), { contentType: 'application/json' });

    await prisma.performanceAudit.updateMany({
      where: runnableQualityAttempt(claim),
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        performanceScore: metrics.performanceScore,
        accessibilityScore: metrics.accessibilityScore,
        bestPracticesScore: metrics.bestPracticesScore,
        seoScore: metrics.seoScore,
        fcpMs: metrics.fcpMs, lcpMs: metrics.lcpMs, tbtMs: metrics.tbtMs,
        cls: metrics.cls, siMs: metrics.siMs,
        reportKey,
      },
    });
    await settleUsage(prisma, claim, startedAt);
  } catch (error) {
    if (signal?.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    log('ERROR', 'audit-crashed: ' + message);
    await prisma.performanceAudit.updateMany({
      where: runnableQualityAttempt(claim),
      data: { status: 'FAILED', completedAt: new Date(), errorCode: 'audit-failed' },
    }).catch(() => {});
    await settleUsage(prisma, claim, startedAt).catch(() => {});
  } finally {
    signal?.removeEventListener('abort', stopChrome);
    stopChrome();
    await closing;
  }
}

async function settleUsage(prisma: PrismaClient, claim: AuditClaim, startedAt: number): Promise<void> {
  if (!claim.runKey || suiteAttempt(claim)) return;
  const project = await prisma.project.findUnique({ where: { id: claim.projectId }, select: { organizationId: true } });
  if (!project?.organizationId) return;
  const elapsedSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
  await prisma.meteredRun.updateMany({
    where: { organizationId: project.organizationId, runKey: claim.runKey, completedAt: null },
    data: { browserSeconds: elapsedSeconds, completedAt: new Date() },
  });
}
