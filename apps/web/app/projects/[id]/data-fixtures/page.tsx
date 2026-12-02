import Link from 'next/link';
import { notFound } from 'next/navigation';
import { accountFetch } from '../../../autoqa-server';
import { DataFixturesPanel, type DataFixture, type FixtureContext } from '../_datos/data-fixtures-panel';

type Env = { id: string; type: string | null; baseUrl: string | null };
type ScenarioLite = { id: string; title: string; caseCode: string | null };
type ProjectInfo = { id: string; name: string; environments: Env[] };

export const dynamic = 'force-dynamic';

export default async function DataFixturesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let project: ProjectInfo | null = null;
  try {
    const response = await accountFetch(`/projects/${id}`);
    if (response.status === 404) notFound();
    if (response.ok) project = await response.json();
  } catch { /* se maneja abajo */ }

  if (!project) return <section className="panel">
    <p><Link href={`/projects/${id}`}>← Volver al proyecto</Link></p>
    <p className="error" role="alert">No se pudo cargar el proyecto.</p>
  </section>;

  const [fixturesRes, scenariosRes] = await Promise.all([
    accountFetch(`/projects/${id}/data-fixtures`).catch(() => null),
    accountFetch(`/projects/${id}/scenarios`).catch(() => null),
  ]);
  const fixtures: DataFixture[] = fixturesRes && fixturesRes.ok ? await fixturesRes.json() : [];
  const scenarios: ScenarioLite[] = scenariosRes && scenariosRes.ok
    ? ((await scenariosRes.json()) as Array<{ id: string; title: string; caseCode: string | null }>).map(s => ({
        id: s.id, title: s.title, caseCode: s.caseCode ?? null,
      }))
    : [];

  const context: FixtureContext = {
    environments: project.environments.map(env => ({ id: env.id, label: `${env.type ?? 'Entorno'} · ${env.baseUrl ?? '—'}` })),
    scenarios,
  };

  return <section className="panel">
    <p><Link href={`/projects/${id}`}>← Volver al proyecto</Link></p>
    <header className="report-header">
      <h1>Fábrica de datos de prueba</h1>
      <p className="muted">
        Define secuencias HTTP que regeneran el dataset de un escenario (o del proyecto) bajo el alcance autorizado del entorno. Se dispara manualmente y, con <code>AUTOQA_AUTO_RETRY=1</code>, el runner la invoca antes de un reintento con estrategia <code>regenerate-data</code>.
      </p>
    </header>
    <DataFixturesPanel projectId={id} initialFixtures={fixtures} context={context} />
  </section>;
}
