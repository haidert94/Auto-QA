import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AssessmentType } from '@prisma/client';
import { projectScope, type Workspace } from '../commerce/workspace.guard';
import { DocumentsService } from '../documents/documents.service';
import { SCREENSHOT_READER, type ScreenshotReader } from '../exploration/screenshot-storage';
import { KEY_PATTERN } from '../exploration/s3-config';
import { normalizeUxReport } from '../ux/ux-evidence';
import { qualityError, readQualityResults, type AvailabilityCheck, type UxResultDetail } from './quality-results';
import { IcspService } from '../icsp/icsp.service';
import { computeIcsp } from '../icsp/icsp-calculator';
import { readQualitySuiteActivity } from '../scenarios/quality-suite-activity';
import { PrismaService } from '../prisma.service';
import { ACTIVE_RUN_STATUSES, REPORT_WHILE_RUNNING, REPORT_WITHOUT_RUNS } from '../runs/run-report-policy';
import { exportWorkGraph } from './work-graph';
import { readAutorepairOverview, type AutorepairOverview } from './autorepair-overview';
import { readRiskOverview, type RiskOverview } from './risk-overview';
import { readPrImpact, type PrImpactInput, type PrImpactReport } from './pr-impact';
import { readAccessibilityOverview, type AccessibilityOverview } from './accessibility-overview';
import { evaluateReleaseGate, type ReleaseGateReport } from './release-gate';
import { readAutoqaMetrics, type AutoQaMetrics } from './autoqa-metrics';

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentsService,
    private readonly icsp: IcspService,
    @Inject(SCREENSHOT_READER) private readonly evidence: ScreenshotReader,
  ) {}

  workGraph(projectId: string, workspace: Workspace) {
    return exportWorkGraph(this.prisma, projectId, workspace);
  }

  async quality(projectId: string, workspace: Workspace) {
    await this.ensureProject(projectId, workspace);
    return readQualityResults(this.prisma, projectId);
  }

  async autorepair(projectId: string, workspace: Workspace): Promise<AutorepairOverview> {
    await this.ensureProject(projectId, workspace);
    return readAutorepairOverview(this.prisma, projectId);
  }

  async risk(projectId: string, workspace: Workspace): Promise<RiskOverview> {
    await this.ensureProject(projectId, workspace);
    return readRiskOverview(this.prisma, projectId);
  }

  async prImpact(projectId: string, workspace: Workspace, input: PrImpactInput): Promise<PrImpactReport> {
    await this.ensureProject(projectId, workspace);
    return readPrImpact(this.prisma, projectId, input);
  }

  async accessibility(projectId: string, workspace: Workspace): Promise<AccessibilityOverview> {
    await this.ensureProject(projectId, workspace);
    return readAccessibilityOverview(this.prisma, projectId);
  }

  async autoqaMetrics(projectId: string, workspace: Workspace): Promise<AutoQaMetrics> {
    await this.ensureProject(projectId, workspace);
    return readAutoqaMetrics(this.prisma, projectId);
  }

  async getReleaseGateThresholds(projectId: string, workspace: Workspace) {
    await this.ensureProject(projectId, workspace);
    // `findUnique` devuelve una Promise (siempre truthy): sin `await`, el `??`
    // nunca aplica el fallback y el endpoint devuelve null cuando no hay gate.
    const row = await this.prisma.projectReleaseGate.findUnique({ where: { projectId } });
    return row ?? { projectId, minIpa: null, minIcsp: null, maxQuarantinedScenarios: null, maxFailureRate: null, maxCriticalAxe: null, updatedAt: null };
  }

  async setReleaseGateThresholds(projectId: string, workspace: Workspace, body: unknown) {
    await this.ensureProject(projectId, workspace);
    const dto = this.parseGateDto(body);
    return this.prisma.projectReleaseGate.upsert({
      where: { projectId },
      create: { projectId, ...dto },
      update: { ...dto },
    });
  }

  async evaluateReleaseGate(projectId: string, workspace: Workspace): Promise<ReleaseGateReport & { signals: Record<string, number | null>; thresholds: Record<string, number | null> }> {
    await this.ensureProject(projectId, workspace);
    const row = await this.prisma.projectReleaseGate.findUnique({ where: { projectId } });
    const thresholds = {
      minIpa: row?.minIpa ?? null,
      minIcsp: row?.minIcsp ?? null,
      maxQuarantinedScenarios: row?.maxQuarantinedScenarios ?? null,
      maxFailureRate: row?.maxFailureRate ?? null,
      maxCriticalAxe: row?.maxCriticalAxe ?? null,
    };
    const [ipa, icsp, quarantinedScenarios, failure, axe] = await Promise.all([
      this.prisma.qualityAssessment.findFirst({ where: { projectId, type: AssessmentType.READINESS }, orderBy: { createdAt: 'desc' }, select: { score: true } }),
      this.prisma.qualityAssessment.findFirst({ where: { projectId, type: AssessmentType.TEST_QUALITY }, orderBy: { createdAt: 'desc' }, select: { score: true } }),
      this.prisma.scenarioFlakiness.count({ where: { scenario: { projectId }, state: 'QUARANTINED' } }),
      this.computeRecentFailureRate(projectId),
      readAccessibilityOverview(this.prisma, projectId),
    ]);
    const criticalAxe = axe.rules.filter(r => r.impact === 'critical').length;
    const signals = {
      ipaScore: ipa?.score ?? null,
      icspScore: icsp?.score ?? null,
      quarantinedScenarios,
      failureRate: failure,
      criticalAxeFindings: criticalAxe,
    };
    return { ...evaluateReleaseGate(thresholds, signals), signals, thresholds };
  }

  private async computeRecentFailureRate(projectId: string): Promise<number | null> {
    const results = await this.prisma.testResult.findMany({
      where: { scenario: { projectId, archivedAt: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
      select: { status: true },
    });
    if (results.length === 0) return null;
    const counted = results.filter(r => r.status === 'PASSED' || r.status === 'FAILED' || r.status === 'BLOCKED');
    if (counted.length === 0) return null;
    const failed = counted.filter(r => r.status !== 'PASSED').length;
    return Math.round((failed / counted.length) * 100) / 100;
  }

  private parseGateDto(body: unknown) {
    if (!body || typeof body !== 'object') throw new BadRequestException('Cuerpo inválido.');
    const raw = body as Record<string, unknown>;
    const readInt = (key: string, min: number, max: number) => {
      const value = raw[key];
      if (value === null) return null;
      if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) return value;
      if (value === undefined) return undefined;
      throw new BadRequestException(`${key} inválido.`);
    };
    const readRate = (key: string) => {
      const value = raw[key];
      if (value === null) return null;
      if (typeof value === 'number' && value >= 0 && value <= 1) return Math.round(value * 100) / 100;
      if (value === undefined) return undefined;
      throw new BadRequestException(`${key} inválido (0..1).`);
    };
    return {
      minIpa: readInt('minIpa', 0, 100),
      minIcsp: readInt('minIcsp', 0, 100),
      maxQuarantinedScenarios: readInt('maxQuarantinedScenarios', 0, 10_000),
      maxFailureRate: readRate('maxFailureRate'),
      maxCriticalAxe: readInt('maxCriticalAxe', 0, 10_000),
    };
  }

  async ignoreAxeRule(projectId: string, workspace: Workspace, ruleId: string, reason: string | null) {
    await this.ensureProject(projectId, workspace);
    const normalized = ruleId.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,120}$/.test(normalized)) throw new BadRequestException('ruleId inválido.');
    const now = new Date();
    return this.prisma.projectAxeIgnore.upsert({
      where: { projectId_ruleId: { projectId, ruleId: normalized } },
      create: { projectId, ruleId: normalized, reason: reason?.slice(0, 500) ?? null, createdByUserId: workspace.userId ?? null, createdAt: now },
      update: { reason: reason?.slice(0, 500) ?? null, createdAt: now, createdByUserId: workspace.userId ?? null },
      select: { ruleId: true, reason: true, createdAt: true },
    });
  }

  async unignoreAxeRule(projectId: string, workspace: Workspace, ruleId: string) {
    await this.ensureProject(projectId, workspace);
    const normalized = ruleId.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,120}$/.test(normalized)) throw new BadRequestException('ruleId inválido.');
    await this.prisma.projectAxeIgnore.deleteMany({ where: { projectId, ruleId: normalized } });
    return { deleted: true };
  }

  async availabilityHistory(projectId: string, id: string, workspace: Workspace): Promise<AvailabilityCheck[]> {
    await this.ensureProject(projectId, workspace);
    const monitor = await this.prisma.monitor.findFirst({
      where: { projectId, id },
      select: { checks: { where: { status: { in: ['UP', 'DOWN'] } }, orderBy: [{ at: 'desc' }, { id: 'asc' }], take: 100,
        select: { id: true, at: true, status: true, httpStatus: true, latencyMs: true, errorCode: true } } },
    });
    if (!monitor) throw new NotFoundException('Monitor no encontrado.');
    return monitor.checks.map(({ at, errorCode, ...check }) => ({ ...check, at: at.toISOString(), error: qualityError(errorCode) }));
  }

  async uxDetails(projectId: string, id: string, workspace: Workspace): Promise<UxResultDetail> {
    const data = await this.readUxEvidence(projectId, id, workspace);
    const report = normalizeUxReport(data);
    const findings = report.findings.map(({ summary, recommendation, severity }) => ({ summary, recommendation, severity }));
    return { summary: report.overallSummary, findings, hasScreenshot: this.uxScreenshotKey(data) !== null };
  }

  async uxScreenshot(projectId: string, id: string, workspace: Workspace) {
    const data = await this.readUxEvidence(projectId, id, workspace);
    const key = this.uxScreenshotKey(data);
    const file = key ? await this.evidence.read(key) : null;
    if (!file) throw new NotFoundException('Captura UX no disponible.');
    return file;
  }

  private uxScreenshotKey(data: Record<string, unknown>) {
    return typeof data.screenshotKey === 'string' && KEY_PATTERN.test(data.screenshotKey) ? data.screenshotKey : null;
  }

  private async readUxEvidence(projectId: string, id: string, workspace: Workspace): Promise<Record<string, unknown>> {
    await this.ensureProject(projectId, workspace);
    const audit = await this.prisma.uxAudit.findFirst({
      where: { projectId, id, status: { in: ['COMPLETED', 'FAILED'] } },
      select: { reportDetails: true, screenshotKey: true, reportKey: true },
    });
    const details = audit?.reportDetails;
    if (audit && details && typeof details === 'object' && !Array.isArray(details)) {
      return { ...details, screenshotKey: audit.screenshotKey };
    }
    const bytes = audit?.reportKey ? await this.evidence.read(audit.reportKey) : null;
    if (bytes && bytes.byteLength <= 1024 * 1024) {
      try {
        const payload: unknown = JSON.parse(bytes.toString('utf8'));
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) return payload as Record<string, unknown>;
      } catch { /* An incomplete stored report has no detail to display. */ }
    }
    throw new NotFoundException('Detalle de UX no disponible.');
  }

  private async ensureProject(projectId: string, workspace: Workspace) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ...projectScope(workspace) }, select: { id: true },
    });
    if (!project) throw new NotFoundException('Proyecto no encontrado.');
  }

  async export(projectId: string, workspace: Workspace) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ...projectScope(workspace) },
      select: {
        id: true, name: true, description: true, status: true,
        createdAt: true, updatedAt: true, organizationId: true,
      },
    });
    if (!project) throw new NotFoundException('Proyecto no encontrado.');

    const active = await this.prisma.testRun.findFirst({
      where: { projectId, status: { in: [...ACTIVE_RUN_STATUSES] } },
      select: { id: true },
    });
    if (active || (await readQualitySuiteActivity(this.prisma, projectId)).length) throw new ConflictException(REPORT_WHILE_RUNNING);

    const icspInput = await this.icsp.collect(projectId, true);
    if (!icspInput.runs.length) throw new ConflictException(REPORT_WITHOUT_RUNS);
    const { ipa, analysis } = await this.documents.report(projectId);
    const icsp = computeIcsp(icspInput);

    // Mapeo de trazabilidad por requisito: lista cada escenario y el último
    // resultado conocido (si existe), para ver la cadena de un vistazo.
    const scenariosByReq = new Map<string, typeof icspInput.scenarios>();
    for (const s of icspInput.scenarios) {
      if (!s.requirementId) continue;
      const list = scenariosByReq.get(s.requirementId) ?? [];
      list.push(s);
      scenariosByReq.set(s.requirementId, list);
    }
    const runsByScenario = new Map<string, typeof icspInput.runs>();
    for (const run of icspInput.runs) {
      if (!run.scenarioId) continue;
      const list = runsByScenario.get(run.scenarioId) ?? [];
      list.push(run);
      runsByScenario.set(run.scenarioId, list);
    }
    const traceability = icspInput.requirements.map(req => {
      const scenarios = (scenariosByReq.get(req.id) ?? []).map(s => {
        const runs = runsByScenario.get(s.id) ?? [];
        const lastRun = runs[0] ?? null;
        const lastResult = lastRun?.results[0] ?? null;
        return { id: s.id, title: s.title, lastRun: lastRun ? {
          id: lastRun.id, status: lastRun.status, createdAt: lastRun.createdAt, result: lastResult,
        } : null };
      });
      return { requirement: req, scenarios };
    });

    return {
      generatedAt: new Date().toISOString(),
      project,
      analysis: analysis ? { id: analysis.id, createdAt: analysis.createdAt, warnings: analysis.warnings } : null,
      ipa,
      icsp,
      traceability,
    };
  }
}
