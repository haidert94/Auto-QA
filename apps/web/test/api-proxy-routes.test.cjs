// Las dos mitades de la API tienen que coincidir.
//
// En producción `server.js` manda todo /api/* a Next, y son sus route.ts los
// que reenvían a NestJS. Un endpoint que exista en NestJS pero no tenga su
// route.ts no da ningún error visible al desplegar: el navegador recibe un
// 404 (no hay ruta) o un 405 (la hay, pero sin ese verbo) indistinguible de
// una URL mal escrita. Así estuvieron rotos el botón de importar OpenAPI y
// el diálogo de sesión reusable de Playwright.
//
// La prueba levanta el servidor real de Next y comprueba que cada ruta que
// el navegador llama tiene handler. El backend apunta a un puerto vacío: si
// hay handler, la petición muere en el fetch al backend y vuelve un 502, que
// es justamente la prueba de que el enrutado funcionó. Lo que se afirma es
// "no es 404 ni 405"; el 502 es el síntoma, no el contrato.
//
// Para añadir un caso basta con ponerlo en `llamadas`. Conviene hacerlo cada
// vez que un componente de cliente estrene una llamada a /api.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { after, before, test } = require('node:test');
const { resolve } = require('node:path');

const build = resolve(__dirname, '..', '.next');
if (!existsSync(build)) {
  throw new Error('Falta la compilación de apps/web. Ejecuta `npm --workspace apps/web run build` (test:ci ya lo hace).');
}

const port = Number(process.env.AUTOQA_TEST_WEB_ROUTES_PORT ?? 3182);
const site = 'http://127.0.0.1:' + port;
const project = '11111111-2222-3333-4444-555555555555';
const resource = '66666666-7777-8888-9999-aaaaaaaaaaaa';

// Cada entrada es una llamada que hace hoy un componente de cliente.
const llamadas = [
  ['POST', `/api/projects/${project}/data-fixtures/import-openapi`,
    'apps/web/app/projects/[id]/_datos/data-fixtures-panel.tsx'],
  ['PUT', `/api/projects/${project}/environments/${resource}/storage-state`,
    'apps/web/app/projects/[id]/_datos/storage-state-dialog.tsx'],
  ['DELETE', `/api/projects/${project}/environments/${resource}/storage-state`,
    'apps/web/app/projects/[id]/_datos/storage-state-dialog.tsx'],
  // Control: un segmento estático no puede haber tapado al dinámico hermano.
  ['PUT', `/api/projects/${project}/data-fixtures/${resource}`,
    'apps/web/app/projects/[id]/_datos/data-fixtures-panel.tsx'],
  ['GET', `/api/projects/${project}/automation/types?scope=pending`,
    'apps/web/app/projects/[id]/automatizacion/automate/page.tsx'],
  // Los dos CSV se piden por navegación del navegador (<a download>), no con
  // fetch, así que no aparecían en ninguna búsqueda de llamadas de cliente.
  // Estuvieron devolviendo 404 desde que se añadió el panel de reportes.
  ['GET', `/api/projects/${project}/report/risk.csv`,
    'apps/web/app/projects/[id]/reporte/page.tsx'],
  ['GET', `/api/projects/${project}/report/autorepair.csv`,
    'apps/web/app/projects/[id]/reporte/page.tsx'],
  // Botón "Aplicar locator propuesto" del modal de evidencias. Sin su
  // route.ts el botón daría 404 y la propuesta de reparación de selector
  // quedaría solo de adorno.
  ['POST', `/api/projects/${project}/runs/${resource}/results/${resource}/apply-selector-repair`,
    'apps/web/app/projects/[id]/_reporte/evidence-modal.tsx'],
];

let web;

before(async () => {
  web = spawn(process.execPath, [resolve(__dirname, '..', '..', '..', 'node_modules', 'next', 'dist', 'bin', 'next'),
    'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: resolve(__dirname, '..'), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', AUTOQA_DEPLOYMENT: 'local',
      AUTOQA_ACCOUNT_ORIGIN: site,
      // Puerto sin nada escuchando: el 502 señala que el enrutado llegó hasta
      // el reenvío. Si hubiera un backend aquí, la prueba tocaría la base.
      AUTOQA_INTERNAL_API_URL: 'http://127.0.0.1:3999/api' },
  });
  for (let attempt = 0; attempt < 120 && web.exitCode === null; attempt++) {
    try { await fetch(site, { signal: AbortSignal.timeout(2000) }); return; } catch {}
    await new Promise(wait => setTimeout(wait, 250));
  }
  throw new Error('El servidor de Next no respondió en ' + site);
});

after(() => {
  web?.kill();
});

function send(method, path) {
  const body = method === 'GET' || method === 'DELETE' ? undefined : '{}';
  return fetch(site + path, { method, body,
    headers: { 'content-type': 'application/json', origin: site, 'sec-fetch-site': 'same-origin' } });
}

for (const [method, path, origen] of llamadas) {
  test(`${method} ${path.replace(project, ':projectId').replace(resource, ':id')} tiene handler en Next`, async () => {
    const response = await send(method, path);
    assert.notEqual(response.status, 404, 'no hay route.ts que sirva esta ruta; la llama ' + origen);
    assert.notEqual(response.status, 405, 'el route.ts existe pero no exporta ' + method + '; la llama ' + origen);
  });
}

test('una ruta inexistente sigue dando 404', async () => {
  // Sin este caso, la prueba pasaría aunque Next respondiera cualquier cosa.
  const response = await send('POST', `/api/projects/${project}/no-existe`);
  assert.equal(response.status, 404);
});
