import { BadRequestException, Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Post, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { autorepairToCsv, riskToCsv } from './report-csv';
import { CurrentWorkspace, RequiresPlanCapability, type Workspace, WorkspaceGuard } from '../commerce/workspace.guard';
import { ReportsService } from './reports.service';

type HttpResponse = { setHeader(name: string, value: string): unknown };

@Controller('projects/:projectId/report')
@UseGuards(WorkspaceGuard)
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @Get('work-graph')
  @Header('Cache-Control', 'no-store')
  workGraph(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    response.setHeader('Content-Disposition', 'attachment; filename="autoqa-grafo-' + projectId.slice(0, 8) + '.json"');
    return this.service.workGraph(projectId, workspace);
  }

  @Get('quality')
  @RequiresPlanCapability('BROWSER_TESTS')
  @Header('Cache-Control', 'no-store')
  quality(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.quality(projectId, workspace);
  }

  @Get('autorepair')
  @Header('Cache-Control', 'no-store')
  autorepair(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.autorepair(projectId, workspace);
  }

  @Get('risk')
  @Header('Cache-Control', 'no-store')
  risk(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.risk(projectId, workspace);
  }

  @Get('autorepair.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async autorepairCsv(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const overview = await this.service.autorepair(projectId, workspace);
    response.setHeader('Content-Disposition', `attachment; filename="autoqa-autorepair-${projectId.slice(0, 8)}.csv"`);
    return autorepairToCsv(overview);
  }

  @Get('risk.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async riskCsv(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const overview = await this.service.risk(projectId, workspace);
    response.setHeader('Content-Disposition', `attachment; filename="autoqa-risk-${projectId.slice(0, 8)}.csv"`);
    return riskToCsv(overview);
  }

  @Get('accessibility')
  @Header('Cache-Control', 'no-store')
  accessibility(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.accessibility(projectId, workspace);
  }

  @Get('autoqa-metrics')
  @Header('Cache-Control', 'no-store')
  autoqaMetrics(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.autoqaMetrics(projectId, workspace);
  }

  @Get('release-gate')
  @Header('Cache-Control', 'no-store')
  releaseGate(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.evaluateReleaseGate(projectId, workspace);
  }

  @Get('release-gate/thresholds')
  @Header('Cache-Control', 'no-store')
  releaseGateThresholds(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.getReleaseGateThresholds(projectId, workspace);
  }

  @Post('release-gate/thresholds')
  @Header('Cache-Control', 'no-store')
  setReleaseGateThresholds(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Body() body: unknown,
  ) {
    return this.service.setReleaseGateThresholds(projectId, workspace, body);
  }

  @Post('accessibility/ignore')
  @Header('Cache-Control', 'no-store')
  ignoreAxeRule(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Body() body: unknown,
  ) {
    const safe = (body && typeof body === 'object') ? body as Record<string, unknown> : {};
    const ruleId = typeof safe.ruleId === 'string' ? safe.ruleId : '';
    const reason = typeof safe.reason === 'string' ? safe.reason : null;
    return this.service.ignoreAxeRule(projectId, workspace, ruleId, reason);
  }

  @Delete('accessibility/ignore/:ruleId')
  @Header('Cache-Control', 'no-store')
  unignoreAxeRule(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('ruleId') ruleId: string,
    @CurrentWorkspace() workspace: Workspace,
  ) {
    return this.service.unignoreAxeRule(projectId, workspace, ruleId);
  }

  // Gate de CI: recibe módulos y/o paths cambiados y devuelve escenarios
  // impactados. El cuerpo se valida de forma defensiva porque los consumidores
  // suelen ser scripts de CI que no siguen un DTO.
  @Post('pr-impact')
  @Header('Cache-Control', 'no-store')
  prImpact(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Body() body: unknown,
  ) {
    if (body !== null && typeof body !== 'object') throw new BadRequestException('Cuerpo inválido.');
    const safe = (body ?? {}) as Record<string, unknown>;
    const modules = Array.isArray(safe.modules) ? safe.modules.filter((x): x is string => typeof x === 'string') : [];
    const changedPaths = Array.isArray(safe.changedPaths) ? safe.changedPaths.filter((x): x is string => typeof x === 'string') : [];
    const modulePathPatterns = Array.isArray(safe.modulePathPatterns)
      ? safe.modulePathPatterns
          .filter((e: unknown): e is Record<string, unknown> => !!e && typeof e === 'object')
          .map(entry => ({
            code: typeof entry.code === 'string' ? entry.code : '',
            prefix: typeof entry.prefix === 'string' ? entry.prefix : '',
          }))
          .filter(pattern => pattern.code && pattern.prefix)
      : [];
    return this.service.prImpact(projectId, workspace, { modules, changedPaths, modulePathPatterns });
  }

  @Get('quality/availability/:id')
  @RequiresPlanCapability('BROWSER_TESTS')
  @Header('Cache-Control', 'no-store')
  availability(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentWorkspace() workspace: Workspace,
  ) {
    return this.service.availabilityHistory(projectId, id, workspace);
  }

  @Get('quality/ux/:id')
  @RequiresPlanCapability('BROWSER_TESTS')
  @Header('Cache-Control', 'no-store')
  ux(@Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string,
    @CurrentWorkspace() workspace: Workspace) {
    return this.service.uxDetails(projectId, id, workspace);
  }

  @Get('quality/ux/:id/screenshot')
  @RequiresPlanCapability('BROWSER_TESTS')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async uxScreenshot(@Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string,
    @CurrentWorkspace() workspace: Workspace) {
    const bytes = await this.service.uxScreenshot(projectId, id, workspace);
    return new StreamableFile(bytes, { type: 'image/png', disposition: 'attachment; filename="captura-ux.png"' });
  }

  @Get('export')
  @Header('Content-Type', 'application/json; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async export(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const report = await this.service.export(projectId, workspace);
    response.setHeader('Content-Disposition',
      `attachment; filename="autoqa-report-${projectId.slice(0, 8)}.json"`);
    return report;
  }
}
