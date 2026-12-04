'use strict';
// Guarda dos cosas distintas.
//
// 1) Que DEVICE_FRAMES siga siendo fiel a playwright-core. La tabla está
//    copiada a mano para no meter el paquete en el bundle de la web, así que
//    nada impide que Playwright cambie un viewport en una actualización y el
//    chasis quede con una forma que el run nunca tuvo. Esta prueba compara
//    contra el paquete instalado, que es la única fuente de verdad.
//
// 2) Que el pie no mienta. El chasis es una afirmación visual: un marco de
//    iPhone dice "esto se probó en un iPhone". Si la captura la tomó Chromium
//    emulando el viewport, el pie tiene que decirlo, y si el run fue local no
//    puede sugerir dispositivo ni navegador real.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { devices } = require('playwright-core');

const { SUPPORTED_DEVICES } = require('../dist/scenarios/playwright-generator');
const { DEVICE_FRAMES, chassisFor, describeRunTarget, isSupportedDevice } = require('../dist/scenarios/device-frames');

test('hay chasis para cada dispositivo soportado, y ninguno de sobra', () => {
  assert.deepEqual(Object.keys(DEVICE_FRAMES).sort(), [...SUPPORTED_DEVICES].sort());
});

test('las medidas coinciden con los descriptores de playwright-core', () => {
  for (const name of SUPPORTED_DEVICES) {
    const real = devices[name];
    assert.ok(real, 'playwright-core ya no trae el descriptor ' + name);
    const copia = DEVICE_FRAMES[name];
    assert.deepEqual(
      { width: copia.width, height: copia.height, deviceScaleFactor: copia.deviceScaleFactor, isMobile: copia.isMobile },
      { width: real.viewport.width, height: real.viewport.height, deviceScaleFactor: real.deviceScaleFactor, isMobile: real.isMobile },
      name + ': la tabla de DEVICE_FRAMES ya no coincide con playwright-core. '
        + 'Actualízala con los valores del paquete; el chasis se dibuja con estos números.',
    );
  }
});

test('el chasis distingue teléfono, tablet y escritorio', () => {
  // Los iPad traen isMobile en true: sin el corte por ancho saldrían con
  // chasis de teléfono.
  assert.equal(chassisFor(DEVICE_FRAMES['Pixel 7']), 'phone');
  assert.equal(chassisFor(DEVICE_FRAMES['iPhone SE']), 'phone');
  assert.equal(chassisFor(DEVICE_FRAMES['iPad Pro 11']), 'tablet');
  assert.equal(chassisFor(DEVICE_FRAMES['iPad (gen 7)']), 'tablet');
  assert.equal(chassisFor(DEVICE_FRAMES['Desktop Safari']), 'desktop');
});

test('isSupportedDevice rechaza lo que no está en la tabla', () => {
  assert.equal(isSupportedDevice('Pixel 7'), true);
  assert.equal(isSupportedDevice('Pixel 99'), false);
  assert.equal(isSupportedDevice(null), false);
  assert.equal(isSupportedDevice(''), false);
});

test('un run local en móvil se declara emulado', () => {
  const target = describeRunTarget({ targetDevice: 'Pixel 7', targetBrowser: 'CHROMIUM', targetProvider: 'LOCAL' });
  assert.equal(target.chassis, 'phone');
  assert.equal(target.title, 'Pixel 7');
  assert.equal(target.metrics, '412 × 839 · 2.625x');
  assert.equal(target.origin, 'emulado en Chromium · worker local');
});

test('un escritorio local se nombra por su motor, no por la marca', () => {
  // El WebKit de Playwright no es Safari. Decir "Safari" aquí sería la misma
  // clase de mentira que dibujar un iPhone para una captura de Chromium.
  const target = describeRunTarget({ targetDevice: 'Desktop Safari', targetBrowser: 'WEBKIT', targetProvider: 'LOCAL' });
  assert.equal(target.chassis, 'desktop');
  assert.equal(target.origin, 'WebKit · worker local');
  assert.doesNotMatch(target.origin, /Safari/);
});

test('ningún run local se anuncia como real', () => {
  for (const device of SUPPORTED_DEVICES) {
    for (const browser of ['CHROMIUM', 'FIREFOX', 'WEBKIT']) {
      for (const provider of ['LOCAL', null]) {
        const { origin } = describeRunTarget({ targetDevice: device, targetBrowser: browser, targetProvider: provider });
        assert.doesNotMatch(origin, /\breal\b/,
          device + ' + ' + browser + ': un run del worker local no puede anunciarse como real.');
      }
    }
  }
});

test('solo BrowserStack puede decir dispositivo real', () => {
  const target = describeRunTarget({ targetDevice: 'iPhone 15', targetBrowser: 'WEBKIT', targetProvider: 'BROWSERSTACK' });
  assert.equal(target.origin, 'dispositivo real · BrowserStack');
});

test('sin dispositivo se describe el navegador y no se inventan medidas', () => {
  const target = describeRunTarget({ targetDevice: null, targetBrowser: 'FIREFOX', targetProvider: 'LOCAL' });
  assert.equal(target.title, 'Firefox');
  assert.equal(target.metrics, '');
  assert.equal(target.chassis, 'desktop');
});

test('no se dibuja chasis para lo que no lo tiene', () => {
  // Manual: la evidencia la sube una persona, no la tomó ningún navegador.
  assert.equal(describeRunTarget({ targetBrowser: 'manual', targetProvider: 'manual' }), null);
  assert.equal(describeRunTarget({ targetDevice: null, targetBrowser: null, targetProvider: null }), null);
  // Un dispositivo fuera del catálogo no basta por sí solo: sin navegador
  // conocido no hay nada que afirmar.
  assert.equal(describeRunTarget({ targetDevice: 'Nokia 3310', targetBrowser: null, targetProvider: 'LOCAL' }), null);
});

// El badge va DENTRO del chasis, que es el sitio de más autoridad visual de
// toda la evidencia: lo que diga ahí se lee como un hecho del aparato. Por eso
// solo puede llevar hechos —aparato y motor— y nunca la palabra que el chasis
// ya insinúa por su forma.
test('en móvil el badge nombra aparato y motor', () => {
  assert.equal(
    describeRunTarget({ targetDevice: 'iPhone 15', targetBrowser: 'WEBKIT', targetProvider: 'LOCAL' }).badge,
    'iPhone 15 · WebKit');
});

// 'Desktop Safari' + CHROMIUM es alcanzable: la lista blanca valida aparato y
// motor por separado, y el preset solo fija el viewport. Dentro del chasis
// manda el motor; el preset configurado sigue visible en title, bajo el marco.
test('en escritorio el badge es el motor, no el preset con marca', () => {
  const safari = describeRunTarget({ targetDevice: 'Desktop Safari', targetBrowser: 'CHROMIUM', targetProvider: 'LOCAL' });
  assert.equal(safari.badge, 'Chromium');
  assert.equal(safari.title, 'Desktop Safari', 'el preset configurado no se oculta: queda en el pie');

  assert.equal(
    describeRunTarget({ targetDevice: 'Desktop Chrome', targetBrowser: null, targetProvider: 'LOCAL' }).badge,
    'Motor sin registrar', 'sin motor registrado el chasis no puede nombrar ninguno');
});

test('ningún badge promete un dispositivo real ni dice Safari', () => {
  for (const device of SUPPORTED_DEVICES) {
    for (const browser of ['CHROMIUM', 'FIREFOX', 'WEBKIT']) {
      for (const provider of ['LOCAL', 'BROWSERSTACK', null]) {
        const { badge } = describeRunTarget({ targetDevice: device, targetBrowser: browser, targetProvider: provider });
        assert.ok(badge.length > 0, device + ' + ' + browser + ': el badge no puede quedar vacío.');
        // "real" / "emulado" son juicios sobre la procedencia: viven en origin,
        // fuera del marco, donde no se confunden con la captura.
        assert.doesNotMatch(badge, /\b(real|emulad)/i,
          device + ' + ' + browser + ': la procedencia va en origin, no en el badge.');
        // El WebKit de Playwright no es Safari, en ningún chasis.
        assert.doesNotMatch(badge, /Safari/,
          device + ' + ' + browser + ': el motor WebKit no se llama Safari.');
      }
    }
  }
});
