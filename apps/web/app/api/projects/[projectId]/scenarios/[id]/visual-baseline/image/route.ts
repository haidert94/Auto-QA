import { failure, projectProxy } from '../../../../../../../autoqa-server';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function GET(request: Request, { params }: { params: Promise<{ projectId: string; id: string }> }) {
  const { projectId, id } = await params;
  if (!uuid.test(projectId) || !uuid.test(id)) return failure('Recurso no encontrado.', 404);
  // `projectProxy` no reenvía el query string; lo compongo validado (la imagen
  // del baseline admite ?environmentId=<uuid> para distinguir entornos).
  const environmentId = new URL(request.url).searchParams.get('environmentId');
  if (environmentId && !uuid.test(environmentId)) return failure('Entorno no válido.', 400);
  const query = environmentId ? '?environmentId=' + environmentId : '';
  return projectProxy(request, '/projects/' + projectId + '/scenarios/' + id + '/visual-baseline/image' + query);
}
