'use client';

// Asistente visual para construir una acción ejecutable de la DSL
// (verbo: objetivo | datos) sin memorizar la sintaxis. No modifica el paso
// Gherkin en lenguaje natural (eso rompería la generación): produce la cadena
// DSL y deja copiarla para usarla en la automatización del escenario.

import { useState } from 'react';
import { DSL_VERBS, buildDslAction } from '../../../../../api/src/scenarios/step-dsl';

export function DslStepAssistant() {
  const [open, setOpen] = useState(false);
  const [verb, setVerb] = useState(DSL_VERBS[0].verb);
  const [target, setTarget] = useState('');
  const [data, setData] = useState('');
  const [copied, setCopied] = useState(false);

  const meta = DSL_VERBS.find(v => v.verb === verb) ?? DSL_VERBS[0];
  const action = target.trim() ? buildDslAction({ verb, target, data: meta.needsData ? data : '' }) : '';

  async function copy() {
    if (!action) return;
    try { await navigator.clipboard.writeText(action); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { /* portapapeles no disponible */ }
  }

  if (!open) {
    return <button type="button" className="secondary" style={{ marginTop: 8 }} onClick={() => setOpen(true)}>
      Asistente de acción ejecutable
    </button>;
  }

  return <div className="fixture-sub" style={{ marginTop: 8 }}>
    <div className="actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
      <strong style={{ fontSize: 13 }}>Acción ejecutable</strong>
      <button type="button" className="secondary" onClick={() => setOpen(false)}>Cerrar</button>
    </div>
    <p className="muted"><small>Construye un paso de automatización Playwright. Cópialo para usarlo en la pestaña Automatización.</small></p>
    <div className="release-gate-grid">
      <label><span>Acción</span>
        <select value={verb} onChange={e => { setVerb(e.target.value); setData(''); }}>
          {DSL_VERBS.map(v => <option key={v.verb} value={v.verb}>{v.label}</option>)}
        </select></label>
      <label style={{ gridColumn: 'span 2' }}><span>Objetivo</span>
        <input value={target} onChange={e => setTarget(e.target.value)} placeholder={meta.targetHint} /></label>
      {meta.needsData && <label><span>Dato</span>
        <input value={data} onChange={e => setData(e.target.value)} placeholder={meta.dataHint ?? 'valor'} /></label>}
    </div>
    <div className="actions" style={{ marginTop: 8, alignItems: 'center' }}>
      <code style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{action || '—'}</code>
      <button type="button" disabled={!action} onClick={() => void copy()}>{copied ? 'Copiado' : 'Copiar'}</button>
    </div>
  </div>;
}
