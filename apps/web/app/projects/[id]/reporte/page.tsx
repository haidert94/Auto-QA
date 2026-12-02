import Link from 'next/link';
import { notFound } from 'next/navigation';
import { accountFetch } from '../../../autoqa-server';
import { ReportToolbar } from './report-toolbar';
import { AccessibilityPanel, type AccessibilityData } from '../_reporte/accessibility-panel';
import { UiReviewAck } from '../_reporte/ui-review-ack';
import { ReleaseGateEditor, type GateThresholds } from '../_reporte/release-gate-editor';

type Dimension = { code: string; label: string; weight: number; value: number; numerator: number; denominator: number };
type Report = {
  generatedAt: string;
  project: { id: string; name: string; description: string | null; status: string; createdAt: string };
  analysis: { id: string; createdAt: string; warnings: string[] } | null;
  ipa: {
    score: number; status: string; denominator: number;
    documents: { declared: number; uploaded: number; processed: number; validated: number };
    verifiable: number; ambiguous: number;
    signals: Array<{ criterion: string; weight: number; points: number; available: string[]; missing: string[] }>;
    blockers: string[]; hints: string[];
  };
  icsp: {
    score: number; dimensions: Dimension[];
    counts: { requirements: number; scenarios: number; runs: number; results: number; passed: number; failed: number };
    window: { days: number; from: string; to: string };
  };
  traceability: Array<{
    requirement: { id: string; title: string; externalKey: string | null };
    scenarios: Array<{ id: string; title: string;
      lastRun: { id: string; status: string; createdAt: string; result: { status: string } | null } | null;
    }>;
  }>;
};

type AutorepairRow = {
  scenarioId: string;
  title: string;
  tags: string[];
  lastResult: {
    status: 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED' | null;
    at: string | null;
    diagnosis: {
      category: 'product' | 'test' | 'environment' | 'data' | 'infra' | 'unknown';
      confidence: number;
      suggestedAction: string;
      repair: { strategy: string; executor: string; rationale: string; attempts: number } | null;
    } | null;
  };
  flakiness: { state: 'ACTIVE' | 'QUARANTINED' | 'RECOVERING'; score: number; consecutivePasses: number; windowSize: number } | null;
  semantic: { at: string | null; diffScore: number | null; affectedSteps: number[] } | null;
};
type Autorepair = {
  generatedAt: string;
  rows: AutorepairRow[];
  summary: {
    byCategory: Record<string, number>;
    byFlakiness: Record<string, number>;
    scenariosWithAffectedSteps: number;
  };
};

const CATEGORY_LABEL: Record<string, string> = {
  product: 'Producto', test: 'Caso de prueba', environment: 'Entorno',
  data: 'Datos', infra: 'Infraestructura', unknown: 'Sin clasificar',
};
const FLAKINESS_LABEL: Record<string, string> = {
  ACTIVE: 'Estable', QUARANTINED: 'En cuarentena', RECOVERING: 'En recuperación',
};

type Accessibility = AccessibilityData & { generatedAt: string; windowSize: number };

type AutoqaMetrics = {
  windowSize: number;
  diagnosed: {
    total: number;
    byCategory: Record<'product' | 'test' | 'environment' | 'data' | 'infra' | 'unknown', number>;
    averageConfidence: number | null;
  };
  repairs: { attemptsMade: number; resultsWithRetry: number; recoveredByRetry: number; byStrategy: Record<string, number> };
  flakiness: { active: number; quarantined: number; recovering: number };
};

type GateCheck = {
  name: string;
  status: 'ok' | 'fail' | 'inconclusive' | 'skipped';
  actual: number | null;
  threshold: number | null;
  message?: string;
};
type ReleaseGate = {
  pass: boolean;
  checks: GateCheck[];
  summary: { failed: number; inconclusive: number; evaluated: number };
  signals: Record<string, number | null>;
  thresholds: Record<string, number | null>;
};

type RiskRow = {
  module: string; label: string;
  scenarios: number; quarantined: number; recovering: number;
  recentResults: number; recentFailures: number; failureRate: number;
  uncoveredRequirements: number; score: number;
  topCategory: 'product' | 'test' | 'data' | null;
};
type Risk = {
  generatedAt: string;
  windowSize: number;
  rows: RiskRow[];
  summary: {
    uncoveredRequirements: number;
    scenariosQuarantined: number;
    topModules: string[];
  };
};

export const dynamic = 'force-dynamic';

// Carga un panel opcional del reporte: devuelve el JSON si la respuesta es OK,
// o null ante cualquier fallo (el panel simplemente no se renderiza).
async function loadReportPanel<T>(path: string): Promise<T | null> {
  try {
    const res = await accountFetch(path);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Los 6 reportes son independientes: se piden en paralelo para no encadenar 6
  // timeouts en serie (peor caso ~48s). El `export` gobierna la página (404 →
  // notFound, 409 → error); los otros 5 son paneles opcionales que degradan a
  // null si fallan.
  const [response, autorepair, risk, a11y, gate, metrics] = await Promise.all([
    accountFetch(`/projects/${id}/report/export`).catch((): Response | undefined => undefined),
    loadReportPanel<Autorepair>(`/projects/${id}/report/autorepair`),
    loadReportPanel<Risk>(`/projects/${id}/report/risk`),
    loadReportPanel<Accessibility>(`/projects/${id}/report/accessibility`),
    loadReportPanel<ReleaseGate>(`/projects/${id}/report/release-gate`),
    loadReportPanel<AutoqaMetrics>(`/projects/${id}/report/autoqa-metrics`),
  ]);
  if (response?.status === 404) notFound();
  if (!response?.ok) {
    const reason = response?.status === 409 ? await response.json().catch(() => null) : null;
    return <section className="panel">
      <p><Link href={`/projects/${id}#calidad`}>← Volver</Link></p>
      <p className="error" role="alert">{typeof reason?.message === 'string' ? reason.message : 'No se pudo generar el reporte.'}</p>
    </section>;
  }
  const report: Report = await response.json();

  return <section className="panel report-panel">
    <p className="report-back"><Link href={`/projects/${id}#calidad`}>← Volver</Link></p>
    <ReportToolbar projectId={id} />

    <header className="report-header">
      <h1>Reporte de calidad · {report.project.name}</h1>
      <p className="muted">
        Generado {new Date(report.generatedAt).toLocaleString('es-CO')}.
        Estado del proyecto: {report.project.status}.
      </p>
    </header>

    <section className="report-section">
      <h2>Resumen ejecutivo</h2>
      <div className="report-summary">
        <div><strong>IPA</strong><div className="ipa-score-number ipa-assessed">{report.ipa.score}</div><p className="muted">Preparación del proyecto</p></div>
        <div><strong>ICSP</strong><div className="ipa-score-number ipa-assessed">{report.icsp.score}</div><p className="muted">Salud del producto</p></div>
      </div>
      {report.ipa.blockers.length > 0 && <div className="ipa-blockers">
        <strong>Bloqueos:</strong>
        <ul>{report.ipa.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>
      </div>}
    </section>

    <section className="report-section">
      <h2>IPA — Índice de Preparación</h2>
      <ul className="ipa-signals">
        {report.ipa.signals.map((s, i) => {
          const pct = s.weight > 0 ? Math.round(100 * s.points / s.weight) : 0;
          return <li key={i}>
            <div className="signal-head">
              <strong>{s.criterion}</strong>
              <span className="muted">{s.points} / {s.weight}</span>
            </div>
            <div className="signal-bar"><div className="signal-bar-fill" style={{ width: `${pct}%` }} /></div>
            {s.available.length > 0 && <ul className="signal-available">{s.available.map((a, j) => <li key={j}>✓ {a}</li>)}</ul>}
            {s.missing.length > 0 && <ul className="signal-missing">{s.missing.map((m, j) => <li key={j}>✗ {m}</li>)}</ul>}
          </li>;
        })}
      </ul>
    </section>

    <section className="report-section">
      <h2>ICSP — Salud del Producto</h2>
      <p className="muted">Ventana: {report.icsp.window.days} días · {report.icsp.counts.requirements} requisitos · {report.icsp.counts.scenarios} escenarios · {report.icsp.counts.runs} ejecuciones · {report.icsp.counts.passed} pasaron / {report.icsp.counts.failed} fallaron.</p>
      <ul className="ipa-signals">
        {report.icsp.dimensions.map(dim => {
          const pct = Math.round(dim.value * 100);
          return <li key={dim.code}>
            <div className="signal-head">
              <strong>{dim.label}</strong>
              <span className="muted">{dim.numerator} / {dim.denominator} · {pct}%</span>
              <span className="muted">(peso {dim.weight}%)</span>
            </div>
            <div className="signal-bar"><div className="signal-bar-fill" style={{ width: `${pct}%` }} /></div>
          </li>;
        })}
      </ul>
    </section>

    <section className="report-section">
      <h2>Trazabilidad requisito → escenario → resultado</h2>
      {report.traceability.length === 0
        ? <p className="muted">Sin requisitos registrados todavía.</p>
        : <table className="trace-table">
          <thead>
            <tr>
              <th>Requisito</th>
              <th>Pruebas asociadas</th>
              <th>Último resultado</th>
            </tr>
          </thead>
          <tbody>
            {report.traceability.map(row => {
              const lastRun = row.scenarios.map(s => s.lastRun).filter(run => run !== null)
                .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
              const status = lastRun?.result?.status ?? lastRun?.status;
              return <tr key={row.requirement.id}>
                <td>
                  {row.requirement.externalKey && <code>[{row.requirement.externalKey}]</code>}{' '}
                  {row.requirement.title}
                </td>
                <td>
                  {row.scenarios.length === 0
                    ? <span className="muted">Por cubrir</span>
                    : <ul className="trace-scenarios">
                      {row.scenarios.map(s => <li key={s.id}>{s.title}</li>)}
                    </ul>}
                </td>
                <td>
                  {status === 'MEASURED' ? <span className="muted">Medición registrada</span>
                    : status ? <span className={`badge badge-result-${(lastRun?.result?.status ?? 'blocked').toLowerCase()}`}>{status}</span>
                    : <span className="muted">—</span>}
                </td>
              </tr>;
            })}
          </tbody>
        </table>}
    </section>

    {a11y && (a11y.rules.length > 0 || a11y.ignored.length > 0) && <section className="report-section" aria-labelledby="a11y-title">
      <h2 id="a11y-title">Deuda técnica de accesibilidad</h2>
      <AccessibilityPanel projectId={id} data={a11y} />
    </section>}

    {metrics && metrics.windowSize > 0 && <section className="report-section" aria-labelledby="metrics-title">
      <h2 id="metrics-title">Observabilidad del loop</h2>
      <p className="muted">Sobre las últimas {metrics.windowSize} ejecuciones del proyecto.</p>
      <div className="metric-tiles">
        <div className="metric-tile">
          <h3>Diagnósticos</h3>
          <p><strong>{metrics.diagnosed.total}</strong> fallos clasificados</p>
          {metrics.diagnosed.averageConfidence !== null && <p className="muted"><small>confianza media {Math.round(metrics.diagnosed.averageConfidence * 100)}%</small></p>}
          <ul className="metric-breakdown">
            {(['product','test','environment','data','infra'] as const).map(cat =>
              metrics.diagnosed.byCategory[cat] > 0 && <li key={cat}>{cat}: {metrics.diagnosed.byCategory[cat]}</li>,
            )}
          </ul>
        </div>
        <div className="metric-tile">
          <h3>Reintentos</h3>
          <p><strong>{metrics.repairs.resultsWithRetry}</strong> runs con retry</p>
          <p className="muted"><small>
            {metrics.repairs.recoveredByRetry} recuperados · {metrics.repairs.attemptsMade} intentos extra
          </small></p>
          <ul className="metric-breakdown">
            {Object.entries(metrics.repairs.byStrategy).slice(0, 4).map(([strategy, count]) =>
              <li key={strategy}><code>{strategy}</code>: {count}</li>,
            )}
          </ul>
        </div>
        <div className="metric-tile">
          <h3>Flakiness</h3>
          <p>
            <span className="badge badge-flakiness-active">{metrics.flakiness.active} estables</span>{' '}
            {metrics.flakiness.quarantined > 0 && <span className="badge badge-flakiness-quarantined">{metrics.flakiness.quarantined} cuarentena</span>}{' '}
            {metrics.flakiness.recovering > 0 && <span className="badge badge-flakiness-recovering">{metrics.flakiness.recovering} recovery</span>}
          </p>
        </div>
      </div>
    </section>}

    {gate && <section className="report-section" aria-labelledby="gate-title">
      <h2 id="gate-title">
        Release gate{' '}
        {gate.checks.some(c => c.status !== 'skipped') && <span className={`badge ${gate.pass ? 'badge-completed' : 'badge-failed'}`}>
          {gate.pass ? 'PASA' : 'FALLA'}
        </span>}
      </h2>
      <p className="muted">
        {gate.summary.evaluated} umbral(es) evaluado(s) · {gate.summary.failed} fallo(s) · {gate.summary.inconclusive} sin datos
      </p>
      {gate.checks.some(c => c.status !== 'skipped') && <table className="autorepair-table">
        <thead>
          <tr><th>Check</th><th>Umbral</th><th>Actual</th><th>Estado</th></tr>
        </thead>
        <tbody>
          {gate.checks.filter(c => c.status !== 'skipped').map(check => (
            <tr key={check.name}>
              <td>{check.name}</td>
              <td>{check.threshold ?? '—'}</td>
              <td>{check.actual ?? '—'}</td>
              <td>
                <span className={`badge badge-gate-${check.status}`}>{check.status}</span>
                {check.message && <div className="muted"><small>{check.message}</small></div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>}
      <ReleaseGateEditor projectId={id} initial={{
        minIpa: gate.thresholds.minIpa ?? null,
        minIcsp: gate.thresholds.minIcsp ?? null,
        maxQuarantinedScenarios: gate.thresholds.maxQuarantinedScenarios ?? null,
        maxFailureRate: gate.thresholds.maxFailureRate ?? null,
        maxCriticalAxe: gate.thresholds.maxCriticalAxe ?? null,
      } as GateThresholds} />
    </section>}

    {risk && risk.rows.length > 0 && <section className="report-section risk-panel" aria-labelledby="risk-title">
      <h2 id="risk-title">
        Dónde meter esfuerzo humano
        {' '}<a href={`/api/projects/${id}/report/risk.csv`} download className="secondary" style={{ marginLeft: 8, fontSize: 12 }}>Descargar CSV</a>
      </h2>
      <p className="muted">
        Ranking de módulos por riesgo combinando tasa de fallos propios, cuarentena y requisitos sin cubrir sobre los últimos {risk.windowSize} resultados.
      </p>
      <ul className="autorepair-summary">
        <li>Top: {risk.summary.topModules.join(' · ') || '—'}</li>
        <li>{risk.summary.uncoveredRequirements} requisito(s) sin cubrir</li>
        <li>{risk.summary.scenariosQuarantined} escenario(s) en cuarentena</li>
      </ul>
      <table className="autorepair-table">
        <thead>
          <tr>
            <th>Módulo</th>
            <th>Score</th>
            <th>Fallos / resultados</th>
            <th>Cuarentena</th>
            <th>Sin cubrir</th>
            <th>Causa dominante</th>
          </tr>
        </thead>
        <tbody>
          {risk.rows.slice(0, 20).map(row => <tr key={row.module}>
            <td><strong>{row.label}</strong> <small className="muted">· {row.scenarios} escenarios</small></td>
            <td><span className="badge badge-diff">{row.score.toFixed(2)}</span></td>
            <td>{row.recentFailures} / {row.recentResults} <small className="muted">· {Math.round(row.failureRate * 100)}%</small></td>
            <td>{row.quarantined > 0
              ? <span className="badge badge-flakiness-quarantined">{row.quarantined}</span>
              : <span className="muted">—</span>}</td>
            <td>{row.uncoveredRequirements > 0
              ? <span className="badge badge-category-data">{row.uncoveredRequirements}</span>
              : <span className="muted">—</span>}</td>
            <td>{row.topCategory
              ? <span className={`badge badge-category-${row.topCategory}`}>{row.topCategory}</span>
              : <span className="muted">—</span>}</td>
          </tr>)}
        </tbody>
      </table>
    </section>}

    {autorepair && <section className="report-section autorepair-panel" aria-labelledby="autorepair-title">
      <h2 id="autorepair-title">
        Autoreparación por escenario
        {' '}<a href={`/api/projects/${id}/report/autorepair.csv`} download className="secondary" style={{ marginLeft: 8, fontSize: 12 }}>Descargar CSV</a>
      </h2>
      <p className="muted">
        Clasificación de fallos y estado de cuarentena por escenario, con la estrategia recomendada
        y los pasos marcados como afectados por cambios de interfaz.
      </p>
      <ul className="autorepair-summary">
        <li>{autorepair.summary.byFlakiness.QUARANTINED ?? 0} en cuarentena · {autorepair.summary.byFlakiness.RECOVERING ?? 0} en recuperación</li>
        <li>{autorepair.summary.scenariosWithAffectedSteps} escenario(s) con pasos afectados</li>
        {(['test','product','environment','data','infra'] as const).map(cat =>
          <li key={cat}>{CATEGORY_LABEL[cat]}: {autorepair.summary.byCategory[cat] ?? 0}</li>,
        )}
      </ul>
      {autorepair.rows.length === 0
        ? <p className="muted">Sin escenarios activos para analizar.</p>
        : <table className="autorepair-table">
          <thead>
            <tr>
              <th>Escenario</th>
              <th>Cuarentena</th>
              <th>Último diagnóstico</th>
              <th>Reparación recomendada</th>
              <th>Diff UI</th>
            </tr>
          </thead>
          <tbody>
            {autorepair.rows.map(row => {
              const diag = row.lastResult.diagnosis;
              const strategy = diag?.repair?.strategy ?? null;
              const flak = row.flakiness;
              const flakState = flak?.state ?? 'ACTIVE';
              const affected = row.semantic?.affectedSteps ?? [];
              return <tr key={row.scenarioId}>
                <td>
                  <div>{row.title}</div>
                  {row.tags.length > 0 && <div className="muted">{row.tags.join(' · ')}</div>}
                </td>
                <td>
                  <span className={`badge badge-flakiness-${flakState.toLowerCase()}`}>{FLAKINESS_LABEL[flakState]}</span>
                  {flak && <div className="muted">score {flak.score.toFixed(2)} · ventana {flak.windowSize}</div>}
                </td>
                <td>
                  {diag ? <>
                    <span className={`badge badge-category-${diag.category}`}>{CATEGORY_LABEL[diag.category]}</span>
                    <div className="muted">confianza {Math.round(diag.confidence * 100)}%</div>
                  </> : <span className="muted">Sin fallo reciente</span>}
                </td>
                <td>
                  {strategy ? <>
                    <code>{strategy}</code>
                    <div className="muted">{diag?.repair?.rationale}</div>
                    {diag?.repair && diag.repair.attempts > 1 && <div className="muted">{diag.repair.attempts} intento(s)</div>}
                  </> : <span className="muted">—</span>}
                </td>
                <td>
                  {affected.length > 0
                    ? <>
                      <span className="badge badge-diff">pasos {affected.join(', ')}</span>
                      {row.semantic?.diffScore !== null && row.semantic?.diffScore !== undefined
                        && <div className="muted">score {row.semantic.diffScore.toFixed(2)}</div>}
                      <div style={{ marginTop: 4 }}><UiReviewAck projectId={id} scenarioId={row.scenarioId} /></div>
                    </>
                    : <span className="muted">—</span>}
                </td>
              </tr>;
            })}
          </tbody>
        </table>}
    </section>}
  </section>;
}
