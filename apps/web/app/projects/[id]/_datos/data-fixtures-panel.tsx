'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { StepsEditor, toEditable, compileSteps, type EditableStep } from './fixture-steps-editor';

export type FixtureStep = { method: string; path: string; body?: unknown; headers?: Record<string, string>; expectStatus?: number[] };
export type DataFixture = {
  id: string; name: string; description?: string | null;
  scenarioId: string | null; environmentId: string | null; steps: FixtureStep[]; updatedAt: string;
};

export type FixtureContext = {
  environments: Array<{ id: string; label: string }>;
  scenarios: Array<{ id: string; title: string; caseCode: string | null }>;
};

type Draft = {
  id?: string; name: string; description: string; scenarioId: string; environmentId: string;
  mode: 'visual' | 'json'; steps: EditableStep[]; stepsJson: string;
};

const SEED_STEPS = [{ method: 'POST', path: '/api/reset', body: {} }];

// Sincronización entre modos. Si el JSON del textarea no parsea, conserva los
// pasos visuales que ya había (no se pierde el trabajo del usuario).
function safeToEditable(json: string, fallback: EditableStep[]): EditableStep[] {
  try { const parsed = JSON.parse(json); return Array.isArray(parsed) ? toEditable(parsed) : fallback; }
  catch { return fallback; }
}
// De visual a JSON: compila; si algo no valida, deja el JSON anterior.
function safeToJson(steps: EditableStep[], fallback: string): string {
  try { return JSON.stringify(compileSteps(steps), null, 2); }
  catch { return fallback; }
}

function emptyDraft(context: FixtureContext): Draft {
  return {
    name: '',
    description: '',
    scenarioId: '',
    environmentId: context.environments[0]?.id ?? '',
    mode: 'visual',
    steps: toEditable(SEED_STEPS),
    stepsJson: JSON.stringify(SEED_STEPS, null, 2),
  };
}

function toDraft(fixture: DataFixture, context: FixtureContext): Draft {
  return {
    id: fixture.id,
    name: fixture.name,
    description: fixture.description ?? '',
    scenarioId: fixture.scenarioId ?? '',
    environmentId: fixture.environmentId ?? context.environments[0]?.id ?? '',
    mode: 'visual',
    steps: toEditable(fixture.steps ?? []),
    stepsJson: JSON.stringify(fixture.steps ?? [], null, 2),
  };
}

export function DataFixturesPanel({ projectId, initialFixtures, context }: {
  projectId: string; initialFixtures: DataFixture[]; context: FixtureContext;
}) {
  const router = useRouter();
  const [fixtures, setFixtures] = useState(initialFixtures);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [runResult, setRunResult] = useState<{ fixtureId: string; ok: boolean; message: string } | null>(null);
  const [importText, setImportText] = useState<string | null>(null);
  const [importMsg, setImportMsg] = useState('');

  function openNew() { setError(''); setDraft(emptyDraft(context)); }
  function openEdit(fixture: DataFixture) { setError(''); setDraft(toDraft(fixture, context)); }

  async function importOpenApi() {
    if (!draft || importText === null) return;
    setBusy(true); setImportMsg('');
    let document: unknown;
    try { document = JSON.parse(importText); }
    catch { setImportMsg('El documento no es JSON válido.'); setBusy(false); return; }
    try {
      const response = await fetch(`/api/projects/${projectId}/data-fixtures/import-openapi`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ document }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setImportMsg(typeof payload?.message === 'string' ? payload.message : 'No se pudo importar.'); return; }
      const steps = Array.isArray(payload?.steps) ? payload.steps : [];
      if (steps.length === 0) { setImportMsg((payload?.warnings ?? []).join(' ') || 'No se encontraron operaciones.'); return; }
      setDraft({ ...draft, mode: 'visual', steps: toEditable(steps) });
      setImportText(null);
      setImportMsg('');
      const warn = (payload?.warnings ?? []).length ? ` (${payload.warnings.length} aviso/s)` : '';
      setError('');
      setRunResult(null);
      setImportMsg(`Importadas ${steps.length} operación(es)${warn}. Revisa y guarda.`);
    } catch {
      setImportMsg('No se pudo confirmar la importación.');
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft) return;
    setBusy(true); setError('');
    let steps: unknown;
    if (draft.mode === 'visual') {
      try { steps = compileSteps(draft.steps); }
      catch (err) { setError(err instanceof Error ? err.message : 'Pasos inválidos.'); setBusy(false); return; }
    } else {
      try { steps = JSON.parse(draft.stepsJson); }
      catch { setError('JSON de pasos inválido.'); setBusy(false); return; }
      if (!Array.isArray(steps)) { setError('Los pasos deben ser un array.'); setBusy(false); return; }
    }

    const payload = {
      name: draft.name.trim(),
      description: draft.description.trim() || null,
      scenarioId: draft.scenarioId || null,
      environmentId: draft.environmentId || null,
      steps,
    };
    try {
      const url = draft.id
        ? `/api/projects/${projectId}/data-fixtures/${draft.id}`
        : `/api/projects/${projectId}/data-fixtures`;
      const method = draft.id ? 'PUT' : 'POST';
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setError(typeof detail?.message === 'string' ? detail.message : 'No se pudo guardar.');
        return;
      }
      const saved = await response.json();
      setFixtures(prev => {
        if (draft.id) return prev.map(f => f.id === draft.id ? { ...f, ...saved } : f);
        return [...prev, saved as DataFixture];
      });
      setDraft(null);
      router.refresh();
    } catch {
      setError('No se pudo confirmar el guardado.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(fixture: DataFixture) {
    if (!confirm(`¿Eliminar el fixture "${fixture.name}"?`)) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/projects/${projectId}/data-fixtures/${fixture.id}`, { method: 'DELETE' });
      if (response.ok) setFixtures(prev => prev.filter(f => f.id !== fixture.id));
    } finally { setBusy(false); }
  }

  async function provision(fixture: DataFixture) {
    setBusy(true); setRunResult(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/data-fixtures/${fixture.id}/provision`, { method: 'POST' });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setRunResult({ fixtureId: fixture.id, ok: false, message: typeof payload?.message === 'string' ? payload.message : 'La provisión falló.' });
        return;
      }
      const stepsOk = Array.isArray(payload?.results) ? payload.results.length : 0;
      setRunResult({
        fixtureId: fixture.id,
        ok: Boolean(payload?.ok),
        message: payload?.ok
          ? `OK · ${stepsOk} paso(s) completado(s).`
          : `Falló en el paso ${typeof payload?.abortedAt === 'number' ? payload.abortedAt + 1 : '?'}: ${payload?.error ?? 'desconocido'}`,
      });
    } catch {
      setRunResult({ fixtureId: fixture.id, ok: false, message: 'No se pudo confirmar la provisión.' });
    } finally { setBusy(false); }
  }

  return <>
    <div className="actions" style={{ marginBottom: 12 }}>
      <button type="button" onClick={openNew} disabled={busy}>Nuevo fixture</button>
    </div>
    {fixtures.length === 0 && !draft && <p className="muted">Aún no hay fixtures declarados.</p>}
    <ul className="autorepair-summary" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
      {fixtures.map(fixture => {
        const scenario = context.scenarios.find(s => s.id === fixture.scenarioId);
        const env = context.environments.find(e => e.id === fixture.environmentId);
        return <li key={fixture.id} style={{ padding: '8px 12px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
            <div>
              <strong>{fixture.name}</strong>
              {' '}<small className="muted">· {fixture.steps.length} paso(s)</small>
              {env && <> · <small className="muted">{env.label}</small></>}
              {scenario && <> · <small className="muted">escenario {scenario.caseCode ?? scenario.title}</small></>}
            </div>
            <div className="actions">
              <button type="button" className="secondary" onClick={() => openEdit(fixture)} disabled={busy}>Editar</button>
              <button type="button" onClick={() => void provision(fixture)} disabled={busy || !fixture.environmentId}>Provisionar</button>
              <button type="button" className="secondary" onClick={() => void remove(fixture)} disabled={busy}>Borrar</button>
            </div>
          </div>
          {runResult?.fixtureId === fixture.id && <p role="status" className={runResult.ok ? '' : 'error'} style={{ marginTop: 4 }}>{runResult.message}</p>}
        </li>;
      })}
    </ul>

    {draft && <div className="release-gate-editor" style={{ marginTop: 12, padding: 12, border: '1px solid var(--line)', borderRadius: 6 }}>
      <h3>{draft.id ? 'Editar fixture' : 'Nuevo fixture'}</h3>
      <div className="release-gate-grid">
        <label><span>Nombre</span>
          <input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} maxLength={120} /></label>
        <label><span>Entorno</span>
          <select value={draft.environmentId} onChange={e => setDraft({ ...draft, environmentId: e.target.value })}>
            <option value="">—</option>
            {context.environments.map(env => <option key={env.id} value={env.id}>{env.label}</option>)}
          </select></label>
        <label><span>Escenario (opcional)</span>
          <select value={draft.scenarioId} onChange={e => setDraft({ ...draft, scenarioId: e.target.value })}>
            <option value="">—</option>
            {context.scenarios.map(s => <option key={s.id} value={s.id}>{s.caseCode ?? s.title.slice(0, 40)}</option>)}
          </select></label>
      </div>
      <label style={{ display: 'block', marginTop: 8 }}>
        <span>Descripción</span>
        <input value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} maxLength={500} style={{ width: '100%' }} />
      </label>
      <div style={{ marginTop: 8 }}>
        <div className="actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Pasos</span>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button type="button" className="secondary" disabled={busy}
              onClick={() => { setImportText(importText === null ? '' : null); setImportMsg(''); }}>
              {importText === null ? 'Importar OpenAPI' : 'Cerrar import'}
            </button>
            <span className="scenario-flakiness-filter">
              <button type="button" aria-pressed={draft.mode === 'visual'}
                onClick={() => setDraft({ ...draft, mode: 'visual', steps: draft.mode === 'json' ? safeToEditable(draft.stepsJson, draft.steps) : draft.steps })}>Visual</button>
              <button type="button" aria-pressed={draft.mode === 'json'}
                onClick={() => setDraft({ ...draft, mode: 'json', stepsJson: safeToJson(draft.steps, draft.stepsJson) })}>JSON</button>
            </span>
          </span>
        </div>
        {importText !== null && <div className="fixture-sub" style={{ marginBottom: 8 }}>
          <p className="muted"><small>Pega un documento OpenAPI 3.x en JSON. Se generará un paso por operación con su esquema de respuesta 2xx. Revisa y guarda.</small></p>
          <textarea rows={6} spellCheck={false} value={importText} onChange={e => setImportText(e.target.value)}
            style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12 }} placeholder='{"openapi":"3.0.0","paths":{...}}' />
          <div className="actions" style={{ marginTop: 6 }}>
            <button type="button" disabled={busy || !importText.trim()} onClick={() => void importOpenApi()}>Importar</button>
          </div>
          {importMsg && <p role="status" style={{ marginTop: 4 }}>{importMsg}</p>}
        </div>}
        {draft.mode === 'visual'
          ? <StepsEditor value={draft.steps} onChange={steps => setDraft({ ...draft, steps })} />
          : <>
            <textarea value={draft.stepsJson} onChange={e => setDraft({ ...draft, stepsJson: e.target.value })}
              rows={12} spellCheck={false}
              style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12 }} />
            <small className="muted">Array de <code>{'{ method, path, body?, headers?, expectStatus?, capture?, expectBody?, expectSchema? }'}</code>.</small>
          </>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="actions" style={{ marginTop: 8 }}>
        <button type="button" onClick={() => void save()} disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
        <button type="button" className="secondary" onClick={() => setDraft(null)} disabled={busy}>Cancelar</button>
      </div>
    </div>}
  </>;
}
