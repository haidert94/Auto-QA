import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { CurrentWorkspace, RequiresPlanCapability, RequiresRole, type Workspace, WorkspaceGuard } from '../commerce/workspace.guard';
import { DataFixturesService } from './data-fixtures.service';

@Controller('projects/:projectId/data-fixtures')
@UseGuards(WorkspaceGuard)
export class DataFixturesController {
  constructor(private readonly service: DataFixturesService) {}

  @Get()
  list(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentWorkspace() workspace: Workspace) {
    return this.service.list(projectId, workspace);
  }

  @Post()
  @RequiresRole('EDITOR')
  create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Body() body: unknown,
  ) {
    return this.service.create(projectId, workspace, body);
  }

  @Put(':fixtureId')
  @RequiresRole('EDITOR')
  update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('fixtureId', ParseUUIDPipe) fixtureId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Body() body: unknown,
  ) {
    return this.service.update(projectId, fixtureId, workspace, body);
  }

  @Delete(':fixtureId')
  @RequiresRole('EDITOR')
  delete(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('fixtureId', ParseUUIDPipe) fixtureId: string,
    @CurrentWorkspace() workspace: Workspace,
  ) {
    return this.service.delete(projectId, fixtureId, workspace);
  }

  @Post('import-openapi')
  @RequiresRole('EDITOR')
  importOpenApi(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentWorkspace() workspace: Workspace,
    @Body() body: unknown,
  ) {
    return this.service.importOpenApi(projectId, workspace, body);
  }

  @Post(':fixtureId/provision')
  @RequiresRole('EDITOR')
  @RequiresPlanCapability('BROWSER_TESTS')
  provision(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('fixtureId', ParseUUIDPipe) fixtureId: string,
    @CurrentWorkspace() workspace: Workspace,
  ) {
    return this.service.provision(projectId, fixtureId, workspace);
  }
}
