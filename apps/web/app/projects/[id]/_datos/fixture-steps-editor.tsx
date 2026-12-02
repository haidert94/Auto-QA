'use client';

// Editor visual por pasos de un DataFixture. Trabaja sobre un modelo interno
// donde los campos estructurados (capture, expectBody, expectStatus) tienen
// widgets y los campos de forma libre (body, headers, expectSchema) son texto
// JSON por paso. compileSteps() valida y produce los steps que el backend
// espera; cualquier JSON inválido se reporta con el índice del paso.

import { useState } from 'react';

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const;
const ASSERT_OPS = ['equals', 'contains', 'exists'] as const;

export type EditableStep = {
  method: string;
  path: string;
  expectStatus: string;            // "200,201"
  bodyText: string;                // JSON o vacío
  headersText: string;             // JSON objeto o vacío
  capture: Array<{ name: string; path: string }>;
  expectBody: Array<{ path: string; op: 'equals' | 'contains' | 'exists'; value: string }>;
  schemaText: string;              // JSON Schema o vacío
};

export function emptyStep(): EditableStep {
  return { method: 'POST', path: '/api/', expectStatus: '', bodyText: '', headersText: '', capture: [], expectBody: [], schemaText: '' };
}

// Convierte los steps persistidos (del backend) al modelo editable.
export function toEditable(steps: unknown): EditableStep[] {
  if (!Array.isArray(steps)) return [emptyStep()];
  const out = steps.map((raw): EditableStep => {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const captureObj = s.capture && typeof s.capture === 'object' && !Array.isArray(s.capture) ? s.capture as Record<string, unknown> : {};
    const expectBodyArr = Array.isArray(s.expectBody) ? s.expectBody : [];
    return {
      method: typeof s.method === 'string' ? s.method.toUpperCase() : 'GET',
      path: typeof s.path === 'string' ? s.path : '/api/',
      expectStatus: Array.isArray(s.expectStatus) ? s.expectStatus.join(',') : '',
      bodyText: s.body !== undefined ? JSON.stringify(s.body, null, 2) : '',
      headersText: s.headers && typeof s.headers === 'object' ? JSON.stringify(s.headers, null, 2) : '',
      capture: Object.entries(captureObj).map(([name, path]) => ({ name, path: String(path) })),
      expectBody: expectBodyArr.map((a): EditableStep['expectBody'][number] => {
        const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        if ('equals' in o) return { path: String(o.path ?? ''), op: 'equals', value: JSON.stringify(o.equals) };
        if (typeof o.contains === 'string') return { path: String(o.path ?? ''), op: 'contains', value: o.contains };
        return { path: String(o.path ?? ''), op: 'exists', value: o.exists === false ? 'false' : 'true' };
      }),
      schemaText: s.expectSchema && typeof s.expectSchema === 'object' ? JSON.stringify(s.expectSchema, null, 2) : '',
    };
  });
  return out.length ? out : [emptyStep()];
}

// Valida y compila a los steps del backend. Lanza con un mensaje si algo falla.
export function compileSteps(steps: EditableStep[]): unknown[] {
  return steps.map((s, i) => {
    const step: Record<string, unknown> = { method: s.method, path: s.path.trim() };
    if (!step.path) throw new Error(`Paso ${i + 1}: la ruta es obligatoria.`);
    const status = s.expectStatus.split(',').map(x => x.trim()).filter(Boolean).map(Number);
    if (status.some(n => !Number.isInteger(n))) throw new Error(`Paso ${i + 1}: expectStatus inválido.`);
    if (status.length) step.expectStatus = status;
    if (s.bodyText.trim()) { try { step.body = JSON.parse(s.bodyText); } catch { throw new Error(`Paso ${i + 1}: body no es JSON válido.`); } }
    if (s.headersText.trim()) { try { step.headers = JSON.parse(s.headersText); } catch { throw new Error(`Paso ${i + 1}: headers no es JSON válido.`); } }
    const capture: Record<string, string> = {};
    for (const c of s.capture) if (c.name.trim() && c.path.trim()) capture[c.name.trim()] = c.path.trim();
    if (Object.keys(capture).length) step.capture = capture;
    const expectBody = s.expectBody.filter(a => a.path.trim()).map(a => {
      if (a.op === 'exists') return { path: a.path.trim(), exists: a.value.trim() !== 'false' };
      if (a.op === 'contains') return { path: a.path.trim(), contains: a.value };
      let parsed: unknown = a.value;
      try { parsed = JSON.parse(a.value); } catch { /* texto literal */ }
      return { path: a.path.trim(), equals: parsed };
    });
    if (expectBody.length) step.expectBody = expectBody;
    if (s.schemaText.trim()) { try { step.expectSchema = JSON.parse(s.schemaText); } catch { throw new Error(`Paso ${i + 1}: expectSchema no es JSON válido.`); } }
    return step;
  });
}

export function StepsEditor({ value, onChange }: { value: EditableStep[]; onChange: (steps: EditableStep[]) => void }) {
  const [open, setOpen] = useState<number | null>(0);

  function update(i: number, patch: Partial<EditableStep>) {
    onChange(value.map((s, idx) => idx === i ? { ...s, ...patch } : s));
  }
  function add() { onChange([...value, emptyStep()]); setOpen(value.length); }
  function remove(i: number) { onChange(value.filter((_, idx) => idx !== i)); }
  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= value.length) return;
    const next = value.slice();
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  }

  return <div className="fixture-steps">
    {value.map((step, i) => <div key={i} className="fixture-step">
      <div className="fixture-step__head">
        <button type="button" className="secondary" onClick={() => setOpen(open === i ? null : i)}>
          {open === i ? '▾' : '▸'} Paso {i + 1}: <code>{step.method} {step.path || '—'}</code>
        </button>
        <span className="fixture-step__ctl">
          <button type="button" className="secondary" aria-label="Subir" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
          <button type="button" className="secondary" aria-label="Bajar" disabled={i === value.length - 1} onClick={() => move(i, 1)}>↓</button>
          <button type="button" className="secondary" aria-label="Borrar paso" onClick={() => remove(i)}>✕</button>
        </span>
      </div>
      {open === i && <div className="fixture-step__body">
        <div className="release-gate-grid">
          <label><span>Método</span>
            <select value={step.method} onChange={e => update(i, { method: e.target.value })}>
              {METHODS.map(m => <option key={m} value={m}>{m}</option>)}
            </select></label>
          <label style={{ gridColumn: 'span 2' }}><span>Ruta (relativa, admite {'{{var}}'})</span>
            <input value={step.path} onChange={e => update(i, { path: e.target.value })} placeholder="/api/users/{{userId}}" /></label>
          <label><span>Status esperados</span>
            <input value={step.expectStatus} onChange={e => update(i, { expectStatus: e.target.value })} placeholder="200,201" /></label>
        </div>

        <label style={{ display: 'block', marginTop: 8 }}><span>Body (JSON, opcional)</span>
          <textarea rows={3} spellCheck={false} value={step.bodyText} onChange={e => update(i, { bodyText: e.target.value })}
            style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12 }} placeholder='{"nombre": "x"}' /></label>

        <fieldset className="fixture-sub">
          <legend>Capturas (chaining)</legend>
          {step.capture.map((c, ci) => <div key={ci} className="fixture-pair">
            <input placeholder="variable" value={c.name} onChange={e => update(i, { capture: step.capture.map((x, k) => k === ci ? { ...x, name: e.target.value } : x) })} />
            <input placeholder="json-path (id, data.order.id)" value={c.path} onChange={e => update(i, { capture: step.capture.map((x, k) => k === ci ? { ...x, path: e.target.value } : x) })} />
            <button type="button" className="secondary" onClick={() => update(i, { capture: step.capture.filter((_, k) => k !== ci) })}>✕</button>
          </div>)}
          <button type="button" className="secondary" onClick={() => update(i, { capture: [...step.capture, { name: '', path: '' }] })}>+ captura</button>
        </fieldset>

        <fieldset className="fixture-sub">
          <legend>Aserciones de respuesta</legend>
          {step.expectBody.map((a, ai) => <div key={ai} className="fixture-pair">
            <input placeholder="json-path" value={a.path} onChange={e => update(i, { expectBody: step.expectBody.map((x, k) => k === ai ? { ...x, path: e.target.value } : x) })} />
            <select value={a.op} onChange={e => update(i, { expectBody: step.expectBody.map((x, k) => k === ai ? { ...x, op: e.target.value as EditableStep['expectBody'][number]['op'] } : x) })}>
              {ASSERT_OPS.map(op => <option key={op} value={op}>{op}</option>)}
            </select>
            <input placeholder={a.op === 'exists' ? 'true / false' : 'valor'} value={a.value} onChange={e => update(i, { expectBody: step.expectBody.map((x, k) => k === ai ? { ...x, value: e.target.value } : x) })} />
            <button type="button" className="secondary" onClick={() => update(i, { expectBody: step.expectBody.filter((_, k) => k !== ai) })}>✕</button>
          </div>)}
          <button type="button" className="secondary" onClick={() => update(i, { expectBody: [...step.expectBody, { path: '', op: 'equals', value: '' }] })}>+ aserción</button>
        </fieldset>

        <label style={{ display: 'block', marginTop: 8 }}><span>Esquema de respuesta (JSON Schema, opcional)</span>
          <textarea rows={3} spellCheck={false} value={step.schemaText} onChange={e => update(i, { schemaText: e.target.value })}
            style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12 }} placeholder='{"type":"object","required":["id"]}' /></label>

        <label style={{ display: 'block', marginTop: 8 }}><span>Headers (JSON, opcional)</span>
          <textarea rows={2} spellCheck={false} value={step.headersText} onChange={e => update(i, { headersText: e.target.value })}
            style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12 }} placeholder='{"X-Token": "{{token}}"}' /></label>
      </div>}
    </div>)}
    <button type="button" className="secondary" onClick={add} style={{ marginTop: 8 }}>+ Añadir paso</button>
  </div>;
}
