import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { projectScope, type Workspace } from '../commerce/workspace.guard';
import { PrismaService } from '../prisma.service';
import { provisionFixture, readFixtureSteps, type ProvisionResult } from './provisioner';
import { importOpenApi, type OpenApiImportResult } from './openapi-import';

@Injectable()
export class DataFixturesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(projectId: string, workspace: Workspace) {
    await this.ensureProject(projectId, workspace);
    return this.prisma.dataFixture.findMany({
      where: { projectId },
      orderBy: [{ scenarioId: 'asc' }, { name: 'asc' }],
      select: {
        id: true, name: true, description: true, scenarioId: true, environmentId: true,
        steps: true, createdAt: true, updatedAt: true,
      },
    });
  }

  async create(projectId: string, workspace: Workspace, body: unknown) {
    await this.ensureProject(projectId, workspace);
    const dto = this.parseDto(body);
    const steps = readFixtureSteps(dto.steps);
    if (steps.length === 0) throw new BadRequestException('Al menos un paso válido.');
    await this.ensureReferencesBelong(projectId, dto.scenarioId, dto.environmentId);
    return this.prisma.dataFixture.create({
      data: {
        projectId,
        name: dto.name,
        description: dto.description,
        scenarioId: dto.scenarioId,
        environmentId: dto.environmentId,
        steps: steps as unknown as Prisma.InputJsonValue,
      },
      select: { id: true, name: true, scenarioId: true, environmentId: true, steps: true, updatedAt: true },
    });
  }

  async update(projectId: string, fixtureId: string, workspace: Workspace, body: unknown) {
    await this.ensureProject(projectId, workspace);
    const dto = this.parseDto(body);
    const steps = readFixtureSteps(dto.steps);
    if (steps.length === 0) throw new BadRequestException('Al menos un paso válido.');
    const existing = await this.prisma.dataFixture.findFirst({
      where: { id: fixtureId, projectId }, select: { id: true },
    });
    if (!existing) throw new NotFoundException('Fixture no encontrado.');
    await this.ensureReferencesBelong(projectId, dto.scenarioId, dto.environmentId);
    return this.prisma.dataFixture.update({
      where: { id: fixtureId },
      data: {
        name: dto.name, description: dto.description,
        scenarioId: dto.scenarioId, environmentId: dto.environmentId,
        steps: steps as unknown as Prisma.InputJsonValue,
      },
      select: { id: true, name: true, scenarioId: true, environmentId: true, steps: true, updatedAt: true },
    });
  }

  async delete(projectId: string, fixtureId: string, workspace: Workspace) {
    await this.ensureProject(projectId, workspace);
    const result = await this.prisma.dataFixture.deleteMany({ where: { id: fixtureId, projectId } });
    if (result.count === 0) throw new NotFoundException('Fixture no encontrado.');
    return { deleted: true };
  }

  async importOpenApi(projectId: string, workspace: Workspace, body: unknown): Promise<OpenApiImportResult> {
    await this.ensureProject(projectId, workspace);
    if (!body || typeof body !== 'object') throw new BadRequestException('Documento OpenAPI inválido.');
    const raw = body as Record<string, unknown>;
    // El documento llega bajo `document` (objeto ya parseado) para separarlo de
    // otros campos de control que pueda añadir el cliente.
    const doc = 'document' in raw ? raw.document : raw;
    const serialized = JSON.stringify(doc ?? null);
    if (serialized.length > 2_000_000) throw new BadRequestException('El documento OpenAPI es demasiado grande (máx. ~2 MB).');
    return importOpenApi(doc);
  }

  async provision(projectId: string, fixtureId: string, workspace: Workspace): Promise<ProvisionResult> {
    await this.ensureProject(projectId, workspace);
    const fixture = await this.prisma.dataFixture.findFirst({
      where: { id: fixtureId, projectId },
      select: { steps: true, environmentId: true },
    });
    if (!fixture) throw new NotFoundException('Fixture no encontrado.');
    if (!fixture.environmentId) throw new BadRequestException('El fixture no tiene entorno asociado.');
    const environment = await this.prisma.environment.findFirst({
      where: { id: fixture.environmentId, projectId },
      select: {
        baseUrl: true, allowedHosts: true, allowedPaths: true, excludedPaths: true,
        authorizationConfirmed: true, authorizedAt: true, readOnly: true,
      },
    });
    if (!environment?.baseUrl) throw new BadRequestException('El entorno del fixture no tiene baseUrl.');
    if (!environment.authorizationConfirmed) throw new BadRequestException('El entorno no tiene autorización confirmada.');
    if (environment.readOnly) throw new BadRequestException('El entorno está en solo lectura; no se puede provisionar.');

    const steps = readFixtureSteps(fixture.steps);
    const allowedHosts = asStringArray(environment.allowedHosts);
    const allowedPaths = asStringPaths(environment.allowedPaths);
    const excludedPaths = asStringPaths(environment.excludedPaths);
    return provisionFixture(steps, {
      baseUrl: environment.baseUrl, allowedHosts, allowedPaths, excludedPaths,
    });
  }

  private parseDto(body: unknown): {
    name: string; description: string | null; scenarioId: string | null; environmentId: string | null; steps: unknown;
  } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Cuerpo inválido.');
    const raw = body as Record<string, unknown>;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name || name.length > 120) throw new BadRequestException('Nombre inválido.');
    const description = typeof raw.description === 'string' ? raw.description.slice(0, 500) : null;
    const scenarioId = typeof raw.scenarioId === 'string' && /^[0-9a-f-]{36}$/i.test(raw.scenarioId) ? raw.scenarioId : null;
    const environmentId = typeof raw.environmentId === 'string' && /^[0-9a-f-]{36}$/i.test(raw.environmentId) ? raw.environmentId : null;
    return { name, description, scenarioId, environmentId, steps: raw.steps };
  }

  private async ensureProject(projectId: string, workspace: Workspace) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, ...projectScope(workspace) }, select: { id: true } });
    if (!project) throw new NotFoundException('Proyecto no encontrado.');
  }

  // Un fixture solo puede referenciar un escenario/entorno del MISMO proyecto.
  // parseDto valida la forma UUID, no la pertenencia; sin esto se guardaría una
  // referencia cruzada a otro proyecto (fallo de integridad referencial).
  private async ensureReferencesBelong(projectId: string, scenarioId: string | null, environmentId: string | null) {
    if (scenarioId) {
      const scenario = await this.prisma.testScenario.findFirst({ where: { id: scenarioId, projectId }, select: { id: true } });
      if (!scenario) throw new BadRequestException('El escenario no pertenece al proyecto.');
    }
    if (environmentId) {
      const environment = await this.prisma.environment.findFirst({ where: { id: environmentId, projectId }, select: { id: true } });
      if (!environment) throw new BadRequestException('El entorno no pertenece al proyecto.');
    }
  }
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function asStringPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') paths.push(entry);
    else if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).path === 'string') {
      paths.push((entry as Record<string, string>).path);
    }
  }
  return paths;
}
