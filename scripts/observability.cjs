'use strict';

// Observabilidad del proceso único de Hostinger (ver docs/DEPLOY.md).
//
// No hay servicio externo a propósito: Hostinger ya captura stdout y stderr
// (`hosting_nodejs_runtime-logs`), así que cada evento se emite como una
// línea JSON y se consulta desde ahí. Nada sale del servidor.
//
// Todo lo que se escribe pasa por `redact`, porque un stack de Prisma puede
// traer la cadena de conexión completa y `AGENTS.md` prohíbe registrar
// credenciales. La redacción es defensa en profundidad, no permiso para
// pasar secretos: el llamador sigue siendo responsable de qué campos manda.

// Variables cuyo VALOR nunca debe aparecer en un log.
const SECRET_ENV = [
  'DATABASE_URL', 'DIRECT_URL', 'DATABASE_URL_UNPOOLED',
  'AUTOQA_SECRET_KEY', 'AUTOQA_DOCUMENTS_TOKEN', 'AUTOQA_ADMIN_TOKEN',
  'AUTOQA_SMTP_PASS', 'AUTOQA_ANTHROPIC_API_KEY', 'AUTOQA_OPENAI_API_KEY',
  'AUTOQA_S3_ACCESS_KEY', 'AUTOQA_S3_SECRET_KEY',
  'AUTOQA_GITHUB_TOKEN', 'AUTOQA_GITHUB_VALIDATION_TOKEN',
  'AUTOQA_VALIDATION_SECRET', 'AUTOQA_BROWSERSTACK_ACCESS_KEY',
  'AUTOQA_SANDBOX_PAYMENT_SECRET',
];

const MAX_MESSAGE = 2000;

// Sustituye credenciales embebidas en URLs y los valores de SECRET_ENV.
function redact(text, env) {
  const source = env || process.env;
  let out = String(text == null ? '' : text);
  // El valor exacto va PRIMERO: si se dejara para después, el regex de abajo
  // ya habría reescrito el userinfo de la URL y la cadena completa dejaría de
  // casar, sobreviviendo el resto (host, base, query) en el log.
  for (const name of SECRET_ENV) {
    const value = source[name];
    // Por debajo de 8 caracteres el valor es demasiado corto para sustituirlo
    // sin destrozar texto legítimo ("true", un puerto, una ruta).
    if (typeof value === 'string' && value.length >= 8) out = out.split(value).join('***');
  }
  // Red de seguridad para las URLs que no vienen de SECRET_ENV: se quita el
  // usuario y la clave, y se conserva el host porque sirve para diagnosticar.
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1***:***@');
  return out.length > MAX_MESSAGE ? out.slice(0, MAX_MESSAGE) + '…' : out;
}

// Describe un error (o cualquier cosa lanzada) sin perder el stack.
function describe(value, env) {
  if (value instanceof Error) return redact(value.stack || value.name + ': ' + value.message, env);
  return redact(value, env);
}

// Una línea JSON por evento. Los campos undefined se omiten.
function logLine(level, event, fields, now) {
  const record = { ts: (now || new Date()).toISOString(), level, event };
  for (const [key, value] of Object.entries(fields || {})) {
    if (value !== undefined) record[key] = value;
  }
  return JSON.stringify(record);
}

function log(level, event, fields) {
  const line = logLine(level, event, fields);
  if (level === 'error') console.error(line);
  else console.log(line);
}

const HEALTH_PATHS = new Set(['/healthz', '/healthz/']);

function isHealthPath(url) {
  return HEALTH_PATHS.has(String(url == null ? '' : url).split('?')[0]);
}

function healthPayload(startedAt, now) {
  const moment = typeof now === 'number' ? now : Date.now();
  return {
    status: 'ok',
    uptimeSeconds: Math.max(0, Math.round((moment - startedAt) / 1000)),
    startedAt: new Date(startedAt).toISOString(),
    pid: process.pid,
  };
}

// Responde /healthz antes de delegar en Next. Se atiende aquí y no con un
// route.ts para que siga contestando aunque el handler de Next se atasque,
// que es justo cuando hace falta saberlo. Devuelve true si lo atendió.
function handleHealth(req, res, startedAt, now) {
  if (!isHealthPath(req.url)) return false;
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const body = JSON.stringify(healthPayload(startedAt, now));
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(Buffer.byteLength(body)),
  });
  res.end(method === 'HEAD' ? undefined : body);
  return true;
}

// unhandledRejection: se registra y el proceso SIGUE. Registrar un listener
// desactiva el crash que Node 22 aplica por defecto, y en un despliegue de un
// solo proceso tirar el sitio entero por una promesa suelta es peor que
// seguir sirviendo.
//
// uncaughtException: el estado ya no es fiable, así que se registra y se sale
// con 1 para que el hosting levante un proceso limpio.
// Devuelve los dos manejadores para poder ejercitarlos en pruebas sin tener
// que emitir eventos reales en el proceso del runner.
function installProcessHandlers(emit, exit) {
  const write = emit || log;
  const stop = exit || ((code) => process.exit(code));
  const onUnhandledRejection = (reason) => {
    write('error', 'unhandled-rejection', { detail: describe(reason) });
  };
  const onUncaughtException = (error) => {
    write('error', 'uncaught-exception', { detail: describe(error) });
    stop(1);
  };
  process.on('unhandledRejection', onUnhandledRejection);
  process.on('uncaughtException', onUncaughtException);
  return { onUnhandledRejection, onUncaughtException };
}

module.exports = {
  SECRET_ENV, redact, describe, logLine, log,
  isHealthPath, healthPayload, handleHealth, installProcessHandlers,
};
