'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export type GateThresholds = {
  minIpa: number | null;
  minIcsp: number | null;
  maxQuarantinedScenarios: number | null;
  maxFailureRate: number | null;
  maxCriticalAxe: number | null;
};

const FIELDS: Array<{ key: keyof GateThresholds; label: string; min: number; max: number; step: number; help: string }> = [
  { key: 'minIpa', label: 'IPA mínimo', min: 0, max: 100, step: 1, help: '0..100' },
  { key: 'minIcsp', label: 'ICSP mínimo', min: 0, max: 100, step: 1, help: '0..100' },
  { key: 'maxQuarantinedScenarios', label: 'Máx. escenarios en cuarentena', min: 0, max: 10_000, step: 1, help: 'cantidad' },
  { key: 'maxFailureRate', label: 'Máx. tasa de fallo', min: 0, max: 1, step: 0.05, help: '0..1 (p. ej. 0.2 = 20%)' },
  { key: 'maxCriticalAxe', label: 'Máx. hallazgos critical de axe', min: 0, max: 10_000, step: 1, help: 'cantidad' },
];

export function ReleaseGateEditor({ projectId, initial }: { projectId: string; initial: GateThresholds }) {
  const router = useRouter();
  const [open, setOpen] = useState(FIELDS.every(f => initial[f.key] === null));
  const [values, setValues] = useState<Record<keyof GateThresholds, string>>(() => ({
    minIpa: numberToInput(initial.minIpa),
    minIcsp: numberToInput(initial.minIcsp),
    maxQuarantinedScenarios: numberToInput(initial.maxQuarantinedScenarios),
    maxFailureRate: numberToInput(initial.maxFailureRate),
    maxCriticalAxe: numberToInput(initial.maxCriticalAxe),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setBusy(true); setError('');
    const payload: Record<string, number | null> = {};
    for (const field of FIELDS) {
      const raw = values[field.key].trim();
      if (raw === '') { payload[field.key] = null; continue; }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) { setError(`${field.label}: valor inválido`); setBusy(false); return; }
      payload[field.key] = parsed;
    }
    try {
      const response = await fetch(`/api/projects/${projectId}/report/release-gate/thresholds`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setError(typeof detail?.message === 'string' ? detail.message : 'No se pudo guardar.');
        return;
      }
      setOpen(false);
      router.refresh();
    } catch {
      setError('No se pudo confirmar el guardado.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return <div className="actions" style={{ marginTop: 4 }}>
      <button type="button" className="secondary" onClick={() => setOpen(true)}>Editar umbrales</button>
    </div>;
  }

  return <div className="release-gate-editor" style={{ marginTop: 8 }}>
    <p className="muted"><small>Deja un campo vacío para no evaluar ese umbral.</small></p>
    <div className="release-gate-grid">
      {FIELDS.map(field => <label key={field.key}>
        <span>{field.label}</span>
        <input type="number" min={field.min} max={field.max} step={field.step}
          value={values[field.key]}
          placeholder="—"
          onChange={event => setValues({ ...values, [field.key]: event.target.value })} />
        <small className="muted">{field.help}</small>
      </label>)}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="actions" style={{ marginTop: 8 }}>
      <button type="button" disabled={busy} onClick={() => void save()}>{busy ? 'Guardando…' : 'Guardar umbrales'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
    </div>
  </div>;
}

function numberToInput(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}
