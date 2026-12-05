'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import type { EvidenceManifest, ManualEvidence } from '../../../../../api/src/runs/evidence-types';
import type { RunTarget } from '../../../../../api/src/scenarios/device-frames';
import { EvidenceFrame } from './evidence-frame';
import type { ExplainRunFailure } from './run-report-data';

type DiagnosisPayload = {
  engine?: string;
  category?: 'product' | 'test' | 'environment' | 'data' | 'infra' | 'unknown';
  confidence?: number;
  suggestedAction?: string;
  signals?: Array<{ code: string; category: string; weight: number; excerpt?: string | null }>;
  repair?: {
    strategy?: string;
    executor?: string;
    rationale?: string;
    maxRetries?: number;
    backoffMs?: number;
    attempts?: Array<{ attempt: number; status?: string; category?: string; strategy?: string; errorMessage?: string | null }>;
    // Locator alternativo que propuso el inventario de la exploración para el
    // paso que falló. Lo escribe el runner (ver selector-repair-agent.ts) y
    // solo aparece cuando el diagnóstico señala el selector y hay una
    // correspondencia única en el inventario.
    selector?: {
      ordinal?: number;
      previousAction?: string;
      action?: string;
      evidence?: 'selector-affinity' | 'scenario-prose';
      // De dónde salió el locator. `live-page` es la página en el momento del
      // fallo, donde además se comprobó que resolvía exactamente un elemento;
      // `exploration` es el mapa de la última exploración, sin cota de
      // antigüedad. Las propuestas de la primera versión solo traían
      // `exploration`, y la API las normaliza a `source`.
      source?: { kind?: 'live-page' | 'exploration'; id?: string; finishedAt?: string | null; capturedAt?: string | null };
      rationale?: string;
    } | null;
  } | null;
};

const EVIDENCE_LABEL: Record<string, string> = {
  'selector-affinity': 'el selector nuevo se parece al que falló',
  'scenario-prose': 'el texto del paso describe ese elemento',
};

const CATEGORY_LABEL: Record<string, string> = {
  product: 'Producto', test: 'Caso de prueba', environment: 'Entorno',
  data: 'Datos', infra: 'Infraestructura', unknown: 'Sin clasificar',
};

// Mantener en sincronía con apps/api/src/runs/repair-registry.ts (RUNNER_EXECUTABLE).
const RUNNER_EXECUTABLE_STRATEGIES = new Set<string>([
  'retry-with-longer-timeout',
  'retry-with-backoff',
  'retry-once-fresh-worker',
  'dismiss-dialogs-and-retry',
]);

type VisualAudit = {
  status: 'first-baseline' | 'unchanged' | 'changed';
  hash: string;
  previousHash?: string;
  imageKey?: string;
  diffRatio?: number;
  diffImageKey?: string;
  capturedAt: string;
};

const VISUAL_LABEL: Record<VisualAudit['status'], string> = {
  'first-baseline': 'Baseline inicial guardado',
  unchanged: 'Sin cambios visuales',
  changed: 'Cambios visuales detectados',
};

type Manifest = EvidenceManifest & { manual?: ManualEvidence | null; diagnosis?: DiagnosisPayload | null; visual?: VisualAudit | null };

export function RunEvidenceModal({ projectId, runId, resultId, scenarioId, environmentId, title, target, failureMessage, explainFailure, onClose }: {
  projectId: string; runId: string; resultId: string;
  scenarioId?: string | null; environmentId?: string | null;
  // Navegador, dispositivo y proveedor del run: deciden el chasis que se
  // dibuja alrededor de cada captura y el pie que lo acota.
  title: string; target?: RunTarget;
  failureMessage?: string | null;
  explainFailure?: ExplainRunFailure; onClose: () => void;
}) {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const hasFailure = failureMessage !== undefined;
  const [showFailure, setShowFailure] = useState(true);
  const [explanation, setExplanation] = useState<string | null>(null);
  const [explanationError, setExplanationError] = useState(false);
  const [explanationRetry, setExplanationRetry] = useState(0);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [applyingSelector, setApplyingSelector] = useState(false);
  const [selectorApplied, setSelectorApplied] = useState(false);
  const [selectorError, setSelectorError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [retried, setRetried] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [approvingBaseline, setApprovingBaseline] = useState(false);
  const [baselineApproved, setBaselineApproved] = useState(false);
  const [baselineError, setBaselineError] = useState('');
  const content = useRef<HTMLDivElement>(null);
  const failureId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const base = `/api/projects/${projectId}/runs/${runId}`;
  const path = `${base}/results/${resultId}`;

  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(path + '/evidence', { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json() as Manifest;
        if (!Array.isArray(data.screenshots)) throw new Error();
        if (!controller.signal.aborted) setManifest(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('No se pudieron cargar las evidencias.');
      });
    return () => controller.abort();
  }, [path, retry]);

  useEffect(() => {
    if (!failureMessage || !explainFailure) return;
    let active = true;
    explainFailure(runId, resultId).then(text => {
      if (active) setExplanation(text);
    }).catch(() => {
      if (active) setExplanationError(true);
    });
    return () => { active = false; };
  }, [failureMessage, explainFailure, runId, resultId, explanationRetry]);

  async function approveBaseline() {
    setApprovingBaseline(true);
    setBaselineError('');
    try {
      const response = await fetch(path + '/approve-visual-baseline', { method: 'POST', signal: AbortSignal.timeout(12000) });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setBaselineError(typeof detail?.message === 'string' ? detail.message : 'No se pudo aprobar el baseline.');
        return;
      }
      setBaselineApproved(true);
    } catch {
      setBaselineError('No se pudo confirmar la aprobación del baseline.');
    } finally {
      setApprovingBaseline(false);
    }
  }

  async function retryWithRepair() {
    setRetrying(true);
    setRetryError('');
    try {
      const response = await fetch(path + '/retry-with-repair', { method: 'POST', signal: AbortSignal.timeout(12000) });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setRetryError(typeof detail?.message === 'string' ? detail.message : 'No se pudo encolar el reintento.');
        return;
      }
      setRetried(true);
    } catch {
      setRetryError('No se pudo confirmar si se encoló el reintento.');
    } finally {
      setRetrying(false);
    }
  }

  async function applySolution() {
    closeButton.current?.focus({ preventScroll: true });
    setApplying(true);
    setApplyError('');
    try {
      const response = await fetch(path + '/apply-solution', { method: 'POST', signal: AbortSignal.timeout(12000) });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setApplyError(typeof detail?.message === 'string' ? detail.message : 'No se pudo aplicar la solución.');
        return;
      }
      setApplied(true);
    } catch {
      setApplyError('No se pudo confirmar si se aplicó la solución. Revisa la automatización del escenario.');
    } finally {
      setApplying(false);
    }
  }

  async function applySelectorRepair() {
    closeButton.current?.focus({ preventScroll: true });
    setApplyingSelector(true);
    setSelectorError('');
    try {
      const response = await fetch(path + '/apply-selector-repair', { method: 'POST', signal: AbortSignal.timeout(12000) });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        setSelectorError(typeof detail?.message === 'string' ? detail.message : 'No se pudo aplicar el locator propuesto.');
        return;
      }
      setSelectorApplied(true);
    } catch {
      setSelectorError('No se pudo confirmar si se aplicó el locator. Revisa la automatización del escenario.');
    } finally {
      setApplyingSelector(false);
    }
  }

  const repair = manifest?.frameRepair;
  // Se exige la terna completa: sin ordinal, sin acción nueva o sin la que
  // falló no hay nada que mostrar ni que aplicar.
  const selector = manifest?.diagnosis?.repair?.selector;
  const selectorRepair = selector?.ordinal && selector.action && selector.previousAction ? selector : null;
  const images = manifest?.manual?.screenshots.map(shot => ({
    src: shot.data, label: shot.filename, filename: shot.filename,
  })) ?? manifest?.screenshots.map(shot => ({
    src: `${path}/screenshot/${shot.key}`, label: `Paso ${shot.step} · ${shot.action}`, filename: `paso-${shot.step}.png`,
  })) ?? [];
  const current = images[index];
  const notes = manifest?.manual?.notes;
  const fileAvailable = !!(images.length || manifest?.video || manifest?.trace || notes);
  const videoUrl = manifest?.video ? `${path}/video/${manifest.video}` : null;
  function move(offset: number) {
    setIndex(value => Math.max(0, Math.min(images.length - 1, value + offset)));
  }

  return <div className="evidence-modal" role="dialog" aria-modal="true" aria-label={`Evidencias de ${title}`}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    }}>
    <div className="evidence-modal__box">
      <header>
        <h3>{title}</h3>
        {hasFailure && <div className="run-evidence-error-toggle">
          <button type="button" className="secondary" aria-expanded={showFailure} aria-controls={failureId}
            onClick={() => {
              if (!showFailure && content.current) content.current.scrollTop = 0;
              setShowFailure(value => !value);
            }}>{showFailure ? 'Ocultar error' : 'Ver error'}</button>
        </div>}
        <button ref={closeButton} type="button" aria-label="Cerrar evidencias" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="run-evidence-content" ref={content}>
        {hasFailure && <section id={failureId} className="run-evidence-error" aria-labelledby={failureId + '-title'} hidden={!showFailure}>
          <h4 id={failureId + '-title'}>Error de la ejecución</h4>
          {failureMessage ? <pre tabIndex={0}>{failureMessage}</pre>
            : <p>No se registró un mensaje de error para esta ejecución.</p>}
          {failureMessage && <div className="run-evidence-explanation">
            <h4>Descripción y posible solución</h4>
            {!explainFailure ? <p>El análisis con IA requiere permisos de edición y un plan que lo incluya.</p>
              : explanationError ? <div>
                <p role="status">El agente no pudo generar una explicación en este momento.</p>
                <button type="button" className="secondary" onClick={() => {
                  setExplanationError(false);
                  setExplanationRetry(value => value + 1);
                }}>Reintentar análisis</button>
              </div>
              : explanation ? <p>{explanation}</p>
              : <p role="status">El agente está analizando el error…</p>}
          </div>}
          {repair && explainFailure && <div className="run-evidence-explanation">
            <h4>Corrección propuesta por el agente</h4>
            <p>El elemento del paso {repair.step} apareció una sola vez dentro de este marco.
              La corrección ajusta dónde se busca el elemento y conserva la acción y las comprobaciones del escenario.</p>
            <pre>{repair.frames.join(' → ')}</pre>
            <div className="actions">
              <button type="button" onClick={() => void applySolution()} disabled={applying || applied}>
                {applying ? 'Aplicando…' : 'Aplicar solución'}
              </button>
            </div>
            {applied && <p role="status">Solución aplicada al código. Vuelve a ejecutar el escenario para comprobarla.</p>}
            {applyError && <p role="alert">{applyError}</p>}
          </div>}
          {selectorRepair && explainFailure && <div className="run-evidence-explanation">
            <h4>Locator alternativo propuesto</h4>
            <p>El selector del paso {selectorRepair.ordinal} no encontró el elemento.
              {selectorRepair.source?.kind === 'live-page'
                ? ' La página tenía otro elemento para ese paso'
                : ' El inventario de la última exploración ofrece uno distinto para ese paso'},
              emparejado porque {EVIDENCE_LABEL[selectorRepair.evidence ?? ''] ?? 'coincide con el inventario'}.
              Solo cambia dónde se busca el elemento: la acción, los datos y las comprobaciones del escenario se conservan.</p>
            <pre>{selectorRepair.previousAction}{'\n→ '}{selectorRepair.action}</pre>
            {selectorRepair.source?.kind === 'live-page'
              ? <p className="muted"><small>Comprobado en la página en el momento del fallo
                  {selectorRepair.source.capturedAt
                    ? ' (' + new Date(selectorRepair.source.capturedAt).toLocaleString('es-ES') + ')' : ''}:
                  ese locator resolvía exactamente un elemento. Que el locator exista está comprobado;
                  que el paso deba actuar sobre ese elemento lo decides tú.</small></p>
              : selectorRepair.source?.id && <p className="muted">
                <small>Exploración {selectorRepair.source.id}
                  {selectorRepair.source.finishedAt
                    ? ', terminada el ' + new Date(selectorRepair.source.finishedAt).toLocaleString('es-ES')
                    : ', sin fecha de fin registrada'}.
                  El inventario no acota su antigüedad: comprueba que esa exploración es lo bastante reciente antes de aplicar.</small>
              </p>}
            <div className="actions">
              <button type="button" onClick={() => void applySelectorRepair()} disabled={applyingSelector || selectorApplied}>
                {applyingSelector ? 'Aplicando…' : 'Aplicar locator propuesto'}
              </button>
            </div>
            {selectorApplied && <p role="status">Locator aplicado al código. Vuelve a ejecutar el escenario para comprobarlo.</p>}
            {selectorError && <p role="alert">{selectorError}</p>}
          </div>}
          {manifest && !repair && !selectorRepair && explainFailure && <p className="muted">Esta ejecución no tiene una corrección de código comprobable.</p>}
          {manifest?.diagnosis?.category && <div className="run-evidence-explanation run-evidence-diagnosis">
            <h4>Diagnóstico automático</h4>
            <p>
              <span className={`badge badge-category-${manifest.diagnosis.category}`}>
                {CATEGORY_LABEL[manifest.diagnosis.category] ?? manifest.diagnosis.category}
              </span>
              {typeof manifest.diagnosis.confidence === 'number' && <>
                {' '}· <small>confianza {Math.round(manifest.diagnosis.confidence * 100)}%</small>
              </>}
            </p>
            {manifest.diagnosis.suggestedAction && <p>{manifest.diagnosis.suggestedAction}</p>}
            {manifest.diagnosis.signals && manifest.diagnosis.signals.length > 0 && <>
              <h5>Señales detectadas</h5>
              <ul className="run-evidence-signals">
                {manifest.diagnosis.signals.map(signal => (
                  <li key={signal.code}>
                    <code>{signal.code}</code>
                    <small className="muted"> · {signal.category} · peso {signal.weight}</small>
                    {signal.excerpt && <div><small><q>{signal.excerpt}</q></small></div>}
                  </li>
                ))}
              </ul>
            </>}
            {manifest.diagnosis.repair?.strategy && <>
              <h5>Reparación recomendada</h5>
              <p>
                <code>{manifest.diagnosis.repair.strategy}</code>
                {manifest.diagnosis.repair.executor && <small className="muted"> · ejecuta: {manifest.diagnosis.repair.executor}</small>}
              </p>
              {manifest.diagnosis.repair.rationale && <p className="muted">{manifest.diagnosis.repair.rationale}</p>}
              {manifest.diagnosis.repair.attempts && manifest.diagnosis.repair.attempts.length > 0 && <>
                <small className="muted">Intentos realizados: {manifest.diagnosis.repair.attempts.length}</small>
              </>}
              {RUNNER_EXECUTABLE_STRATEGIES.has(manifest.diagnosis.repair.strategy) && <div className="actions" style={{ marginTop: 8 }}>
                <button type="button" onClick={() => void retryWithRepair()} disabled={retrying || retried}>
                  {retrying ? 'Encolando…' : retried ? 'Encolado' : 'Reintentar con estrategia'}
                </button>
                {retryError && <p role="alert">{retryError}</p>}
                {retried && <p role="status">Se encoló un nuevo run con la estrategia recomendada. Abre la lista de ejecuciones para seguirlo.</p>}
              </div>}
            </>}
          </div>}
        </section>}
        {error && <div role="alert"><p>{error}</p><button type="button" className="secondary" onClick={() => {
          setError(''); setRetry(value => value + 1);
        }}>Reintentar</button></div>}
        {!error && !manifest && <p role="status">Cargando evidencias…</p>}
        {manifest && !fileAvailable && <p>Sin evidencias guardadas para esta ejecución.</p>}
        {notes && <section><h4>Notas de la ejecución</h4><p>{notes}</p></section>}
        {current && <section aria-label="Capturas">
          <h4>{manifest?.manual ? 'Imágenes adjuntas' : 'Capturas por paso'}</h4>
          <EvidenceFrame target={manifest?.manual ? {} : target ?? {}} src={current.src} alt={current.label}
            caption={`${current.label} · ${index + 1} de ${images.length}`} />
          <div className="actions">
            {images.length > 1 && <>
              <button type="button" className="secondary" onClick={() => move(-1)} disabled={index === 0} aria-label="Captura anterior"><ChevronLeft size={14} /></button>
              <button type="button" className="secondary" onClick={() => move(1)} disabled={index === images.length - 1} aria-label="Captura siguiente"><ChevronRight size={14} /></button>
            </>}
            <a href={current.src} download={current.filename}><Download size={12} /> Descargar imagen</a>
          </div>
        </section>}
        {videoUrl && <section aria-label="Video de ejecución">
          <h4>Video de ejecución</h4>
          <video controls preload="metadata" src={videoUrl} />
          <a href={videoUrl} download={`video-${resultId}.webm`}><Download size={12} /> Descargar video</a>
        </section>}
        {manifest?.visual && <section aria-label="Comparación visual">
          <h4>Visual</h4>
          <p>
            <span className={`badge badge-visual-${manifest.visual.status}`}>{VISUAL_LABEL[manifest.visual.status]}</span>
            {' '}<small className="muted">hash <code>{manifest.visual.hash.slice(0, 12)}…</code></small>
            {typeof manifest.visual.diffRatio === 'number' && <small className="muted"> · diferencia {(manifest.visual.diffRatio * 100).toFixed(2)}%</small>}
          </p>
          {manifest.visual.status === 'changed' && manifest.visual.previousHash && <p className="muted">
            <small>Baseline anterior: <code>{manifest.visual.previousHash.slice(0, 12)}…</code>. Revisa manualmente si la diferencia es esperada antes de aprobar un baseline nuevo.</small>
          </p>}
          {(manifest.visual.imageKey || manifest.visual.status === 'changed') && <div className="visual-compare">
            {manifest.visual.status === 'changed' && scenarioId && <figure>
              <figcaption><small>Baseline</small></figcaption>
              <img src={`/api/projects/${projectId}/scenarios/${scenarioId}/visual-baseline/image${environmentId ? `?environmentId=${environmentId}` : ''}`} alt="Baseline visual" />
            </figure>}
            {manifest.visual.imageKey && <figure>
              <figcaption><small>Este run</small></figcaption>
              <img src={`${path}/screenshot/${manifest.visual.imageKey}`} alt="Captura del run" />
            </figure>}
            {manifest.visual.diffImageKey && <figure>
              <figcaption><small>Diferencia</small></figcaption>
              <img src={`${path}/screenshot/${manifest.visual.diffImageKey}`} alt="Diferencia visual resaltada" />
            </figure>}
          </div>}
          {manifest.visual.status === 'changed' && <div className="actions">
            <button type="button" onClick={() => void approveBaseline()} disabled={approvingBaseline || baselineApproved}>
              {approvingBaseline ? 'Aprobando…' : baselineApproved ? 'Aprobado' : 'Aprobar baseline'}
            </button>
            {baselineError && <p role="alert">{baselineError}</p>}
            {baselineApproved && <p role="status">Baseline aprobado. El próximo run lo tomará como referencia.</p>}
          </div>}
        </section>}
        {manifest?.axe && manifest.axe.violations.length > 0 && <section aria-label="Accesibilidad">
          <h4>Accesibilidad (axe-core)</h4>
          <p className="muted">
            {manifest.axe.violations.length} regla{manifest.axe.violations.length > 1 ? 's' : ''} con hallazgos sobre {manifest.axe.url ?? 'la página'}.
          </p>
          <ul className="axe-violations">
            {manifest.axe.violations.slice(0, 10).map(violation => (
              <li key={violation.id}>
                <div>
                  <code>{violation.id}</code>
                  {violation.impact && <span className={`badge badge-axe-${violation.impact}`} style={{ marginLeft: 6 }}>{violation.impact}</span>}
                </div>
                <div className="muted"><small>{violation.help}</small></div>
                {violation.nodes.length > 0 && <ul className="axe-nodes">
                  {violation.nodes.slice(0, 3).map((node, i) => (
                    <li key={i}>
                      <code>{node.target.join(' ') || '—'}</code>
                      {node.failureSummary && <div className="muted"><small>{node.failureSummary}</small></div>}
                    </li>
                  ))}
                  {violation.nodes.length > 3 && <li className="muted"><small>y {violation.nodes.length - 3} nodo(s) más…</small></li>}
                </ul>}
                {violation.helpUrl && /^https?:\/\//i.test(violation.helpUrl) && <a href={violation.helpUrl} target="_blank" rel="noreferrer noopener"><small>Documentación</small></a>}
              </li>
            ))}
            {manifest.axe.violations.length > 10 && <li className="muted"><small>y {manifest.axe.violations.length - 10} regla(s) más…</small></li>}
          </ul>
        </section>}
        {manifest?.trace && <a href={`${base}/trace/${resultId}`} download={`trace-${resultId}.zip`}>
          <Download size={12} /> Descargar traza (.zip)
        </a>}
      </div>
    </div>
  </div>;
}
