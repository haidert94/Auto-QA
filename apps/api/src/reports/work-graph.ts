import { NotFoundException } from '@nestjs/common';
import { projectScope, type Workspace } from '../commerce/workspace.guard';
import type { PrismaService } from '../prisma.service';

const LIMIT = 64;
const text = (value: string, limit = 140) => value.replace(/\p{Cc}/gu, ' ').trim().slice(0, limit);
const fields = (values: Record<string, string | null | undefined>) =>
  Object.entries(values).flatMap(([label, value]) => value?.trim() ? [{ label, value: text(value, 220) }] : []);

function recordedPath(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.pathname.split('/').map((segment, index, segments) => {
      const decoded = decodeURIComponent(segment);
      const previous = segments[index - 1] ?? '';
      const privateSegment = /@|^[a-f0-9-]{24,}$|^\d{6,}$/i.test(decoded) || segment.length > 70 ||
        /^(?:token|reset-password|verify-email|invitation)$/i.test(previous);
      return segment && privateSegment ? ':id' : segment;
    }).join('/').slice(0, 220);
  } catch {
    return null;
  }
}

export async function exportWorkGraph(prisma: PrismaService, projectId: string, workspace: Workspace) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...projectScope(workspace) },
    select: { id: true, name: true },
  });
  if (!project) throw new NotFoundException('Proyecto no encontrado.');

  const [requirements, scenarios, pages, results] = await Promise.all([
    prisma.requirement.findMany({
      where: { projectId, OR: [{ kind: null }, { kind: { in: ['USER_STORY', 'FUNCTIONAL', 'NON_FUNCTIONAL', 'REQUIREMENT'] } }] },
      select: { id: true, title: true, externalKey: true, module: true },
      orderBy: { id: 'asc' },
      take: LIMIT + 1,
    }),
    prisma.testScenario.findMany({
      where: { projectId, archivedAt: null },
      select: { id: true, title: true, caseCode: true, expectedResult: true, requirementId: true },
      orderBy: { id: 'asc' },
      take: LIMIT + 1,
    }),
    prisma.explorationPage.findMany({
      where: { exploration: { projectId } },
      select: { id: true, url: true, title: true, httpStatus: true, visitedAt: true },
      orderBy: [{ visitedAt: 'desc' }, { id: 'asc' }],
      take: LIMIT + 1,
    }),
    prisma.testResult.findMany({
      where: { run: { projectId } },
      select: { id: true, status: true, durationMs: true, scenarioId: true,
        scenario: { select: { title: true, caseCode: true } },
        run: { select: { createdAt: true } } },
      orderBy: [{ run: { createdAt: 'desc' } }, { id: 'asc' }],
      take: LIMIT + 1,
    }),
  ]);
  const requirementNodes = requirements.slice(0, LIMIT).map((item) => ({
    key: 'requirement:' + item.id, kind: 'requirement', title: text(item.title) || 'Requisito',
    fields: fields({ Código: item.externalKey, Módulo: item.module }),
  }));
  const scenarioNodes = scenarios.slice(0, LIMIT).map((item) => ({
    key: 'scenario:' + item.id, kind: 'scenario', title: text(item.title) || 'Escenario',
    fields: fields({ Código: item.caseCode, 'Resultado esperado': item.expectedResult }),
  }));
  const routeNodes = pages.slice(0, LIMIT).flatMap((page) => {
    const pathname = recordedPath(page.url);
    return pathname ? [{
      key: 'route:' + page.id, kind: 'route', title: pathname.slice(0, 140),
      fields: fields({ Ruta: pathname, Página: page.title, HTTP: page.httpStatus?.toString(), Fecha: page.visitedAt.toISOString() }),
    }] : [];
  });
  const resultNodes = results.slice(0, LIMIT).map((item) => ({
    key: 'result:' + item.id, kind: 'result', title: text(item.scenario.caseCode || item.scenario.title) || 'Resultado',
    fields: fields({ Estado: item.status, Escenario: item.scenario.title,
      Duración: item.durationMs == null ? null : item.durationMs + ' ms', Fecha: item.run.createdAt.toISOString() }),
  }));
  const keys = new Set([...requirementNodes, ...scenarioNodes].map((item) => item.key));
  const links = [
    ...scenarios.slice(0, LIMIT).flatMap((item) => item.requirementId
      ? [{ from: 'requirement:' + item.requirementId, to: 'scenario:' + item.id }] : []),
    ...results.slice(0, LIMIT).map((item) => ({ from: 'scenario:' + item.scenarioId, to: 'result:' + item.id })),
  ].filter(({ from }) => keys.has(from));
  return {
    format: 'autoqa-work-graph-v1',
    project: { id: project.id, name: text(project.name) || 'AutoQA' },
    exportedAt: new Date().toISOString(),
    truncated: [requirements, scenarios, pages, results].some((records) => records.length > LIMIT),
    nodes: [...requirementNodes, ...scenarioNodes, ...routeNodes, ...resultNodes],
    links,
  };
}
