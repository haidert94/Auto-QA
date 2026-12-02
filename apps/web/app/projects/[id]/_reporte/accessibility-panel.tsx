'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

type AccessibilityRow = {
  id: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  help: string;
  helpUrl?: string;
  occurrences: number;
  totalNodes: number;
  scenarios: Array<{ scenarioId: string; title: string; caseCode: string | null }>;
};

export type AccessibilityData = {
  resultsScanned: number;
  resultsWithAxe: number;
  rules: AccessibilityRow[];
  ignored: Array<{ ruleId: string; reason: string | null; createdAt: string }>;
  summary: {
    rulesWithViolations: number;
    byImpact: Record<'minor' | 'moderate' | 'serious' | 'critical', number>;
    scenariosAffected: number;
  };
};

export function AccessibilityPanel({ projectId, data }: { projectId: string; data: AccessibilityData }) {
  const router = useRouter();
  const [busyRule, setBusyRule] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function toggleIgnore(ruleId: string, ignore: boolean) {
    setBusyRule(ruleId);
    setError('');
    try {
      const response = ignore
        ? await fetch(`/api/projects/${projectId}/report/accessibility/ignore`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ruleId }),
          })
        : await fetch(`/api/projects/${projectId}/report/accessibility/ignore/${encodeURIComponent(ruleId)}`, { method: 'DELETE' });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setError(typeof detail?.message === 'string' ? detail.message : 'No se pudo cambiar la regla.');
        return;
      }
      router.refresh();
    } catch {
      setError('No se pudo confirmar el cambio.');
    } finally {
      setBusyRule(null);
    }
  }

  return <>
    <ul className="autorepair-summary">
      <li>{data.summary.rulesWithViolations} regla(s) con hallazgos</li>
      <li>{data.summary.scenariosAffected} escenario(s) afectados</li>
      {(['critical','serious','moderate','minor'] as const).map(impact =>
        data.summary.byImpact[impact] > 0 && <li key={impact}>{impact}: {data.summary.byImpact[impact]}</li>,
      )}
    </ul>
    <p className="muted"><small>Agregado sobre los últimos {data.resultsScanned} resultados ({data.resultsWithAxe} con auditoría).</small></p>
    {error && <p role="alert">{error}</p>}
    <table className="autorepair-table">
      <thead>
        <tr>
          <th>Regla</th>
          <th>Impacto</th>
          <th>Ocurrencias</th>
          <th>Nodos</th>
          <th>Escenarios</th>
          <th aria-label="Acción" />
        </tr>
      </thead>
      <tbody>
        {data.rules.slice(0, 15).map(rule => <tr key={rule.id}>
          <td><code>{rule.id}</code>{rule.help && <div className="muted"><small>{rule.help}</small></div>}</td>
          <td>{rule.impact
            ? <span className={`badge badge-axe-${rule.impact}`}>{rule.impact}</span>
            : <span className="muted">—</span>}</td>
          <td>{rule.occurrences}</td>
          <td>{rule.totalNodes}</td>
          <td>{rule.scenarios.slice(0, 3).map(s => s.caseCode ?? s.title.slice(0, 20)).join(', ')}
            {rule.scenarios.length > 3 && <small className="muted"> · +{rule.scenarios.length - 3}</small>}</td>
          <td><button type="button" className="secondary" disabled={busyRule === rule.id} onClick={() => void toggleIgnore(rule.id, true)}>
            {busyRule === rule.id ? '…' : 'Ignorar'}
          </button></td>
        </tr>)}
      </tbody>
    </table>
    {data.ignored.length > 0 && <>
      <h3 style={{ marginTop: 16 }}>Reglas ignoradas</h3>
      <ul className="autorepair-summary">
        {data.ignored.map(entry => <li key={entry.ruleId}>
          <code>{entry.ruleId}</code>
          {entry.reason && <small className="muted"> · {entry.reason}</small>}
          <button type="button" className="secondary" style={{ marginLeft: 8 }}
            disabled={busyRule === entry.ruleId}
            onClick={() => void toggleIgnore(entry.ruleId, false)}>
            {busyRule === entry.ruleId ? '…' : 'Restaurar'}
          </button>
        </li>)}
      </ul>
    </>}
  </>;
}
