import { failure, projectProxy } from '../../../../../../../autoqa-server';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const rule = /^[a-z0-9-]{1,120}$/;

export async function DELETE(request: Request, { params }: { params: Promise<{ projectId: string; ruleId: string }> }) {
  const { projectId, ruleId } = await params;
  if (!uuid.test(projectId) || !rule.test(ruleId)) return failure('Recurso no encontrado.', 404);
  return projectProxy(request, '/projects/' + projectId + '/report/accessibility/ignore/' + ruleId);
}
