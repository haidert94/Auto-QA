'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function UiReviewAck({ projectId, scenarioId }: { projectId: string; scenarioId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  async function acknowledge() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/projects/${projectId}/scenarios/${scenarioId}/acknowledge-ui-review`, { method: 'POST' });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setError(typeof detail?.message === 'string' ? detail.message : 'No se pudo marcar revisado.');
        return;
      }
      setDone(true);
      router.refresh();
    } catch {
      setError('No se pudo confirmar.');
    } finally {
      setBusy(false);
    }
  }

  if (done) return <small className="muted">Marcado revisado</small>;
  return <>
    <button type="button" className="secondary" style={{ marginLeft: 4, fontSize: 11 }} disabled={busy} onClick={() => void acknowledge()}>
      {busy ? '…' : 'Marcar revisado'}
    </button>
    {error && <small role="alert"> {error}</small>}
  </>;
}
