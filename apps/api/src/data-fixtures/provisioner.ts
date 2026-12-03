// Provisioner determinista para DataFixture. Toma la secuencia declarativa
// de pasos (fetch HTTP) y los ejecuta contra el entorno autorizado, validando
// cada URL con el url-guard existente para no salirse del alcance declarado.
//
// La ejecución real de fetch se inyecta para que los tests no toquen la red.
// El productor expone un helper `defaultFetch` que delega al global.

import { validateExplorationUrl, defaultResolver, type AddressResolver, type GuardScope } from '../exploration/url-guard';
import { validateSchema, type JsonSchema } from './response-schema';

export const MAX_STEPS = 20;
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;
export const DEFAULT_TIMEOUT_MS = 15000;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']);
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

// Aserción sobre el cuerpo JSON de la respuesta. Exactamente UNA condición por
// entrada: equals (igualdad profunda), contains (substring sobre el valor
// stringificado) o exists (presencia del path).
export type FixtureAssertion = {
  path: string;
  equals?: unknown;
  contains?: string;
  exists?: boolean;
};

export type FixtureStep = {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  expectStatus?: number[];
  // Chaining: extrae valores del cuerpo JSON de la respuesta a un contexto que
  // los pasos siguientes interpolan con {{nombre}}. Mapa nombre -> json-path.
  capture?: Record<string, string>;
  // Contract testing ligero: aserciones sobre el cuerpo de la respuesta.
  expectBody?: FixtureAssertion[];
  // Contract testing de forma: valida el cuerpo contra un JSON Schema (subset).
  expectSchema?: JsonSchema;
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
  captured?: string[];
  error?: string;
};

export type ProvisionResult = {
  ok: boolean;
  results: ProvisionStepResult[];
  abortedAt?: number;
  error?: string;
};

export type FetchResponse = { status: number; body?: string };
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<FetchResponse>;

export function defaultFetch(): FetchLike {
  return async (url, init) => {
    const response = await fetch(url, { ...init, redirect: 'manual' });
    // Leemos el cuerpo acotado para habilitar capture/expectBody sin exponerse
    // a respuestas enormes. Si no es texto legible, body queda undefined.
    let body: string | undefined;
    try {
      const text = await response.text();
      body = text.length > MAX_RESPONSE_BYTES ? text.slice(0, MAX_RESPONSE_BYTES) : text;
    } catch { /* respuesta sin cuerpo legible */ }
    return { status: response.status, body };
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

    // VAR_NAME admite "__proto__", así que el mismo cuidado que en
    // openapi-import: sobre un objeto literal esa captura se descartaría sin
    // aviso al chocar con el setter del prototipo.
    const capture = new Map<string, string>();
    if (step.capture && typeof step.capture === 'object' && !Array.isArray(step.capture)) {
      for (const [name, jsonPath] of Object.entries(step.capture as Record<string, unknown>)) {
        if (VAR_NAME.test(name) && typeof jsonPath === 'string' && jsonPath.length <= 200) capture.set(name, jsonPath);
      }
    }

    const expectBody: FixtureAssertion[] = [];
    if (Array.isArray(step.expectBody)) {
      for (const raw of step.expectBody.slice(0, 20)) {
        if (!raw || typeof raw !== 'object') continue;
        const a = raw as Record<string, unknown>;
        if (typeof a.path !== 'string' || a.path.length > 200) continue;
        if ('equals' in a) expectBody.push({ path: a.path, equals: a.equals });
        else if (typeof a.contains === 'string') expectBody.push({ path: a.path, contains: a.contains.slice(0, 500) });
        else if (a.exists === true || a.exists === false) expectBody.push({ path: a.path, exists: a.exists });
      }
    }

    const expectSchema = step.expectSchema && typeof step.expectSchema === 'object' && !Array.isArray(step.expectSchema)
      ? step.expectSchema as JsonSchema : undefined;

    steps.push({
      method, path,
      ...(step.body !== undefined ? { body: step.body } : {}),
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(expectStatus ? { expectStatus } : {}),
      ...(capture.size ? { capture: Object.fromEntries(capture) } : {}),
      ...(expectBody.length ? { expectBody } : {}),
      ...(expectSchema ? { expectSchema } : {}),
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
  const context: Record<string, string> = {};
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    // Interpola {{var}} con lo capturado en pasos previos (chaining).
    const interpolatedPath = interpolate(step.path, context);
    const url = resolveUrl(base, interpolatedPath);
    if (!url) {
      results.push({ index: i, method: step.method, url: interpolatedPath, status: null, ok: false, durationMs: 0, error: 'invalid-path' });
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
    const bodyText = step.body !== undefined ? safeStringify(interpolateDeep(step.body, context)) : undefined;
    if (bodyText && Buffer.byteLength(bodyText, 'utf8') > MAX_BODY_BYTES) {
      results.push({ index: i, method: step.method, url, status: null, ok: false, durationMs: 0, error: 'body-too-large' });
      return { ok: false, results, abortedAt: i, error: 'body-too-large' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(step.headers ?? {})) headers[k] = interpolate(v, context);
    if (bodyText && !hasHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json';
    const startedAt = Date.now();
    try {
      const response = await fetchImpl(url, { method: step.method, headers, body: bodyText, signal: controller.signal });
      const durationMs = Date.now() - startedAt;
      const expected = step.expectStatus ?? [200, 201, 202, 204];
      if (!expected.includes(response.status)) {
        results.push({ index: i, method: step.method, url, status: response.status, ok: false, durationMs, error: 'unexpected-status' });
        return { ok: false, results, abortedAt: i, error: 'unexpected-status' };
      }
      // El cuerpo se parsea como JSON solo si capture, expectBody o
      // expectSchema lo piden.
      const needsBody = (step.capture && Object.keys(step.capture).length > 0)
        || (step.expectBody && step.expectBody.length > 0)
        || step.expectSchema !== undefined;
      let parsed: unknown;
      if (needsBody) {
        try { parsed = response.body ? JSON.parse(response.body) : undefined; }
        catch {
          results.push({ index: i, method: step.method, url, status: response.status, ok: false, durationMs, error: 'response-not-json' });
          return { ok: false, results, abortedAt: i, error: 'response-not-json' };
        }
      }
      // Contract testing de forma: valida el cuerpo contra el JSON Schema.
      if (step.expectSchema) {
        const schemaErrors = validateSchema(parsed, step.expectSchema);
        if (schemaErrors.length > 0) {
          const detail = schemaErrors.slice(0, 3).map(e => `${e.path}: ${e.message}`).join('; ');
          results.push({ index: i, method: step.method, url, status: response.status, ok: false, durationMs, error: 'schema-mismatch:' + detail });
          return { ok: false, results, abortedAt: i, error: 'schema-mismatch' };
        }
      }
      // Aserciones de contrato sobre la respuesta.
      if (step.expectBody) {
        for (const assertion of step.expectBody) {
          const detail = evalAssertion(parsed, assertion);
          if (detail) {
            results.push({ index: i, method: step.method, url, status: response.status, ok: false, durationMs, error: 'assertion-failed:' + detail });
            return { ok: false, results, abortedAt: i, error: 'assertion-failed' };
          }
        }
      }
      // Captura para los pasos siguientes (chaining).
      const captured: string[] = [];
      if (step.capture) {
        for (const [name, jsonPath] of Object.entries(step.capture)) {
          const value = getJsonPath(parsed, jsonPath);
          if (value === undefined) {
            results.push({ index: i, method: step.method, url, status: response.status, ok: false, durationMs, error: 'capture-missing:' + name });
            return { ok: false, results, abortedAt: i, error: 'capture-missing' };
          }
          context[name] = typeof value === 'string' ? value : JSON.stringify(value);
          captured.push(name);
        }
      }
      results.push({ index: i, method: step.method, url, status: response.status, ok: true, durationMs, ...(captured.length ? { captured } : {}) });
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

// Reemplaza {{var}} por el valor del contexto. Una var sin valor queda tal cual
// (se detectará como path/estado inválido aguas abajo).
function interpolate(text: string, context: Record<string, string>): string {
  return text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(context, name) ? context[name] : match);
}

// Interpola recursivamente los strings de un valor (body objeto/array).
function interpolateDeep(value: unknown, context: Record<string, string>): unknown {
  if (typeof value === 'string') return interpolate(value, context);
  if (Array.isArray(value)) return value.map(v => interpolateDeep(v, context));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolateDeep(v, context);
    return out;
  }
  return value;
}

// Dot-path sobre JSON: "a.b.0.c". Devuelve undefined si no existe.
function getJsonPath(root: unknown, jsonPath: string): unknown {
  const parts = jsonPath.split('.').filter(Boolean);
  let current: unknown = root;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (typeof current === 'object') {
      if (!Object.prototype.hasOwnProperty.call(current, part)) return undefined;
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

// Devuelve null si la aserción pasa, o un detalle corto del fallo.
function evalAssertion(root: unknown, assertion: FixtureAssertion): string | null {
  const value = getJsonPath(root, assertion.path);
  if (assertion.exists !== undefined) {
    const present = value !== undefined;
    return present === assertion.exists ? null : `${assertion.path} exists=${present}`;
  }
  if (assertion.contains !== undefined) {
    const text = value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value));
    return text.includes(assertion.contains) ? null : `${assertion.path} no contiene "${assertion.contains}"`;
  }
  // equals: igualdad profunda por JSON canónico.
  return deepEqual(value, assertion.equals) ? null : `${assertion.path} != esperado`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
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
