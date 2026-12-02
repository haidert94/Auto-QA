// Provisioner determinista para DataFixture. Toma la secuencia declarativa
// de pasos (fetch HTTP) y los ejecuta contra el entorno autorizado, validando
// cada URL con el url-guard existente para no salirse del alcance declarado.
//
// La ejecución real de fetch se inyecta para que los tests no toquen la red.
// El productor expone un helper `defaultFetch` que delega al global.

import { validateExplorationUrl, defaultResolver, type AddressResolver, type GuardScope } from '../exploration/url-guard';

export const MAX_STEPS = 20;
export const MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 15000;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']);

export type FixtureStep = {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  expectStatus?: number[];
};

export type ProvisionEnvironment = {
  baseUrl: string;
  allowedHosts: string[];
  allowedPaths?: string[];
  excludedPaths?: string[];
};

export type ProvisionStepResult = {
  index: number;
  method: string;
  url: string;
  status: number | null;
  ok: boolean;
  durationMs: number;
  error?: string;
};

export type ProvisionResult = {
  ok: boolean;
  results: ProvisionStepResult[];
  abortedAt?: number;
  error?: string;
};

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number }>;

export function defaultFetch(): FetchLike {
  return async (url, init) => {
    const response = await fetch(url, { ...init, redirect: 'manual' });
    return { status: response.status };
  };
}

export function readFixtureSteps(raw: unknown): FixtureStep[] {
  if (!Array.isArray(raw)) return [];
  const steps: FixtureStep[] = [];
  for (const entry of raw.slice(0, MAX_STEPS)) {
    if (!entry || typeof entry !== 'object') continue;
    const step = entry as Record<string, unknown>;
    const method = typeof step.method === 'string' ? step.method.trim().toUpperCase() : '';
    const path = typeof step.path === 'string' ? step.path.trim() : '';
    if (!ALLOWED_METHODS.has(method) || !path) continue;
    const headersRaw = step.headers && typeof step.headers === 'object' && !Array.isArray(step.headers)
      ? step.headers as Record<string, unknown> : {};
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(headersRaw)) {
      if (typeof key === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(key) && typeof value === 'string') {
        headers[key] = value.slice(0, 1000);
      }
    }
    const expectStatus = Array.isArray(step.expectStatus)
      ? step.expectStatus.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 100 && n < 600).slice(0, 10)
      : undefined;
    steps.push({
      method, path,
      ...(step.body !== undefined ? { body: step.body } : {}),
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(expectStatus ? { expectStatus } : {}),
    });
  }
  return steps;
}

export async function provisionFixture(
  steps: ReadonlyArray<FixtureStep>,
  environment: ProvisionEnvironment,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number; resolver?: AddressResolver } = {},
): Promise<ProvisionResult> {
  const fetchImpl = opts.fetchImpl ?? defaultFetch();
  const resolver = opts.resolver ?? defaultResolver;
  const timeoutMs = Math.min(60000, Math.max(1000, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));

  if (!environment.baseUrl) return { ok: false, results: [], error: 'environment-missing-base-url' };

  let base: URL;
  try { base = new URL(environment.baseUrl); }
  catch { return { ok: false, results: [], error: 'environment-invalid-base-url' }; }

  const scope: GuardScope = {
    allowedHosts: environment.allowedHosts.slice(0, 50),
    allowedPaths: environment.allowedPaths?.slice(0, 50),
    excludedPaths: environment.excludedPaths?.slice(0, 50),
  };

  const results: ProvisionStepResult[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const url = resolveUrl(base, step.path);
    if (!url) {
      results.push({ index: i, method: step.method, url: step.path, status: null, ok: false, durationMs: 0, error: 'invalid-path' });
      return { ok: false, results, abortedAt: i, error: 'invalid-path' };
    }
    // Guard ASÍNCRONO: además del alcance (host/path), resuelve DNS y bloquea
    // IPs privadas/loopback/link-local/metadata (SSRF, DNS rebinding). Es el
    // mismo guard que usa todo egreso real del explorer; el provisioner también
    // hace fetch server-side, así que no puede quedarse en el chequeo síncrono.
    const guard = await validateExplorationUrl(url, scope, resolver);
    if (!guard.ok) {
      results.push({ index: i, method: step.method, url, status: null, ok: false, durationMs: 0, error: 'scope-rejected:' + guard.issue });
      return { ok: false, results, abortedAt: i, error: 'scope-rejected' };
    }
    const bodyText = step.body !== undefined ? safeStringify(step.body) : undefined;
    if (bodyText && Buffer.byteLength(bodyText, 'utf8') > MAX_BODY_BYTES) {
      results.push({ index: i, method: step.method, url, status: null, ok: false, durationMs: 0, error: 'body-too-large' });
      return { ok: false, results, abortedAt: i, error: 'body-too-large' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = { ...step.headers };
    if (bodyText && !hasHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json';
    const startedAt = Date.now();
    try {
      const response = await fetchImpl(url, { method: step.method, headers, body: bodyText, signal: controller.signal });
      const durationMs = Date.now() - startedAt;
      const expected = step.expectStatus ?? [200, 201, 202, 204];
      const ok = expected.includes(response.status);
      results.push({ index: i, method: step.method, url, status: response.status, ok, durationMs });
      if (!ok) return { ok: false, results, abortedAt: i, error: 'unexpected-status' };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const message = err instanceof Error ? err.message : String(err);
      results.push({ index: i, method: step.method, url, status: null, ok: false, durationMs, error: 'fetch-failed:' + message.slice(0, 200) });
      return { ok: false, results, abortedAt: i, error: 'fetch-failed' };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: true, results };
}

function resolveUrl(base: URL, path: string): string | null {
  // Solo aceptamos paths absolutos bajo el baseUrl. No permitimos esquema.
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  if (!path.startsWith('/')) return null;
  try {
    const url = new URL(path, base.origin + base.pathname.replace(/\/+$/, '') + '/');
    // Mantenemos solo rutas bajo el host del baseUrl.
    if (url.host !== base.host) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function hasHeader(headers: Record<string, string>, needle: string): boolean {
  const lower = needle.toLowerCase();
  return Object.keys(headers).some(key => key.toLowerCase() === lower);
}
