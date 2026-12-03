import { failure, projectProxy } from '../../../../../autoqa-server';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function PUT(request: Request, { params }: { params: Promise<{ projectId: string; fixtureId: string }> }) {
  const { projectId, fixtureId } = await params;
  if (!uuid.test(projectId) || !uuid.test(fixtureId)) return failure('Recurso no encontrado.', 404);
  return projectProxy(request, '/projects/' + projectId + '/data-fixtures/' + fixtureId);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ projectId: string; fixtureId: string }> }) {
  const { projectId, fixtureId } = await params;
  if (!uuid.test(projectId) || !uuid.test(fixtureId)) return failure('Recurso no encontrado.', 404);
  return projectProxy(request, '/projects/' + projectId + '/data-fixtures/' + fixtureId);
}
