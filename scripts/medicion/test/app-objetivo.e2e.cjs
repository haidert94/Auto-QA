'use strict';
// Sonda de navegador de la app objetivo. NO es medición.
//
// app-objetivo.test.cjs comprueba los 30 flujos por HTTP, que es donde vive la
// lógica. Esto comprueba lo otro: que la app se pueda conducir de verdad con un
// navegador —que los formularios se envíen, que la cadena de redirecciones 303
// termine donde debe y que los elementos sean localizables como los buscará un
// spec de Playwright—. Un fallo aquí con la suite HTTP en verde significa que
// el problema está en el HTML, no en el comportamiento.
//
// Tres flujos representativos, no los 30: medir los 30 con specs escritos a
// mano sería un bucle cerrado nuestro —nosotros escribimos la app y el test— y
// daría un L3 trivialmente perfecto y falso. Eso es justo lo que el
// Experimento 1 existe para no hacer (ver Exp 1b en
// docs/EXPERIMENTS_MEDICION.md). Los specs que se miden los escribe el modelo.
//
// Fuera del glob de CI a propósito: el nombre .e2e.cjs lo deja fuera de
// `scripts/medicion/test/*.test.cjs`, porque necesita un motor de navegador.
//
// Uso: node scripts/medicion/test/app-objetivo.e2e.cjs

const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { crearServidor } = require('../objetivo/server');

async function main() {
  const servidor = crearServidor({});
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + servidor.address().port;
  const navegador = await chromium.launch({ chromiumSandbox: false });

  const hechos = [];
  try {
    // --- 1. Login por el formulario -------------------------------------
    {
      const page = await (await navegador.newContext()).newPage();
      await page.goto(base + '/login');
      await page.fill('#email', 'ana@pedal.test');
      await page.fill('#password', 'Vuelta2026');
      await page.click('#entrar');
      await page.waitForURL(base + '/');
      assert.equal(await page.textContent('#aviso'), 'Hola, Ana Ruiz.');
      await page.locator('#enlace-perfil').waitFor({ state: 'visible' });
      hechos.push('login por formulario: entra y saluda por el nombre');
      await page.context().close();
    }

    // --- 2. Carrito con cupón -------------------------------------------
    {
      const page = await (await navegador.newContext()).newPage();
      await page.goto(base + '/producto/p1');
      assert.equal(await page.textContent('#stock'), 'Quedan 5 unidades');
      await page.click('#agregar-al-carrito');
      await page.waitForURL(base + '/carrito');
      assert.equal(await page.textContent('#contador-carrito'), '1');
      await page.fill('#cupon', 'PEDAL10');
      await page.click('#aplicar-cupon');
      await page.waitForURL(base + '/carrito');
      assert.equal((await page.textContent('#descuento')).trim(), '$ 18.900');
      assert.equal((await page.textContent('#total')).trim(), '$ 170.100');
      hechos.push('carrito: agrega, cuenta y aplica el cupón con el total recalculado');
      await page.context().close();
    }

    // --- 3. Checkout completo -------------------------------------------
    {
      const page = await (await navegador.newContext()).newPage();
      await page.goto(base + '/checkout');
      await page.waitForURL(base + '/login');
      hechos.push('checkout sin sesión: redirige al login');

      await page.fill('#email', 'ana@pedal.test');
      await page.fill('#password', 'Vuelta2026');
      await page.click('#entrar');
      await page.waitForURL(base + '/');
      await page.goto(base + '/producto/p3');
      await page.click('#agregar-al-carrito');
      await page.goto(base + '/checkout');
      await page.click('#confirmar-pedido');
      await page.waitForURL(base + '/checkout');
      assert.equal(await page.textContent('#aviso'), 'La dirección de entrega es obligatoria.');
      hechos.push('checkout: rechaza la dirección vacía sin salir de la página');

      await page.fill('#direccion', 'Calle 1 #2-3');
      await page.fill('#ciudad', 'Cali');
      await page.click('#confirmar-pedido');
      await page.waitForURL(/\/pedido\/PED-1001$/);
      assert.equal(await page.textContent('#numero-pedido'), 'PED-1001');
      await page.goto(base + '/carrito');
      await page.locator('#carrito-vacio').waitFor({ state: 'visible' });
      hechos.push('checkout: confirma con número de pedido y deja el carrito vacío');

      // Captura de la portada, para mirarla con ojos humanos.
      await page.goto(base + '/');
      await page.screenshot({ path: 'app-objetivo.png', fullPage: false });
      await page.context().close();
    }

    // --- 4. Una mutante, para ver que el defecto se nota en el navegador --
    await new Promise(resolve => servidor.close(resolve));
    const roto = crearServidor({ bug: 'el-cupon-no-descuenta' });
    await new Promise(resolve => roto.listen(0, '127.0.0.1', resolve));
    const baseRoto = 'http://127.0.0.1:' + roto.address().port;
    try {
      const page = await (await navegador.newContext()).newPage();
      await page.goto(baseRoto + '/producto/p1');
      await page.click('#agregar-al-carrito');
      await page.fill('#cupon', 'PEDAL10');
      await page.click('#aplicar-cupon');
      await page.waitForURL(baseRoto + '/carrito');
      assert.equal(await page.textContent('#aviso'), 'Cupón PEDAL10 aplicado.');
      assert.equal((await page.textContent('#descuento')).trim(), '$ 0');
      hechos.push('mutante el-cupon-no-descuenta: dice que aplicó el cupón y descuenta $ 0');
      await page.context().close();
    } finally {
      await new Promise(resolve => roto.close(resolve));
    }
  } finally {
    await navegador.close();
    if (servidor.listening) await new Promise(resolve => servidor.close(resolve));
  }

  for (const hecho of hechos) console.log('  ok  ' + hecho);
  console.log(`\n${hechos.length} comprobaciones de navegador, 0 fallos. Captura: app-objetivo.png`);
}

main().catch(error => {
  console.error('FALLO:', error && error.message);
  process.exit(1);
});
