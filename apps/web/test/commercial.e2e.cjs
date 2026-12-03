const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { chromium } = require('playwright-core');
const { PrismaClient } = require('@prisma/client');
const { clearMessages, mailpitTestEnv, receive } = require('../../api/test/mailpit.cjs');

const database = process.env.AUTOQA_TEST_DATABASE_URL;
if (!database) throw new Error('Configura AUTOQA_TEST_DATABASE_URL con una base migrada.');
const website = 'http://localhost:3100';
const backend = 'http://127.0.0.1:3101/api';
const email = 'prueba-' + randomUUID() + '@example.com';
const password = 'qa-' + randomUUID();
const db = new PrismaClient({ datasourceUrl: database });

async function waitFor(url, child) {
  for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt++) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(2500) })).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('No respondió ' + url);
}

async function run() {
  const env = { ...process.env, DATABASE_URL: database, PORT: '3101', NEXT_TELEMETRY_DISABLED: '1',
    ...mailpitTestEnv(), AUTOQA_LEGACY_MODE: 'false',
    AUTOQA_ACCOUNT_ORIGIN: website, AUTOQA_INTERNAL_API_URL: backend, AUTOQA_DEPLOYMENT: 'local',
    AUTOQA_TRIAL_DAYS: '0', AUTOQA_PAYMENTS_MODE: 'sandbox', AUTOQA_SANDBOX_PAYMENT_SECRET: randomBytes(32).toString('hex'),
  };
  const backendProcess = spawn(process.execPath, ['apps/api/dist/main.js'], { env, windowsHide: true, stdio: 'inherit' });
  const frontendProcess = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', '3100'],
    { cwd: 'apps/web', env, windowsHide: true, stdio: 'inherit' });
  let browser;
  try {
    await Promise.all([waitFor(website, frontendProcess), waitFor(backend + '/commerce/plans', backendProcess)]);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(website);
    await page.getByRole('heading', { name: /Detecta qué le falta a un requisito/ }).waitFor();
    const inspector = page.getByRole('figure', { name: /Ejemplo de análisis/ });
    await inspector.getByText('Ambiguo', { exact: true }).waitFor();
    await inspector.getByText(/Falta definir un tiempo máximo de acceso/).waitFor();
    const source = inspector.getByRole('region', { name: 'Requisitos de acceso.pdf' });
    const finding = inspector.getByRole('region', { name: 'Tiempo de acceso' });
    assert.ok((await source.boundingBox()).y < (await finding.boundingBox()).y);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.getByLabel('Abrir menú').click();
    const mobileNav = page.getByRole('navigation', { name: 'Navegación móvil' });
    await mobileNav.getByRole('link', { name: 'Precios', exact: true }).click();
    await page.waitForURL('**/#precios');
    await mobileNav.waitFor({ state: 'hidden' });
    const comparison = page.getByRole('region', { name: 'Comparación de planes' });
    assert.ok(await comparison.evaluate(element => element.scrollWidth > element.clientWidth));
    assert.equal(await comparison.getByRole('rowheader').first().evaluate(element => getComputedStyle(element).position), 'sticky');
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.ok((await source.boundingBox()).x < (await finding.boundingBox()).x);
    // El catálogo vigente lo siembra la migración 20261116000016_seed_plans_v2.
    // Los planes anteriores (Starter, Pro) quedaron con enabled=false y
    // /commerce/plans filtra por enabled, así que esta prueba esperaba enlaces
    // que el servidor ya no podía renderizar: llevaba rota desde esa migración
    // sin que nadie lo notara, porque no se ejecutaba en ningún sitio.
    for (const [name, code] of
      [['Essentials', 'essentials'], ['Professional', 'professional'], ['Business', 'business'], ['Enterprise', 'enterprise']]) {
      assert.equal(await page.getByRole('link', { name: 'Elegir ' + name, exact: true }).getAttribute('href'), '/registro?plan=' + code);
    }
    // Exactamente un plan destacado, y el que marque el catálogo. Es la
    // comprobación que faltaba: mientras el destacado se decidía comparando
    // plan.code con 'pro', un código retirado en esa misma migración, los tres
    // contadores valían 0. La página de precios llevaba semanas sin plan
    // destacado y sin botón primario, y ninguna prueba lo notaba.
    const destacado = page.locator('.plan-card.plan-emphasis');
    assert.equal(await destacado.count(), 1);
    // Por el href y no por el título: .plan-name h3 lleva text-transform
    // uppercase e innerText() devuelve el texto renderizado, así que comparar
    // con 'Professional' fallaba contra 'PROFESSIONAL'. El href lleva el
    // código del plan, que es justo lo que hay que comprobar aquí.
    assert.equal(await destacado.getByRole('link').getAttribute('href'), '/registro?plan=professional');
    assert.equal(await page.locator('.plan-grid a.button.primary').count(), 1);
    assert.equal(await comparison.locator('th[data-recommended]').count(), 1);
    const faq = page.getByText('¿Cómo se calcula el IPA?', { exact: true });
    await faq.click();
    await page.getByText(/evalúa la autorización/).waitFor();
    // Las capacidades HTTP_MONITORS y PERFORMANCE_TESTS desaparecieron en esa
    // misma migración. Las equivalentes son UPTIME_MONITORS ("Disponibilidad
    // HTTP"), operativa en los cuatro planes con un detalle distinto cada uno,
    // y LOAD_TESTS ("Pruebas de carga"), que solo entra desde Business: en
    // Essentials y Professional figura como "Sin incluir". IPA pasó a llamarse
    // "IPA trazable" y sigue operativa en los cuatro.
    await comparison.getByRole('row', { name: /Disponibilidad HTTP/ })
      .getByText('10 monitores · intervalo ≥5 min').waitFor();
    const carga = comparison.getByRole('row', { name: /Pruebas de carga/ });
    await carga.getByText('20 pruebas/mes · 100 VUs · 10 min').waitFor();
    assert.equal(await carga.getByText('Sin incluir', { exact: true }).count(), 2);
    assert.equal(await comparison.getByRole('row', { name: /IPA trazable/ }).getByText('Operativa', { exact: true }).count(), 4);
    await page.getByText('$630.000', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Elegir Professional', exact: true }).click();
    await page.waitForURL('**/registro?plan=professional');
    assert.equal(await page.getByRole('combobox').inputValue(), 'professional');
    await page.getByLabel('Nombre completo').fill('Equipo sintético');
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Crear mi cuenta' }).click();
    await page.getByText(/mensaje de verificación/).waitFor();
    await page.getByRole('link', { name: 'Abrir buzón de desarrollo en Mailpit' }).waitFor();
    const delivery = await receive(email, 'Verifica tu correo de AutoQA');
    await page.goto(delivery.url);
    await page.getByRole('button', { name: 'Verificar correo' }).click();
    await page.getByText(/Correo verificado/).waitFor();
    await page.goto(website + '/login');
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await page.waitForURL('**/billing');
    await page.getByRole('heading', { name: 'Consumo del plan' }).waitFor();
    const cookie = (await page.context().cookies()).find(item => item.name === 'autoqa_session');
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, 'Lax');
    await page.getByRole('button', { name: 'Iniciar contratación' }).click();
    await page.getByRole('button', { name: 'Simular aprobación' }).click();
    await page.getByRole('link', { name: 'Entrar al dashboard' }).click();
    await page.waitForURL('**/dashboard');
    await page.getByRole('link', { name: 'Registrar aplicación', exact: true }).click();
    await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
    await page.getByLabel('Nombre de la aplicación').fill('Aplicación E2E');
    await page.getByRole('button', { name: 'Guardar borrador' }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}#datos$/);
    // Acotado al panel: el nombre del proyecto se pinta en dos h1, el de la
    // cabecera y el de project-form.tsx, así que sin acotar son dos elementos
    // y Playwright aborta. Importa el del panel Datos, que es donde aterriza
    // la URL. Mismo descuido que el botón "Todas" de project-detail.e2e.
    await page.getByRole('tabpanel', { name: 'Datos' })
      .getByRole('heading', { name: 'Aplicación E2E' }).waitFor();
    // Un solo h1 por documento. Aquí había dos con el mismo texto, el de la
    // cabecera y el del panel de registro, que es el estado exacto en que se
    // queda la pantalla tras guardar un borrador.
    assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
    console.log('E2E correcto: portada móvil y escritorio, plan, registro, verificación, pago simulado y primer proyecto.');
  } finally {
    await browser?.close();
    backendProcess.kill(); frontendProcess.kill();
    const user = await db.user.findUnique({ where: { email }, include: { membership: true } });
    if (user?.membership) {
      await db.project.deleteMany({ where: { organizationId: user.membership.organizationId } });
      await db.organization.delete({ where: { id: user.membership.organizationId } });
    }
    if (user) await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
    await clearMessages(email);
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
