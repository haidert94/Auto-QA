import { failure, projectProxy } from '../../../../../autoqa-server';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Sin esta ruta, Next resolvía POST /data-fixtures/import-openapi contra el
// handler de [fixtureId], que solo exporta PUT y DELETE, y el botón de
// importar OpenAPI del panel de fixtures recibía un 405. Un segmento
// estático gana al dinámico, así que este fichero se lleva la petición.
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!uuid.test(projectId)) return failure('Proyecto no encontrado.', 404);
  return projectProxy(request, '/projects/' + projectId + '/data-fixtures/import-openapi');
}
