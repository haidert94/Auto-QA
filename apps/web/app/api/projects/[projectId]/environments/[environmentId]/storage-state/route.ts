import { failure, projectProxy } from '../../../../../../autoqa-server';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// No existía ninguna ruta bajo environments, así que guardar y borrar la
// sesión reusable de Playwright desde el diálogo de entornos daba 404.
// NestJS sirve los dos verbos en projects/:id/environments/:environmentId.
function resolve(projectId: string, environmentId: string) {
  return '/projects/' + projectId + '/environments/' + environmentId + '/storage-state';
}

export async function PUT(request: Request, { params }: { params: Promise<{ projectId: string; environmentId: string }> }) {
  const { projectId, environmentId } = await params;
  if (!uuid.test(projectId) || !uuid.test(environmentId)) return failure('Recurso no encontrado.', 404);
  return projectProxy(request, resolve(projectId, environmentId));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ projectId: string; environmentId: string }> }) {
  const { projectId, environmentId } = await params;
  if (!uuid.test(projectId) || !uuid.test(environmentId)) return failure('Recurso no encontrado.', 404);
  return projectProxy(request, resolve(projectId, environmentId));
}
