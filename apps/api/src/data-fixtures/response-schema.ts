// Validador de esquema de respuesta: un subconjunto determinista de JSON
// Schema suficiente para contract testing de APIs REST, sin dependencia
// externa. Soporta type, properties, required, additionalProperties, items,
// enum, nullable y los combinadores básicos. Devuelve la lista de errores
// (vacía = válido) con la ruta de cada fallo, para mensajes accionables.
//
// No pretende cubrir JSON Schema completo (no hay $ref, allOf/anyOf, patterns
// numéricos, formats): cubre la forma de una respuesta típica. Lo que no
// entiende, lo ignora en vez de fallar, para no rechazar esquemas válidos.

export type JsonSchema = {
  type?: SchemaType | SchemaType[];
  nullable?: boolean;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  enum?: unknown[];
  minItems?: number;
  maxItems?: number;
};

type SchemaType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

export type SchemaError = { path: string; message: string };

export const MAX_SCHEMA_DEPTH = 12;

export function validateSchema(value: unknown, schema: JsonSchema, path = '$'): SchemaError[] {
  return validateAt(value, schema, path, 0);
}

function validateAt(value: unknown, schema: JsonSchema, path: string, depth: number): SchemaError[] {
  if (depth > MAX_SCHEMA_DEPTH) return [];
  if (!schema || typeof schema !== 'object') return [];
  const errors: SchemaError[] = [];

  if (value === null) {
    if (schema.nullable || typeHas(schema.type, 'null')) return [];
    if (schema.type !== undefined) return [{ path, message: 'es null pero el esquema no lo permite' }];
    return [];
  }

  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    errors.push({ path, message: `tipo ${describe(value)} no coincide con ${JSON.stringify(schema.type)}` });
    return errors; // sin tipo correcto no vale validar más profundo
  }

  if (Array.isArray(schema.enum) && !schema.enum.some(e => deepEqual(e, value))) {
    errors.push({ path, message: `valor fuera del enum permitido` });
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push({ path, message: `tiene ${value.length} items, mínimo ${schema.minItems}` });
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push({ path, message: `tiene ${value.length} items, máximo ${schema.maxItems}` });
    }
    if (schema.items) {
      value.forEach((item, i) => errors.push(...validateAt(item, schema.items!, `${path}[${i}]`, depth + 1)));
    }
    return errors;
  }

  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) {
        errors.push({ path: `${path}.${key}`, message: 'falta una propiedad requerida' });
      }
    }
    if (schema.properties) {
      for (const [key, subSchema] of Object.entries(schema.properties)) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          errors.push(...validateAt(obj[key], subSchema, `${path}.${key}`, depth + 1));
        }
      }
    }
    if (schema.additionalProperties === false && schema.properties) {
      const allowed = new Set(Object.keys(schema.properties));
      for (const key of Object.keys(obj)) {
        if (!allowed.has(key)) errors.push({ path: `${path}.${key}`, message: 'propiedad no permitida' });
      }
    } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object' && schema.properties) {
      const declared = new Set(Object.keys(schema.properties));
      for (const [key, v] of Object.entries(obj)) {
        if (!declared.has(key)) errors.push(...validateAt(v, schema.additionalProperties, `${path}.${key}`, depth + 1));
      }
    }
  }

  return errors;
}

function matchesType(value: unknown, type: SchemaType | SchemaType[]): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some(t => matchesOne(value, t));
}

function matchesOne(value: unknown, type: SchemaType): boolean {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return !!value && typeof value === 'object' && !Array.isArray(value);
    case 'null': return value === null;
    default: return true;
  }
}

function typeHas(type: SchemaType | SchemaType[] | undefined, needle: SchemaType): boolean {
  if (type === undefined) return false;
  return Array.isArray(type) ? type.includes(needle) : type === needle;
}

// Solo se llama tras descartar null en validateAt, así que no hace falta
// distinguirlo aquí.
function describe(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a && b && typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}
