// Importa un documento OpenAPI 3.x (ya parseado como objeto) y genera pasos
// sugeridos para un DataFixture: por cada operación (path + método), un paso
// con el método, la ruta con parámetros en formato {{param}}, los status 2xx
// declarados y un expectSchema derivado del esquema de la respuesta JSON 2xx.
//
// Resuelve $ref internos (#/components/schemas/X) y convierte el esquema
// OpenAPI al subset de JSON Schema de response-schema.ts. No toca la red ni
// la BD; es determinista y acotado.

import type { JsonSchema } from './response-schema';

export const MAX_OPERATIONS = 100;
export const MAX_REF_DEPTH = 8;

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch'] as const;

export type ImportedStep = {
  method: string;
  path: string;
  expectStatus?: number[];
  expectSchema?: JsonSchema;
};

export type OpenApiImportResult = {
  steps: ImportedStep[];
  warnings: string[];
};

export function importOpenApi(doc: unknown): OpenApiImportResult {
  const warnings: string[] = [];
  if (!doc || typeof doc !== 'object') return { steps: [], warnings: ['El documento no es un objeto JSON.'] };
  const root = doc as Record<string, unknown>;
  const paths = root.paths && typeof root.paths === 'object' ? root.paths as Record<string, unknown> : null;
  if (!paths) return { steps: [], warnings: ['El documento no tiene "paths".'] };

  const steps: ImportedStep[] = [];
  for (const [rawPath, pathItemRaw] of Object.entries(paths)) {
    if (steps.length >= MAX_OPERATIONS) { warnings.push(`Se alcanzó el máximo de ${MAX_OPERATIONS} operaciones; el resto se omitió.`); break; }
    if (!pathItemRaw || typeof pathItemRaw !== 'object') continue;
    const pathItem = pathItemRaw as Record<string, unknown>;
    const path = convertPath(rawPath);
    for (const method of HTTP_METHODS) {
      const opRaw = pathItem[method];
      if (!opRaw || typeof opRaw !== 'object') continue;
      if (steps.length >= MAX_OPERATIONS) break;
      const op = opRaw as Record<string, unknown>;
      const responses = op.responses && typeof op.responses === 'object' ? op.responses as Record<string, unknown> : {};
      const successCodes = Object.keys(responses)
        .map(c => Number(c))
        .filter(n => Number.isInteger(n) && n >= 200 && n < 300);
      const step: ImportedStep = { method: method.toUpperCase(), path };
      if (successCodes.length) step.expectStatus = successCodes;
      const schema = extractResponseSchema(responses, root, warnings);
      if (schema) step.expectSchema = schema;
      steps.push(step);
    }
  }
  if (steps.length === 0) warnings.push('No se encontraron operaciones con métodos HTTP soportados.');
  return { steps, warnings };
}

// /users/{id}/orders/{orderId} -> /users/{{id}}/orders/{{orderId}}
function convertPath(rawPath: string): string {
  return rawPath.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => `{{${name}}}`);
}

function extractResponseSchema(responses: Record<string, unknown>, root: Record<string, unknown>, warnings: string[]): JsonSchema | undefined {
  const code = Object.keys(responses).find(c => { const n = Number(c); return Number.isInteger(n) && n >= 200 && n < 300; });
  if (!code) return undefined;
  const response = responses[code];
  if (!response || typeof response !== 'object') return undefined;
  const content = (response as Record<string, unknown>).content;
  if (!content || typeof content !== 'object') return undefined;
  const json = (content as Record<string, unknown>)['application/json'];
  if (!json || typeof json !== 'object') return undefined;
  const rawSchema = (json as Record<string, unknown>).schema;
  if (!rawSchema || typeof rawSchema !== 'object') return undefined;
  return convertSchema(rawSchema as Record<string, unknown>, root, new Set(), 0, warnings);
}

// Convierte un esquema OpenAPI al subset de JSON Schema. Resuelve $ref, corta
// recursión por refs circulares (set de visitados) y profundidad.
function convertSchema(
  schema: Record<string, unknown>, root: Record<string, unknown>,
  seenRefs: Set<string>, depth: number, warnings: string[],
): JsonSchema | undefined {
  if (depth > MAX_REF_DEPTH) return undefined;

  if (typeof schema.$ref === 'string') {
    const ref = schema.$ref;
    if (seenRefs.has(ref)) return {}; // circular: esquema abierto
    const resolved = resolveRef(ref, root);
    if (!resolved) { warnings.push(`No se pudo resolver $ref ${ref}.`); return undefined; }
    return convertSchema(resolved, root, new Set(seenRefs).add(ref), depth + 1, warnings);
  }

  const out: JsonSchema = {};

  // Tipo (3.0: string + nullable; 3.1: type array con "null").
  if (typeof schema.type === 'string') out.type = schema.type as JsonSchema['type'];
  else if (Array.isArray(schema.type)) {
    const types = schema.type.filter((t): t is string => typeof t === 'string');
    if (types.length) out.type = types as JsonSchema['type'];
  }
  if (schema.nullable === true) out.nullable = true;

  if (Array.isArray(schema.enum)) out.enum = schema.enum.slice(0, 50);

  if (schema.properties && typeof schema.properties === 'object') {
    // Los nombres vienen del documento que sube el usuario. Se acumulan en un
    // Map y se materializan con fromEntries: sobre un objeto literal, una
    // propiedad llamada "__proto__" cae en el setter del prototipo, se pierde
    // de Object.keys y deja el resultado con la cadena de prototipos tocada.
    // Así se conserva como propiedad propia, que es lo que declara el esquema.
    const props = new Map<string, JsonSchema>();
    for (const [key, sub] of Object.entries(schema.properties as Record<string, unknown>)) {
      if (sub && typeof sub === 'object') {
        const converted = convertSchema(sub as Record<string, unknown>, root, seenRefs, depth + 1, warnings);
        if (converted) props.set(key, converted);
      }
    }
    if (props.size) out.properties = Object.fromEntries(props);
    if (!out.type) out.type = 'object';
  }

  if (Array.isArray(schema.required)) {
    const req = schema.required.filter((r): r is string => typeof r === 'string');
    if (req.length) out.required = req;
  }

  if (schema.items && typeof schema.items === 'object') {
    const items = convertSchema(schema.items as Record<string, unknown>, root, seenRefs, depth + 1, warnings);
    if (items) out.items = items;
    if (!out.type) out.type = 'array';
  }

  if (schema.additionalProperties === false) out.additionalProperties = false;
  else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    const ap = convertSchema(schema.additionalProperties as Record<string, unknown>, root, seenRefs, depth + 1, warnings);
    if (ap) out.additionalProperties = ap;
  }

  if (typeof schema.minItems === 'number') out.minItems = schema.minItems;
  if (typeof schema.maxItems === 'number') out.maxItems = schema.maxItems;

  return out;
}

// Resuelve un puntero JSON interno tipo #/components/schemas/User.
function resolveRef(ref: string, root: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!ref.startsWith('#/')) return undefined;
  const parts = ref.slice(2).split('/').map(decodePointer);
  let current: unknown = root;
  for (const part of parts) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current && typeof current === 'object' ? current as Record<string, unknown> : undefined;
}

function decodePointer(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}
