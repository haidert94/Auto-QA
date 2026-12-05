// Ejecuta UN TestRun: carga escenario y entorno, genera un spec con arnés
// (filtro de requests + baseURL), escribe los archivos en un directorio
// temporal, lanza `playwright test` como subproceso con el reporter JSON,
// parsea el resultado y persiste TestResult. El trace.zip se sube al
// ScreenshotStorage (local o S3) con la misma clave opaca hex-32.
//
// Un run = un escenario (fase 6.3). El batch queda para una iteración
// posterior.

import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import type { Prisma, PrismaClient } from '@prisma/client';
import { buildBrowserstackWsEndpoint, generateHarnessedSpec, generatePlaywrightConfig, generateSharedSteps, readAutomationSteps, readRunMocks, SHARED_STEPS_FILENAME, type HarnessEnvironment } from '../../api/src/scenarios/playwright-generator';
import { SecretCipher } from '../../api/src/commerce/secret-cipher';
import { scenarioRunEnvironmentError } from '../../api/src/runs/environment-policy';
import { validationScopeSignature } from '../../api/src/runs/validation-scope';
import { RUN_CANCELED_BY_USER, RUN_STOP_REQUESTED } from '../../api/src/runs/run-cancellation';
import { readPreparedAutomation, type PreparedAutomation } from '../../api/src/scenarios/automation-agent';
import { readFrameRepair } from '../../api/src/scenarios/frame-repair-agent';
import { FAILED_STEP_FILENAME, FRAME_REPAIR_FILENAME, LIVE_ELEMENTS_FILENAME } from '../../api/src/scenarios/frame-diagnostics-source';
import { proposeSelectorRepair, readFailedStep, serializeSelectorRepair, type InventorySource, type SelectorRepair } from '../../api/src/scenarios/selector-repair-agent';
import { buildElementInventoryContext, buildLiveInventoryContext, latestExploration, readLiveElements } from '../../api/src/automation/element-inventory';
import type { EvidenceManifest } from '../../api/src/runs/evidence-types';
import { diagnoseFailure, serializeDiagnosis, readDiagnosis, type FailureCategory } from '../../api/src/runs/failure-diagnosis';
import { applyFlakiness, DEFAULT_FLAKINESS_CONFIG, type FlakinessResultSample, type FlakinessState } from '../../api/src/runs/flakiness-tracker';
import { diagnosisSuggestsSelectorRepair, recommendRepair, serializeRepair, isStrategyAutomatable, type RepairStrategy } from '../../api/src/runs/repair-registry';
import { provisionFixture, readFixtureSteps, type FixtureStep } from '../../api/src/data-fixtures/provisioner';
import { recordSemanticSnapshot } from '../../api/src/runs/semantic-snapshot-store';
import { sha256 } from '../../api/src/runs/visual-baseline-store';
import { isManualScenario, MANUAL_SCENARIO_MESSAGE } from '../../api/src/scenarios/scenario-tags';
import { type ScreenshotStorage } from './screenshot-storage';

export type ExecutionClaim = {
  id: string;
  projectId: string;
  scenarioId: string | null;
  environmentId: string | null;
  runKey: string | null;
  targetBrowser: string | null;
  targetDevice: string | null;
  targetProvider: string | null;
  automation?: unknown;
  writeAuthorizationAt?: Date | null;
  autoRepair?: boolean | null;
};

function resolveWsEndpoint(claim: ExecutionClaim): { wsEndpoint: string | null; error: string | null } {
  const provider = (claim.targetProvider ?? 'LOCAL').toUpperCase();
  if (provider === 'LOCAL') return { wsEndpoint: null, error: null };
  if (provider === 'BROWSERSTACK') {
    const userName = process.env.AUTOQA_BROWSERSTACK_USERNAME?.trim();
    const accessKey = process.env.AUTOQA_BROWSERSTACK_ACCESS_KEY?.trim();
    if (!userName || !accessKey) {
      return { wsEndpoint: null, error: 'provider-not-configured' };
    }
    const wsEndpoint = buildBrowserstackWsEndpoint({
      userName, accessKey,
      browser: claim.targetBrowser,
      device: claim.targetDevice,
      projectName: 'AutoQA',
      buildName: 'autoqa-' + (process.env.AUTOQA_BROWSERSTACK_BUILD ?? new Date().toISOString().slice(0, 10)),
      sessionName: 'run-' + claim.id.slice(0, 8),
    });
    return { wsEndpoint, error: null };
  }
  return { wsEndpoint: null, error: 'provider-not-supported' };
}

type Logger = (level: 'INFO' | 'WARN' | 'ERROR', detail: string) => void;

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
}

function isStorageStateExpired(expiresAt: Date | null | undefined): boolean {
  if (!expiresAt) return false;
  return expiresAt.getTime() <= Date.now();
}

function toHarnessPaths(value: unknown): HarnessEnvironment['allowedPaths'] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is HarnessEnvironment['allowedPaths'][number] =>
    typeof entry === 'string' || (!!entry && typeof entry.host === 'string' && typeof entry.path === 'string'));
}

export async function runTestRun(
  prisma: PrismaClient,
  claim: ExecutionClaim,
  storage: ScreenshotStorage,
  log: Logger = () => {},
): Promise<void> {
  const startedAt = Date.now();
  let workdir: string | undefined;
  const shouldStop = async () => {
    const current = await prisma.testRun.findUnique({
      where: { id: claim.id }, select: { status: true, errorCode: true },
    });
    return !current || current.status !== 'RUNNING' || current.errorCode === RUN_STOP_REQUESTED;
  };
  const fail = (code: string, message: string) => finishRun(prisma, claim, startedAt,
    { status: 'FAILED', errorCode: code }, { status: 'BLOCKED', errorMessage: message.slice(0, 4000) });
  const finishStopped = () => finishRun(prisma, claim, startedAt, {});
  try {
    if (await shouldStop()) {
      await finishStopped();
      return;
    }
    if (!claim.scenarioId || !claim.environmentId) {
      await fail('missing-scenario-or-environment', 'scenarioId y environmentId son requeridos.');
      return;
    }

    const scenario = await prisma.testScenario.findUnique({
      where: { id: claim.scenarioId },
      select: { id: true, title: true, steps: true, expectedResult: true, tags: true },
    });
    if (!scenario) {
      await fail('scenario-missing', 'El escenario fue borrado.');
      return;
    }

    if (isManualScenario(scenario)) {
      await fail('manual-scenario', MANUAL_SCENARIO_MESSAGE);
      return;
    }

    const environment = await prisma.environment.findUnique({
      where: { id: claim.environmentId, projectId: claim.projectId },
      select: {
        type: true, baseUrl: true, allowedHosts: true, allowedPaths: true, excludedPaths: true,
        authorizationConfirmed: true, authorizedAt: true, readOnly: true, prohibitedActions: true,
        storageStateCipher: true, storageStateExpiresAt: true, networkMocks: true,
      },
    });
    if (!environment) {
      await fail('environment-missing', 'El entorno fue borrado.');
      return;
    }
    const environmentError = scenarioRunEnvironmentError(environment);
    if (environmentError) {
      await fail('environment-unauthorized', environmentError);
      return;
    }
    const currentAuthorization = environment.readOnly ? null : environment.authorizedAt?.getTime();
    if ((claim.writeAuthorizationAt?.getTime() ?? null) !== currentAuthorization) {
      await fail('environment-mode-changed', 'La autorización del entorno cambió después de encolar la prueba.');
      return;
    }

    const validationScope = claim.automation && typeof claim.automation === 'object'
      && 'validationScopeSignature' in claim.automation ? claim.automation.validationScopeSignature : null;
    if (validationScope && validationScope !== validationScopeSignature(environment)) {
      await fail('validation-scope-changed', 'El entorno cambió después de iniciar la validación.');
      return;
    }

    const prepared = readPreparedAutomation(claim.automation);
    if (claim.automation && !prepared) {
      await fail('invalid-automation', 'No se pudo recuperar la automatización de esta ejecución.');
      return;
    }
    const steps = prepared?.steps ?? readAutomationSteps(scenario.steps);

    const harness: HarnessEnvironment = {
      baseUrl: environment.baseUrl,
      allowedHosts: toStringArray(environment.allowedHosts),
      allowedPaths: toHarnessPaths(environment.allowedPaths),
      excludedPaths: toHarnessPaths(environment.excludedPaths),
      allowWrites: !environment.readOnly,
      mocks: readRunMocks(environment.networkMocks),
    };
    const targetBrowser = claim.targetBrowser ?? 'CHROMIUM';

    // Directorio de trabajo aislado; limpiamos al final (éxito o error).
    workdir = await mkdtemp(join(tmpdir(), 'autoqa-run-'));
    const outputDir = join(workdir, 'playwright-output');
    const specPath = join(workdir, 'scenario.spec.ts');
    const configPath = join(workdir, 'playwright.config.ts');
    await mkdir(outputDir, { recursive: true });

    // storageState importado: materializamos el blob descifrado dentro del
    // workdir para que Playwright lo lea con test.use({ storageState }). Vive
    // solo lo que dura este run; se borra con el workdir. No logueamos su
    // contenido ni su ruta en logs operativos.
    let storageStatePath: string | null = null;
    if (environment.storageStateCipher && !isStorageStateExpired(environment.storageStateExpiresAt)) {
      try {
        const plaintext = new SecretCipher().decrypt(environment.storageStateCipher);
        // Validación mínima: debe parsear como JSON. Si está corrupto o fue
        // cifrado con otra clave, lo ignoramos y seguimos sin sesión.
        JSON.parse(plaintext);
        storageStatePath = join(workdir, 'storage-state.json');
        await writeFile(storageStatePath, plaintext, { encoding: 'utf8' });
        log('INFO', 'sesión reusable aplicada');
      } catch {
        log('WARN', 'sesión reusable ignorada: no se pudo descifrar o parsear');
        storageStatePath = null;
      }
    } else if (environment.storageStateCipher) {
      log('INFO', 'sesión reusable expirada; tests correrán sin ella');
    }

    const spec = generateHarnessedSpec({
      id: scenario.id, title: prepared?.title ?? scenario.title, expectedResult: scenario.expectedResult, steps,
    }, harness, {
      browser: targetBrowser, device: claim.targetDevice, sharedSteps: !!prepared,
      storageStatePath,
    });
    const sharedSteps = prepared ? generateSharedSteps(steps) : null;
    if (validationScope) {
      const ts = await import('typescript');
      const hasSyntaxError = [spec, sharedSteps ?? ''].some(source =>
        ts.transpileModule(source, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022 } })
          .diagnostics?.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error));
      if (hasSyntaxError) {
        await fail('validation-compile-error', 'El código generado contiene un error de sintaxis TypeScript.');
        return;
      }
    }
    await writeFile(specPath, spec, { encoding: 'utf8' });
    if (sharedSteps !== null) await writeFile(join(workdir, SHARED_STEPS_FILENAME), sharedSteps, 'utf8');
    const { wsEndpoint, error: providerError } = resolveWsEndpoint({ ...claim, targetBrowser });
    if (providerError) {
      await fail(providerError, 'El proveedor ' + (claim.targetProvider ?? '') + ' no está disponible.');
      return;
    }
    await writeFile(configPath, generatePlaywrightConfig({
      outputDir, browser: targetBrowser, wsEndpoint,
    }), { encoding: 'utf8' });

    // Baseline visual: si hay uno para (scenario, entorno) con imagen, lo
    // dejamos como baseline.png en el workdir para que el afterEach del spec
    // lo compare con pixelmatch (diff con tolerancia). Sin baseline/imagen,
    // el spec no genera diff y el worker cae a la comparación por hash.
    if (claim.scenarioId) {
      try {
        const baseline = await prisma.scenarioVisualBaseline.findFirst({
          where: { scenarioId: claim.scenarioId, environmentId: claim.environmentId },
          select: { imageKey: true },
        });
        if (baseline?.imageKey && /^[0-9a-f]{32}$/.test(baseline.imageKey)) {
          const bytes = await storage.get(baseline.imageKey).catch(() => null);
          if (bytes) await writeFile(join(workdir, 'baseline.png'), bytes);
        }
      } catch { /* sin baseline descargable: el diff se omite. */ }
    }

    // Bucle de reintento guiado por el diagnóstico (Entrega 5 del loop de
    // autoreparación). Un intento normal + hasta uno más si el flag
    // AUTOQA_AUTO_RETRY=1 está activo y la estrategia es ejecutable por el
    // runner. El workdir se reutiliza entre intentos; Playwright pisa su
    // trace/screenshots/report y autoqa-semantic.json, de modo que la
    // evidencia final siempre refleja el último intento.
    // Tope de intentos FIJO: 1 inicial + 1 reintento. No consulta
    // RepairStrategy.maxRetries (p. ej. retry-with-backoff recomienda 2): esa
    // recomendación se persiste para la UI y un orquestador futuro, pero el
    // bucle inline de hoy reintenta a lo sumo una vez. Al ampliar la
    // auto-reparación, honrar maxRetries aquí.
    const MAX_ATTEMPTS = 2;
    const repairAttempts: Array<Record<string, unknown>> = [];
    let extraEnv: Record<string, string> = {};
    let attemptIndex = 0;
    let lastSummary: ReturnType<typeof summariseReport> | null = null;
    let lastEvidence: Awaited<ReturnType<typeof uploadEvidence>> | null = null;
    let lastProviderSessionUrl: string | null = null;
    let lastDiagnosisPayload: Prisma.InputJsonValue | undefined;
    let lastRepair: RepairStrategy | null = null;
    while (attemptIndex < MAX_ATTEMPTS) {
      attemptIndex++;
      if (await shouldStop()) { await finishStopped(); return; }
      const outcome = await spawnPlaywright(workdir, configPath, log, shouldStop, extraEnv);
      if (await shouldStop()) { await finishStopped(); return; }
      const report = await readReport(workdir).catch(() => null);
      const summary = summariseReport(report, outcome.exitCode);
      const evidenceInfo = await uploadEvidence(workdir, report, storage, summary.status, log);
      const providerSessionUrl = extractProviderSessionUrl(report, claim.targetProvider);
      lastSummary = summary;
      lastEvidence = evidenceInfo;
      lastProviderSessionUrl = providerSessionUrl;
      lastDiagnosisPayload = undefined;
      lastRepair = null;
      if (summary.status === 'FAILED' || summary.status === 'BLOCKED') {
        const diagnosis = diagnoseFailure({
          status: summary.status,
          errorMessage: summary.errorMessage ?? null,
          errorCode: summary.errorCode,
          durationMs: summary.durationMs,
          hasTrace: Boolean(evidenceInfo.evidence?.trace),
          hasScreenshots: Boolean(evidenceInfo.evidence?.screenshots?.length),
        });
        // Reparación de selector: solo se consulta el inventario cuando el
        // diagnóstico lo justifica (gate en repair-registry), y la propuesta
        // se persiste para que la interfaz la muestre. No se aplica aquí:
        // repair-selector está fuera de RUNNER_EXECUTABLE a propósito.
        // Sin automatización preparada no hay locator que reescribir, así que
        // tampoco se busca.
        const seeksSelectorRepair = !!prepared && diagnosisSuggestsSelectorRepair(diagnosis);
        const selectorRepair = seeksSelectorRepair && prepared
          ? await proposeSelectorRepairFor(prisma, claim, workdir, scenario, prepared, log)
          : null;
        const repair = recommendRepair(diagnosis, {
          // Solo se informa cuando se buscó de verdad: si no se consultó el
          // inventario el valor queda undefined y la recomendación es la
          // histórica. Ver RepairContext en repair-registry.ts.
          selectorRepairAvailable: seeksSelectorRepair ? !!selectorRepair : undefined,
        });
        lastRepair = repair;
        repairAttempts.push({
          attempt: attemptIndex,
          status: summary.status,
          category: diagnosis.category,
          confidence: diagnosis.confidence,
          strategy: repair.strategy,
          errorMessage: summary.errorMessage?.slice(0, 500) ?? null,
        });
        lastDiagnosisPayload = {
          ...serializeDiagnosis(diagnosis),
          repair: {
            ...serializeRepair(repair),
            attempts: repairAttempts.slice(),
            ...(selectorRepair ? { selector: serializeSelectorRepair(selectorRepair) } : {}),
          },
        } as unknown as Prisma.InputJsonValue;
      }

      if (summary.status === 'PASSED' || summary.status === 'SKIPPED') break;
      if (attemptIndex >= MAX_ATTEMPTS) break;
      // El flag puede llegar por env del worker o por el propio TestRun
      // (botón "Reintentar con estrategia"). Combinamos ambos para no exigir
      // encender el worker en modo auto-repair globalmente.
      const perRunEnv = { ...process.env, AUTOQA_AUTO_RETRY: claim.autoRepair ? '1' : (process.env.AUTOQA_AUTO_RETRY ?? '0') };
      if (!lastRepair || !isStrategyAutomatable(lastRepair.strategy, perRunEnv)) break;

      // regenerate-data: busca un DataFixture del escenario+entorno y lo
      // provisiona antes del reintento. Si no hay fixture, degrada: ningún
      // retry puede regenerar datos sin pasos declarativos.
      if (lastRepair.strategy === 'regenerate-data') {
        if (!claim.scenarioId || !claim.environmentId) break;
        const provisioned = await maybeProvisionDataFixture(prisma, claim.scenarioId, claim.environmentId, log);
        if (!provisioned) break;
      }

      extraEnv = buildRepairEnv(lastRepair);
      const backoff = Math.min(lastRepair.backoffMs, 60000);
      log('INFO', `auto-repair: strategy=${lastRepair.strategy} backoffMs=${backoff}`);
      if (backoff > 0) await new Promise(resolve => setTimeout(resolve, backoff));
    }

    // Snapshot semántico mejor-esfuerzo (lo escribe el test.afterEach del spec).
    // Refleja el último intento porque el archivo se sobreescribe.
    let semanticRaw: unknown = null;
    try {
      const text = await readFile(join(workdir, 'autoqa-semantic.json'), 'utf8');
      semanticRaw = JSON.parse(text);
    } catch { /* ausente o inválido: la captura es opcional. */ }

    // Screenshot visual del último intento. finishRun compara el hash con el
    // baseline para componer evidence.visual. Solo subimos el PNG cuando se va a
    // referenciar: si el hash coincide con el baseline actual ('unchanged'), el
    // baseline ya tiene su imagen y subir otra sería un blob huérfano — una
    // subida por CADA run verde. En first-baseline y changed sí se usa (la
    // aprobación manual adopta la imagen del 'changed' desde evidence.visual).
    let visualHash: string | null = null;
    let visualImageKey: string | null = null;
    let visualDiffRatio: number | null = null;
    let visualDiffImageKey: string | null = null;
    try {
      const bytes = await readFile(join(workdir, 'autoqa-visual.png'));
      visualHash = sha256(bytes);
      let baselineHash: string | null = null;
      if (claim.scenarioId) {
        try {
          const baseline = await prisma.scenarioVisualBaseline.findFirst({
            where: { scenarioId: claim.scenarioId, environmentId: claim.environmentId },
            select: { hash: true },
          });
          baselineHash = baseline?.hash ?? null;
        } catch { /* baseline no legible: lo tratamos como que falta y subimos. */ }
      }
      if (baselineHash !== visualHash) {
        visualImageKey = await storage.put(bytes, { contentType: 'image/png' }).catch(() => null);
      }
      // Diff con tolerancia (pixelmatch) producido por el afterEach, si hubo baseline.
      try {
        const diffJson = JSON.parse(await readFile(join(workdir, 'autoqa-visual-diff.json'), 'utf8'));
        if (typeof diffJson?.diffRatio === 'number') {
          visualDiffRatio = Math.min(1, Math.max(0, diffJson.diffRatio));
          const diffBytes = await readFile(join(workdir, 'autoqa-visual-diff.png')).catch(() => null);
          if (diffBytes) visualDiffImageKey = await storage.put(diffBytes, { contentType: 'image/png' }).catch(() => null);
        }
      } catch { /* sin diff: se usa el hash. */ }
    } catch { /* captura visual opcional. */ }

    if (!lastSummary || !lastEvidence) { await fail('worker-crashed', 'no-attempt-completed'); return; }
    await finishRun(prisma, claim, startedAt, {
      status: lastSummary.status === 'PASSED' ? 'COMPLETED' : 'FAILED',
      errorCode: lastSummary.status === 'PASSED' ? null : (lastSummary.errorCode ?? 'test-failed'),
      specText: spec,
      providerSessionUrl: lastProviderSessionUrl,
      targetBrowser,
    }, {
      status: lastSummary.status,
      durationMs: lastSummary.durationMs,
      errorMessage: lastSummary.errorMessage?.slice(0, 4000) ?? null,
      evidenceKey: lastEvidence.evidenceKey,
      evidence: lastEvidence.evidence as unknown as Prisma.InputJsonValue,
      diagnosis: lastDiagnosisPayload,
    }, semanticRaw ? { rawSnapshot: semanticRaw, steps } : undefined,
      visualHash ? { hash: visualHash, imageKey: visualImageKey, diffRatio: visualDiffRatio, diffImageKey: visualDiffImageKey } : null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('ERROR', 'worker-crashed: ' + message);
    await fail('worker-crashed', message);
  } finally {
    if (workdir) await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}

type SpawnOutcome = { exitCode: number | null };

function spawnPlaywright(workdir: string, configPath: string, log: Logger, shouldStop: () => Promise<boolean>, extraEnv: Record<string, string> = {}): Promise<SpawnOutcome> {
  return new Promise((resolvePromise, rejectPromise) => {
    const windows = process.platform === 'win32';
    const cli = require.resolve('@playwright/test/cli');
    const modules = resolve(dirname(require.resolve('@playwright/test/package.json')), '../..');
    // La configuración del run se carga desde un directorio temporal fuera de node_modules.
    const nodePath = [modules, process.env.NODE_PATH].filter(Boolean).join(delimiter);
    const child = spawn(process.execPath, [cli, 'test', '--config', resolve(configPath)], {
      cwd: workdir,
      env: { ...process.env, NODE_PATH: nodePath, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: !windows,
    });
    child.stdout.resume();
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-800); });
    let closed = false;
    let poll: NodeJS.Timeout | undefined;
    let forceStop: NodeJS.Timeout | undefined;

    function terminate(signal: NodeJS.Signals) {
      if (closed || !child.pid) return;
      if (windows) {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, error => {
          if (error && !closed) child.kill('SIGTERM');
        });
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(signal);
      }
    }

    async function checkStop() {
      try {
        if (await shouldStop()) {
          log('INFO', 'Solicitud de detener Playwright recibida.');
          terminate('SIGTERM');
          if (!closed && !windows) forceStop = setTimeout(() => terminate('SIGKILL'), 3000);
          return;
        }
      } catch {
        log('WARN', 'No se pudo consultar la solicitud de detener Playwright.');
      }
      if (!closed) poll = setTimeout(() => void checkStop(), 1000);
    }

    function cleanup() {
      closed = true;
      clearTimeout(timeout);
      clearTimeout(poll);
      clearTimeout(forceStop);
    }

    const timeout = setTimeout(() => {
      log('WARN', 'Playwright excedió 10 minutos; forzando kill.');
      terminate('SIGKILL');
    }, 10 * 60 * 1000);
    poll = setTimeout(() => void checkStop(), 1000);
    child.once('error', error => { cleanup(); rejectPromise(error); });
    child.once('close', exitCode => {
      cleanup();
      if (stderr) log('WARN', 'stderr: ' + stderr);
      resolvePromise({ exitCode });
    });
  });
}

async function readReport(workdir: string): Promise<any | null> {
  try {
    const raw = await readFile(join(workdir, 'report.json'), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function summariseReport(report: any, exitCode: number | null): { status: 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED'; durationMs: number | null; errorMessage: string | null; errorCode: string | null } {
  const specs = report?.suites?.flatMap((s: any) => s?.specs ?? []) ?? [];
  const spec = specs[0];
  const test = spec?.tests?.[0];
  const result = test?.results?.[0];
  if (!result) {
    return {
      status: 'BLOCKED',
      durationMs: null,
      errorMessage: exitCode === 0 ? 'Sin resultados en el reporte.' : `playwright exit ${exitCode}`,
      errorCode: 'no-results',
    };
  }
  const durationMs = typeof result.duration === 'number' ? Math.round(result.duration) : null;
  const errorMessage = result.error?.message ?? result.errors?.[0]?.message ?? null;
  switch (result.status) {
    case 'passed':
      return { status: 'PASSED', durationMs, errorMessage: null, errorCode: null };
    case 'skipped':
      return { status: 'SKIPPED', durationMs, errorMessage: null, errorCode: null };
    case 'timedOut':
      return { status: 'FAILED', durationMs, errorMessage: errorMessage ?? 'timeout', errorCode: 'timeout' };
    case 'interrupted':
      return { status: 'BLOCKED', durationMs, errorMessage: errorMessage ?? 'interrupted', errorCode: 'interrupted' };
    default:
      return { status: 'FAILED', durationMs, errorMessage: errorMessage ?? 'failed', errorCode: 'failed' };
  }
}

export function extractProviderSessionUrl(report: any, provider: string | null): string | null {
  if (!provider || provider.toUpperCase() === 'LOCAL') return null;
  // BrowserStack adjunta la URL de la sesión en los stdout/stderr del test
  // con un prefijo bs:// o la emite como attachment. Acá miramos los
  // attachments buscando una URL dashboard.browserstack.com.
  const attachments: any[] = report?.suites?.flatMap((s: any) =>
    s?.specs?.flatMap((spec: any) =>
      spec?.tests?.flatMap((t: any) =>
        t?.results?.flatMap((r: any) => r?.attachments ?? []) ?? []) ?? []) ?? []) ?? [];
  for (const attachment of attachments) {
    if (typeof attachment?.body !== 'string') continue;
    for (const candidate of attachment.body.match(/https:\/\/[^\s"'<>]+/gi) ?? []) {
      const url = URL.parse(candidate);
      if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) continue;
      if (url.hostname !== 'browserstack.com' && !url.hostname.endsWith('.browserstack.com')) continue;
      if (/^\/sessions\/[a-f0-9-]+\/?$/i.test(url.pathname)) return url.origin + url.pathname;
    }
  }
  return null;
}

function flatAttachments(report: any): any[] {
  return report?.suites?.flatMap((s: any) =>
    s?.specs?.flatMap((spec: any) =>
      spec?.tests?.flatMap((t: any) =>
        t?.results?.flatMap((r: any) => r?.attachments ?? []) ?? []) ?? []) ?? []) ?? [];
}

// Lee los screenshots manuales que el spec escribió a workdir/screenshots/
// (uno por paso, nombrados step-N-verb.png). Devuelve un array ordenado por N.
async function readStepScreenshots(workdir: string): Promise<Array<{ step: number; action: string; path: string }>> {
  try {
    const dir = join(workdir, 'screenshots');
    const entries = await readdir(dir);
    const items: Array<{ step: number; action: string; path: string }> = [];
    for (const name of entries) {
      const match = /^step-(\d+)-(.+)\.png$/i.exec(name);
      if (!match) continue;
      items.push({ step: Number(match[1]), action: match[2], path: join(dir, name) });
    }
    items.sort((a, b) => a.step - b.step);
    return items;
  } catch {
    return [];
  }
}

// Sube trace.zip + video.webm (si existe) + screenshots por paso al storage.
// Devuelve el manifiesto JSON para TestResult.evidence y el evidenceKey legacy
// (hex32 del trace zip) para compatibilidad con clientes antiguos.
async function uploadEvidence(
  workdir: string,
  report: any,
  storage: ScreenshotStorage,
  status: 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED',
  log: Logger,
): Promise<{ evidence: EvidenceManifest | null; evidenceKey: string | null }> {
  const attachments = flatAttachments(report);
  const manifest: EvidenceManifest = { trace: null, video: null, screenshots: [] };

  // Trace
  const trace = attachments.find(a => a?.name === 'trace' && typeof a.path === 'string');
  if (trace?.path) {
    try {
      const bytes = await readFile(trace.path);
      manifest.trace = await storage.put(bytes, { contentType: 'application/zip' });
    } catch (error) {
      log('WARN', 'No se pudo subir el trace: ' + (error instanceof Error ? error.message : String(error)));
    }
  }

  // Video (solo cuando retain-on-failure dispara; es un .webm en attachments)
  const video = attachments.find(a => a?.name === 'video' && typeof a.path === 'string');
  if (video?.path) {
    try {
      const bytes = await readFile(video.path);
      manifest.video = await storage.put(bytes, { contentType: 'video/webm' });
    } catch (error) {
      log('WARN', 'No se pudo subir el video: ' + (error instanceof Error ? error.message : String(error)));
    }
  }

  // Screenshots por paso (los que el spec capturó con page.screenshot).
  const steps = await readStepScreenshots(workdir);
  for (const item of steps) {
    try {
      const bytes = await readFile(item.path);
      const key = await storage.put(bytes, { contentType: 'image/png' });
      manifest.screenshots.push({ step: item.step, action: item.action, key, status: 'pass' });
    } catch (error) {
      log('WARN', 'No se pudo subir screenshot paso ' + item.step + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }

  // Si falló, sube además el screenshot automático (test-failed-*.png entre attachments).
  if (status === 'FAILED') {
    const failShots = attachments.filter(a => a?.name === 'screenshot' && typeof a.path === 'string');
    const lastStep = manifest.screenshots.reduce((max, s) => Math.max(max, s.step), 0);
    let offset = 1;
    for (const shot of failShots) {
      try {
        const bytes = await readFile(shot.path);
        const key = await storage.put(bytes, { contentType: 'image/png' });
        manifest.screenshots.push({ step: lastStep + offset, action: 'failure', key, status: 'fail' });
        offset += 1;
      } catch (error) {
        log('WARN', 'No se pudo subir screenshot de fallo: ' + (error instanceof Error ? error.message : String(error)));
      }
    }
  }

  if (status === 'FAILED') {
    try {
      const diagnostics = await readFile(join(workdir, FRAME_REPAIR_FILENAME), 'utf8');
      const repair = readFrameRepair(JSON.parse(diagnostics));
      if (repair) manifest.frameRepair = repair;
    } catch { /* La ejecución puede no tener un diagnóstico de marcos. */ }
  }

  // Auditoría axe-core, opt-in a nivel de worker (requiere @axe-core/playwright
  // instalado). Si el archivo no existe o no se puede parsear, se omite.
  try {
    const raw = await readFile(join(workdir, 'autoqa-axe.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.engine === 'autoqa-axe@1' && Array.isArray(parsed.violations)) {
      manifest.axe = {
        engine: 'autoqa-axe@1',
        capturedAt: typeof parsed.capturedAt === 'string' ? parsed.capturedAt : new Date().toISOString(),
        url: typeof parsed.url === 'string' ? parsed.url.slice(0, 500) : undefined,
        violations: parsed.violations.slice(0, 200).map((v: any) => ({
          id: String(v.id ?? ''),
          impact: ['minor', 'moderate', 'serious', 'critical'].includes(v.impact) ? v.impact : null,
          help: String(v.help ?? ''),
          helpUrl: typeof v.helpUrl === 'string' ? v.helpUrl.slice(0, 500) : undefined,
          nodes: Array.isArray(v.nodes) ? v.nodes.slice(0, 20).map((n: any) => ({
            target: Array.isArray(n.target) ? n.target.slice(0, 5).map((t: any) => String(t).slice(0, 200)) : [],
            failureSummary: typeof n.failureSummary === 'string' ? n.failureSummary.slice(0, 500) : null,
          })) : [],
        })),
      };
    }
  } catch { /* El worker puede no tener axe o la URL puede no auditarse. */ }

  const hasAnything = manifest.trace || manifest.video || manifest.screenshots.length || manifest.frameRepair || manifest.axe;
  return { evidence: hasAnything ? manifest : null, evidenceKey: manifest.trace };
}

// Recalcula ScenarioFlakiness leyendo la ventana de resultados recientes del
// escenario (ordenada por `createdAt`, con `id` de desempate) y aplicando el
// motor puro. Corre TRAS el COMMIT del TestResult (ya visible) y de forma
// mejor-esfuerzo: un fallo aquí no revierte el run.
// Junta las tres piezas que el proponedor de reparación de selector necesita
// y que solo el runner tiene a mano: qué paso estaba en curso al fallar (lo
// escribe el propio spec), el inventario de la última exploración del entorno,
// y la prosa del escenario. Mejor-esfuerzo de principio a fin: cualquier pieza
// que falte significa que no hay propuesta, nunca que el run falle distinto.
//
// Lo que NO hace, y es deliberado: no busca el paso por el mensaje de error de
// Playwright. Ese mensaje trae el locator, no el ordinal, y dos pasos pueden
// compartir locator. Sin el archivo del spec no se propone nada.
async function proposeSelectorRepairFor(
  prisma: PrismaClient,
  claim: ExecutionClaim,
  workdir: string,
  scenario: { id: string; steps: unknown },
  automation: PreparedAutomation,
  log: Logger,
): Promise<SelectorRepair | null> {
  try {
    const raw = await readFile(join(workdir, FAILED_STEP_FILENAME), 'utf8').catch(() => null);
    const failedOrdinal = raw ? readFailedStep(JSON.parse(raw)) : null;
    if (!failedOrdinal) return null;

    // Primero la página del fallo; el inventario de exploración es el plan B.
    // Un locator comprobado contra la página viva no necesita que nadie
    // juzgue si el mapa estaba al día, y además cubre los elementos que
    // ninguna exploración vio porque solo aparecen dentro del flujo.
    const live = await readFile(join(workdir, LIVE_ELEMENTS_FILENAME), 'utf8')
      .then(text => readLiveElements(JSON.parse(text)))
      .catch(() => [] as ReturnType<typeof readLiveElements>);
    let inventory = live.length ? buildLiveInventoryContext(live) : '';
    let inventorySource: InventorySource = { kind: 'live-page', capturedAt: new Date() };
    if (!inventory) {
      const exploration = await latestExploration(prisma, claim.projectId, claim.environmentId);
      if (!exploration) return null;
      inventory = buildElementInventoryContext(exploration.pages);
      inventorySource = { kind: 'exploration', id: exploration.id, finishedAt: exploration.finishedAt };
    }

    const repair = proposeSelectorRepair({
      scenarioId: scenario.id,
      automation,
      source: readAutomationSteps(scenario.steps),
      failedOrdinal,
      inventory,
      inventorySource,
    });
    if (repair) {
      log('INFO', 'reparación de selector propuesta para el paso ' + repair.ordinal
        + ' (' + repair.evidence + ', ' + repair.source.kind + ')');
    }
    return repair;
  } catch (error) {
    log('WARN', 'no se pudo proponer reparación de selector: ' + (error instanceof Error ? error.message : String(error)));
    return null;
  }
}

// Busca un DataFixture asociado al par (scenarioId, environmentId) y lo
// provisiona. Devuelve true si el provisioner terminó OK y el reintento
// puede seguir; false si no hay fixture o hubo fallo (el bucle degrada).
async function maybeProvisionDataFixture(
  prisma: PrismaClient, scenarioId: string, environmentId: string, log: Logger,
): Promise<boolean> {
  try {
    const fixture = await prisma.dataFixture.findFirst({
      where: { scenarioId, environmentId }, select: { steps: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (!fixture) {
      log('INFO', 'auto-repair: regenerate-data sin DataFixture asociado; se salta el retry');
      return false;
    }
    const steps: FixtureStep[] = readFixtureSteps(fixture.steps);
    if (steps.length === 0) return false;
    const environment = await prisma.environment.findFirst({
      where: { id: environmentId }, select: {
        baseUrl: true, allowedHosts: true, allowedPaths: true, excludedPaths: true,
        authorizationConfirmed: true, readOnly: true,
      },
    });
    if (!environment?.baseUrl || !environment.authorizationConfirmed || environment.readOnly) {
      log('WARN', 'auto-repair: regenerate-data sin entorno autorizado escribible; se salta');
      return false;
    }
    const allowedHosts = Array.isArray(environment.allowedHosts)
      ? environment.allowedHosts.filter((h): h is string => typeof h === 'string') : [];
    const allowedPaths = Array.isArray(environment.allowedPaths)
      ? environment.allowedPaths.map(entry => typeof entry === 'string' ? entry : (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).path === 'string' ? (entry as Record<string, string>).path : null)).filter((x): x is string => !!x) : [];
    const excludedPaths = Array.isArray(environment.excludedPaths)
      ? environment.excludedPaths.map(entry => typeof entry === 'string' ? entry : (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).path === 'string' ? (entry as Record<string, string>).path : null)).filter((x): x is string => !!x) : [];
    const result = await provisionFixture(steps, {
      baseUrl: environment.baseUrl, allowedHosts, allowedPaths, excludedPaths,
    });
    if (!result.ok) {
      log('WARN', 'auto-repair: provision falló: ' + (result.error ?? 'unknown'));
      return false;
    }
    log('INFO', 'auto-repair: data fixture provisionado (' + result.results.length + ' pasos)');
    return true;
  } catch (error) {
    log('WARN', 'auto-repair: provision excepción: ' + (error instanceof Error ? error.message : String(error)));
    return false;
  }
}

// Reutilizable: lee evidence (Json) y devuelve el objeto o {}.
function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...value as Record<string, unknown> };
  return {};
}

type DbClient = PrismaClient | Prisma.TransactionClient;

// Lee el baseline visual actual y compone el objeto `evidence.visual` con el
// estado real (first-baseline/unchanged/changed) SIN escribir. La única
// escritura del baseline (first-baseline) se hace tras el COMMIT en
// `persistVisualBaseline`, para que un conflicto de escritura no aborte la
// transacción que persiste el TestRun/TestResult. `shouldCreate` indica si hay
// que crear el baseline después. En `changed` se preserva el anterior para que
// la aprobación manual lo renueve.
// Umbral de ratio de píxeles distintos sobre el que un cambio se considera
// 'changed'. Por debajo (antialiasing, subpíxel) se trata como 'unchanged'.
export const VISUAL_MAX_DIFF_RATIO = (() => {
  const v = Number(process.env.AUTOQA_VISUAL_MAX_DIFF_RATIO);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.01;
})();

/**
 * ¿Este ratio de píxeles distintos cuenta como un cambio visual de verdad?
 *
 * Está aquí fuera, y exportado, porque es la única regla del proyecto que
 * depende de cuántos píxeles dice pixelmatch que difieren. Si la prueba se
 * guardara el 0.01 por su cuenta, comprobaría su propia copia y no esta
 * decisión: el día que alguien mueva el umbral, la prueba seguiría verde.
 *
 * `null` es «no hubo comparación por píxeles» (sin baseline o sin las
 * dependencias en el worker). Ahí no se puede descartar nada como ruido, así
 * que cualquier diferencia de hash se trata como cambio.
 */
export function visualChangeExceedsTolerance(diffRatio: number | null): boolean {
  return diffRatio === null || diffRatio > VISUAL_MAX_DIFF_RATIO;
}

async function previewVisual(
  client: DbClient, scenarioId: string, environmentId: string | null, hash: string, imageKey: string | null,
  diffRatio: number | null, diffImageKey: string | null,
): Promise<{ audit: Record<string, unknown>; shouldCreate: boolean }> {
  const existing = await client.scenarioVisualBaseline.findFirst({
    where: { scenarioId, environmentId }, select: { hash: true },
  });
  const capturedAt = new Date().toISOString();
  const diffFields = diffRatio !== null
    ? { diffRatio, ...(diffImageKey ? { diffImageKey } : {}) }
    : {};
  if (!existing) {
    return { audit: { status: 'first-baseline', hash, imageKey: imageKey ?? undefined, capturedAt, ...diffFields }, shouldCreate: true };
  }
  if (existing.hash === hash) {
    return { audit: { status: 'unchanged', hash, imageKey: imageKey ?? undefined, capturedAt, ...diffFields }, shouldCreate: false };
  }
  // El hash difiere. Con comparación por píxeles disponible, un cambio por
  // debajo del umbral (ruido de render) se considera 'unchanged'; sin ella,
  // cualquier diferencia de hash es 'changed'.
  const changed = visualChangeExceedsTolerance(diffRatio);
  return {
    audit: {
      status: changed ? 'changed' : 'unchanged',
      hash, previousHash: existing.hash, imageKey: imageKey ?? undefined, capturedAt, ...diffFields,
    },
    shouldCreate: false,
  };
}

// Crea el baseline visual inicial. Idempotente frente a carreras: si otro run
// lo creó entre el preview y aquí, el índice único lo rechaza y el llamador lo
// absorbe con `.catch` (es mejor-esfuerzo, fuera de la transacción crítica).
async function persistVisualBaseline(client: DbClient, scenarioId: string, environmentId: string | null, hash: string, imageKey: string | null): Promise<void> {
  await client.scenarioVisualBaseline.create({ data: { scenarioId, environmentId, hash, imageKey } });
}

// Traducción de la estrategia de reparación a variables de entorno que el
// spec y el config de Playwright ya saben leer:
//   - retry-with-longer-timeout  → AUTOQA_EXTRA_TIMEOUT_MS: amplía el timeout global
//   - dismiss-dialogs-and-retry  → AUTOQA_DISMISS_DIALOGS=1: auto-dismiss de diálogos
//   - retry-with-backoff / retry-once-fresh-worker: solo esperar y relanzar
function buildRepairEnv(repair: RepairStrategy): Record<string, string> {
  switch (repair.strategy) {
    case 'retry-with-longer-timeout': return { AUTOQA_EXTRA_TIMEOUT_MS: '30000' };
    case 'dismiss-dialogs-and-retry': return { AUTOQA_DISMISS_DIALOGS: '1' };
    default: return {};
  }
}

async function refreshFlakiness(client: DbClient, scenarioId: string): Promise<void> {
  const windowSize = DEFAULT_FLAKINESS_CONFIG.windowSize;
  const results = await client.testResult.findMany({
    where: { scenarioId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: windowSize,
    select: { status: true, diagnosis: true },
  });
  if (results.length === 0) return;
  const samples: FlakinessResultSample[] = results
    .slice()
    .reverse()
    .map(record => {
      const diagnosis = readDiagnosis(record.diagnosis);
      const diagnosisCategory: FailureCategory | null = diagnosis ? diagnosis.category : null;
      const status = record.status as FlakinessResultSample['status'];
      return { status, diagnosisCategory };
    });
  const previous = await client.scenarioFlakiness.findUnique({ where: { scenarioId }, select: { state: true } });
  const previousState: FlakinessState = (previous?.state as FlakinessState) ?? 'ACTIVE';
  const snapshot = applyFlakiness(previousState, samples);
  const latest = samples[samples.length - 1];
  const now = new Date();
  const quarantinedAt = snapshot.state === 'QUARANTINED' && previousState !== 'QUARANTINED' ? now : undefined;
  const promotedAt = snapshot.state === 'ACTIVE' && previousState !== 'ACTIVE' ? now : undefined;
  await client.scenarioFlakiness.upsert({
    where: { scenarioId },
    create: {
      scenarioId,
      state: snapshot.state,
      score: snapshot.score,
      flips: snapshot.flips,
      consecutivePasses: snapshot.consecutivePasses,
      windowSize: snapshot.windowSize,
      lastResultStatus: latest.status,
      lastDiagnosisCategory: latest.diagnosisCategory,
      updatedAt: now,
      quarantinedAt: quarantinedAt ?? null,
      promotedAt: promotedAt ?? null,
    },
    update: {
      state: snapshot.state,
      score: snapshot.score,
      flips: snapshot.flips,
      consecutivePasses: snapshot.consecutivePasses,
      windowSize: snapshot.windowSize,
      lastResultStatus: latest.status,
      lastDiagnosisCategory: latest.diagnosisCategory,
      updatedAt: now,
      ...(quarantinedAt ? { quarantinedAt } : {}),
      ...(promotedAt ? { promotedAt } : {}),
    },
  });
}

async function finishRun(
  prisma: PrismaClient,
  claim: ExecutionClaim,
  startedAt: number,
  data: Pick<Prisma.TestRunUncheckedUpdateInput, 'status' | 'errorCode' | 'specText' | 'providerSessionUrl' | 'targetBrowser'>,
  result?: Omit<Prisma.TestResultUncheckedCreateInput, 'runId' | 'scenarioId'>,
  semantic?: { rawSnapshot: unknown; steps: ReadonlyArray<{ ordinal: number; action: string; data?: string | null }> },
  visual?: { hash: string; imageKey: string | null; diffRatio?: number | null; diffImageKey?: string | null } | null,
): Promise<void> {
  const completedAt = new Date();
  // Agregaciones derivadas a ejecutar DESPUÉS del COMMIT. Se recogen dentro de
  // la transacción (con la lectura ya hecha para `evidence.visual`) pero se
  // escriben fuera: un fallo en flakiness/snapshot/baseline (p.ej. conflicto de
  // escritura concurrente sobre ScenarioFlakiness) no debe abortar la
  // transacción que persiste TestRun/TestResult. En Postgres, una sentencia que
  // falla aborta la transacción entera; atrapar el error en JS no la recupera,
  // así que el `.catch` solo es seguro fuera de la transacción crítica.
  type DerivedAggregations = {
    scenarioId: string;
    environmentId: string | null;
    visual: { hash: string; imageKey: string | null; shouldCreate: boolean } | null;
    semantic?: { rawSnapshot: unknown; steps: ReadonlyArray<{ ordinal: number; action: string; data?: string | null }> };
  };

  // La transacción DEVUELVE las agregaciones a ejecutar después (no muta una
  // variable del closure: eso rompe el análisis de flujo de TS).
  const aggregate = await prisma.$transaction<DerivedAggregations | null>(async tx => {
    const [run] = await tx.$queryRaw<{ errorCode: string | null }[]>`
      SELECT "errorCode" FROM "TestRun" WHERE id = ${claim.id} AND status = 'RUNNING' FOR UPDATE
    `;
    if (!run) return null;
    const canceled = run.errorCode === RUN_STOP_REQUESTED;
    await tx.testRun.update({
      where: { id: claim.id },
      data: {
        ...(canceled ? { status: 'CANCELED', errorCode: RUN_CANCELED_BY_USER } : data),
        completedAt,
      },
    });
    let agg: DerivedAggregations | null = null;
    if (!canceled && result && claim.scenarioId) {
      // Solo LECTURA del baseline dentro de la transacción: compone
      // `evidence.visual` con el status real y persiste en el mismo registro sin
      // un segundo write. La escritura del baseline va tras el COMMIT.
      let resultData: typeof result = result;
      let visualPlan: { hash: string; imageKey: string | null; shouldCreate: boolean } | null = null;
      if (visual) {
        const preview = await previewVisual(tx, claim.scenarioId, claim.environmentId, visual.hash, visual.imageKey, visual.diffRatio ?? null, visual.diffImageKey ?? null).catch(() => null);
        if (preview) {
          const evidenceObj = parseJsonObject(result.evidence);
          const mergedEvidence = { ...evidenceObj, visual: preview.audit };
          resultData = { ...result, evidence: mergedEvidence as unknown as Prisma.InputJsonValue };
          visualPlan = { hash: visual.hash, imageKey: visual.imageKey, shouldCreate: preview.shouldCreate };
        }
      }
      await tx.testResult.create({ data: { ...resultData, runId: claim.id, scenarioId: claim.scenarioId } });
      agg = { scenarioId: claim.scenarioId, environmentId: claim.environmentId, visual: visualPlan, semantic };
    }
    if (!claim.runKey) return agg;
    const project = await tx.project.findUnique({ where: { id: claim.projectId }, select: { organizationId: true } });
    if (!project?.organizationId) return agg;
    await tx.meteredRun.updateMany({
      where: { projectId: claim.projectId, organizationId: project.organizationId, runKey: claim.runKey, completedAt: null },
      data: { browserSeconds: Math.max(1, Math.round((completedAt.getTime() - startedAt) / 1000)), completedAt },
    });
    return agg;
  });

  // Fuera de la transacción crítica: el TestResult ya está commiteado y visible.
  // Cada agregación falla de forma aislada sin revertir el run.
  if (aggregate) {
    if (aggregate.visual?.shouldCreate) {
      await persistVisualBaseline(prisma, aggregate.scenarioId, aggregate.environmentId, aggregate.visual.hash, aggregate.visual.imageKey).catch(() => null);
    }
    await refreshFlakiness(prisma, aggregate.scenarioId).catch(() => null);
    if (aggregate.semantic) {
      await recordSemanticSnapshot(prisma, {
        scenarioId: aggregate.scenarioId,
        environmentId: aggregate.environmentId,
        rawSnapshot: aggregate.semantic.rawSnapshot,
        steps: aggregate.semantic.steps,
      }).catch(() => null);
    }
  }
}
