'use strict';
// TIERRA FIRME del Experimento 1 (L3): los 30 flujos de la app objetivo y sus
// 30 defectos sembrados.
//
// Lo que comprueba, flujo por flujo: la invariante se cumple contra la versión
// BUENA y NO se cumple con su defecto activo. Eso es exactamente lo que el
// protocolo le pedirá después al spec generado, medido aquí sin navegador y
// sin IA, por HTTP.
//
// Por qué hace falta. El informe de exp1-l3.cjs clasifica un flujo mirando dos
// resultados: pasa contra la buena, falla contra la mutante. Si el defecto
// sembrado no se nota por la interfaz, el spec pasará también contra la
// mutante y el informe dirá «FALSO VERDE: el test no comprueba nada» —
// acusando al generador de un fallo que es de la app objetivo. Y al revés: un
// defecto que rompe la app entera haría fallar cualquier spec, incluso uno
// inútil, y subiría L3 con aciertos que no son aciertos. En los dos casos el
// número sale mal y señalando al sitio equivocado.
//
// Al final hay tres comprobaciones de consistencia entre el registro de
// defectos, el código del servidor y el manifiesto de medición. Sirven para
// que un id mal escrito salte aquí y no en forma de métrica envenenada.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { crearServidor } = require('../objetivo/server');
const { DEFECTOS, IDS } = require('../objetivo/defectos');

const RAIZ = path.join(__dirname, '..', '..', '..');
const FUENTE_SERVIDOR = fs.readFileSync(
  path.join(RAIZ, 'scripts/medicion/objetivo/server.js'), 'utf8');
const MANIFIESTO = JSON.parse(fs.readFileSync(
  path.join(RAIZ, 'scripts/medicion/fixtures/exp1-l3.tienda-pedal.json'), 'utf8'));

// --- Cliente HTTP mínimo con tarro de cookies --------------------------------

/**
 * Levanta una variante en un puerto efímero y le pasa un cliente. El puerto
 * efímero es a propósito: estas pruebas corren en CI junto a todo lo demás y
 * un puerto fijo chocaría con cualquier otra cosa escuchando.
 */
async function conVariante(bug, fn) {
  const servidor = crearServidor({ bug });
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  try {
    return await fn(cliente(servidor.address().port));
  } finally {
    await new Promise(resolve => servidor.close(resolve));
  }
}

function cliente(puerto) {
  const base = 'http://127.0.0.1:' + puerto;
  let cookie = null;

  async function crudo(ruta, opciones = {}) {
    const headers = { ...(opciones.headers || {}) };
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + ruta, { ...opciones, headers, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return res;
  }

  // Sigue las redirecciones a mano para poder quedarse con la URL final, que
  // es la observación de varios flujos (checkout sin sesión, logout…).
  async function seguir(res) {
    let actual = res;
    let ruta = null;
    for (let salto = 0; salto < 6 && actual.status >= 300 && actual.status < 400; salto++) {
      ruta = actual.headers.get('location');
      actual = await crudo(ruta, { method: 'GET' });
    }
    const html = await actual.text();
    return { status: actual.status, ruta: ruta ?? null, html };
  }

  return {
    get: async ruta => seguir(await crudo(ruta, { method: 'GET' })),
    estado: ruta => crudo(ruta, { method: 'GET' }),
    post: async (ruta, campos) => seguir(await crudo(ruta, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(campos).toString(),
    })),
    async subir(ruta, campos, archivo) {
      const limite = '----pedal' + Date.now();
      const partes = [];
      for (const [clave, valor] of Object.entries(campos)) {
        partes.push(`--${limite}\r\nContent-Disposition: form-data; name="${clave}"\r\n\r\n${valor}\r\n`);
      }
      partes.push(`--${limite}\r\nContent-Disposition: form-data; name="${archivo.campo}"; ` +
        `filename="${archivo.nombre}"\r\nContent-Type: text/plain\r\n\r\n${archivo.contenido}\r\n`);
      partes.push(`--${limite}--\r\n`);
      return seguir(await crudo(ruta, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=' + limite },
        body: partes.join(''),
      }));
    },
  };
}

// --- Lectores de HTML --------------------------------------------------------
// Expresiones regulares y no un parser: el HTML lo genera este mismo
// repositorio y es plano. Lo que se lee son los mismos textos y atributos que
// mirará el spec generado.

function textoDe(html, id) {
  const m = new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)<`).exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

function tiene(html, id) {
  return new RegExp(`id="${id}"`).test(html);
}

function cuantosProductos(html) {
  return (html.match(/data-testid="producto"/g) || []).length;
}

function nombresDeProducto(html) {
  return [...html.matchAll(/class="nombre-producto"[^>]*>([^<]+)</g)].map(m => m[1].trim());
}

function valorDeCampo(html, id) {
  const m = new RegExp(`id="${id}"[^>]*\\svalue="([^"]*)"`).exec(html);
  return m ? m[1] : null;
}

function subtotalesDeLinea(html) {
  return [...html.matchAll(/class="subtotal" data-testid="subtotal">([^<]+)</g)].map(m => m[1].trim());
}

const ANA = { email: 'ana@pedal.test', password: 'Vuelta2026', nombre: 'Ana Ruiz' };

async function entrar(c, password = ANA.password) {
  return c.post('/login', { email: ANA.email, password });
}

// --- Los 30 flujos -----------------------------------------------------------
// Cada entrada: el id del flujo (el mismo del manifiesto), el defecto que le
// toca, qué se observa y qué tiene que cumplirse en la versión buena.

const FLUJOS = [
  {
    flujo: 'login-credenciales-validas',
    observar: async c => {
      const r = await entrar(c);
      return { ruta: r.ruta, saludo: textoDe(r.html, 'aviso'), perfil: tiene(r.html, 'enlace-perfil') };
    },
    invariante: o => o.perfil === true && o.saludo === 'Hola, Ana Ruiz.',
  },
  {
    flujo: 'login-password-incorrecta',
    observar: async c => {
      const r = await entrar(c, 'ContraseñaQueNoEs');
      return { ruta: r.ruta, aviso: textoDe(r.html, 'aviso'), perfil: tiene(r.html, 'enlace-perfil') };
    },
    invariante: o => o.perfil === false && o.aviso === 'Correo o contraseña incorrectos.',
  },
  {
    flujo: 'logout-cierra-sesion',
    observar: async c => {
      await entrar(c);
      await c.post('/salir', {});
      const r = await c.get('/perfil');
      return { ruta: r.ruta, login: tiene(r.html, 'form-login') };
    },
    invariante: o => o.ruta === '/login' && o.login === true,
  },
  {
    flujo: 'registro-crea-cuenta',
    observar: async c => {
      const r = await c.post('/registro', {
        nombre: 'Carla Díaz', email: 'carla@pedal.test', password: 'Pedal2026',
      });
      return { ruta: r.ruta, nombre: textoDe(r.html, 'nombre-perfil') };
    },
    invariante: o => o.ruta === '/perfil' && o.nombre === 'Carla Díaz',
  },
  {
    flujo: 'registro-rechaza-email-repetido',
    observar: async c => {
      const r = await c.post('/registro', {
        nombre: 'Otra Ana', email: ANA.email, password: 'Pedal2026',
      });
      return { ruta: r.ruta, aviso: textoDe(r.html, 'aviso') };
    },
    invariante: o => o.ruta === '/registro' && o.aviso === 'Ese correo ya tiene una cuenta.',
  },
  {
    flujo: 'catalogo-lista-los-doce-productos',
    observar: async c => {
      const r = await c.get('/');
      return { resumen: textoDe(r.html, 'resumen-resultados'), enPagina: cuantosProductos(r.html) };
    },
    invariante: o => o.resumen === '12 productos' && o.enPagina === 6,
  },
  {
    flujo: 'busqueda-filtra-por-nombre',
    observar: async c => {
      const r = await c.get('/?q=casco');
      return { cuantos: cuantosProductos(r.html), nombres: nombresDeProducto(r.html) };
    },
    invariante: o => o.cuantos === 2 && o.nombres.every(n => n.startsWith('Casco')),
  },
  {
    flujo: 'busqueda-sin-resultados-avisa',
    observar: async c => {
      const r = await c.get('/?q=patineta');
      return { avisa: tiene(r.html, 'sin-resultados'), cuantos: cuantosProductos(r.html) };
    },
    invariante: o => o.avisa === true && o.cuantos === 0,
  },
  {
    flujo: 'filtro-por-categoria',
    observar: async c => {
      const r = await c.get('/?categoria=luces');
      return { cuantos: cuantosProductos(r.html), nombres: nombresDeProducto(r.html) };
    },
    invariante: o => o.cuantos === 2 && o.nombres.every(n => n.startsWith('Luz')),
  },
  {
    flujo: 'busqueda-mantiene-el-filtro-al-paginar',
    observar: async c => {
      const r = await c.get('/?q=aluminio&pagina=2');
      return {
        termino: valorDeCampo(r.html, 'q'),
        resumen: textoDe(r.html, 'resumen-resultados'),
        cuantos: cuantosProductos(r.html),
      };
    },
    invariante: o => o.termino === 'aluminio' && o.resumen === '7 productos' && o.cuantos === 1,
  },
  {
    flujo: 'orden-por-precio-ascendente',
    observar: async c => {
      const r = await c.get('/?orden=precio-asc');
      return { primero: nombresDeProducto(r.html)[0] };
    },
    invariante: o => o.primero === 'Kit de Parches Remiendo',
  },
  {
    flujo: 'detalle-muestra-stock-real',
    observar: async c => {
      const r = await c.get('/producto/p6');
      return { stock: textoDe(r.html, 'stock') };
    },
    invariante: o => o.stock === 'Quedan 2 unidades',
  },
  {
    flujo: 'carrito-agregar-producto',
    observar: async c => {
      const r = await c.post('/carrito/agregar', { producto: 'p3', cantidad: '1' });
      return { contador: textoDe(r.html, 'contador-carrito'), lineas: (r.html.match(/data-testid="linea"/g) || []).length };
    },
    invariante: o => o.contador === '1' && o.lineas === 1,
  },
  {
    flujo: 'carrito-subtotal-por-cantidad',
    observar: async c => {
      const r = await c.post('/carrito/agregar', { producto: 'p5', cantidad: '2' });
      return { subtotal: subtotalesDeLinea(r.html)[0] };
    },
    invariante: o => o.subtotal === '$ 130.000',
  },
  {
    flujo: 'carrito-actualizar-cantidad',
    observar: async c => {
      await c.post('/carrito/agregar', { producto: 'p3', cantidad: '1' });
      const r = await c.post('/carrito/cantidad', { producto: 'p3', cantidad: '3' });
      return { cantidad: valorDeCampo(r.html, 'cantidad-p3'), total: textoDe(r.html, 'total') };
    },
    invariante: o => o.cantidad === '3' && o.total === '$ 225.000',
  },
  {
    flujo: 'carrito-eliminar-linea',
    observar: async c => {
      await c.post('/carrito/agregar', { producto: 'p4', cantidad: '1' });
      const r = await c.post('/carrito/eliminar', { producto: 'p4' });
      return { vacio: tiene(r.html, 'carrito-vacio') };
    },
    invariante: o => o.vacio === true,
  },
  {
    flujo: 'carrito-cupon-valido-descuenta',
    observar: async c => {
      await c.post('/carrito/agregar', { producto: 'p1', cantidad: '1' });
      const r = await c.post('/carrito/cupon', { cupon: 'PEDAL10' });
      return { descuento: textoDe(r.html, 'descuento'), total: textoDe(r.html, 'total') };
    },
    invariante: o => o.descuento === '$ 18.900' && o.total === '$ 170.100',
  },
  {
    flujo: 'carrito-cupon-invalido-no-descuenta',
    observar: async c => {
      await c.post('/carrito/agregar', { producto: 'p1', cantidad: '1' });
      const r = await c.post('/carrito/cupon', { cupon: 'NOEXISTE' });
      return { aviso: textoDe(r.html, 'aviso'), descuento: textoDe(r.html, 'descuento'), total: textoDe(r.html, 'total') };
    },
    invariante: o => o.aviso === 'Cupón no válido.' && o.descuento === '$ 0' && o.total === '$ 189.000',
  },
  {
    flujo: 'carrito-respeta-el-stock',
    observar: async c => {
      const r = await c.post('/carrito/agregar', { producto: 'p12', cantidad: '3' });
      return { aviso: textoDe(r.html, 'aviso'), cantidad: valorDeCampo(r.html, 'cantidad-p12') };
    },
    invariante: o => o.aviso === 'Solo queda 1 unidad de Maillot Ladera.' && o.cantidad === '1',
  },
  {
    flujo: 'checkout-exige-sesion',
    observar: async c => {
      const r = await c.get('/checkout');
      return { ruta: r.ruta, login: tiene(r.html, 'form-login'), aviso: textoDe(r.html, 'aviso') };
    },
    invariante: o => o.ruta === '/login' && o.login === true && o.aviso === 'Entra para completar el pedido.',
  },
  {
    flujo: 'checkout-exige-direccion',
    observar: async c => {
      await entrar(c);
      await c.post('/carrito/agregar', { producto: 'p3', cantidad: '1' });
      const r = await c.post('/checkout', { direccion: '', ciudad: 'Cali' });
      return { ruta: r.ruta, aviso: textoDe(r.html, 'aviso'), pedido: tiene(r.html, 'numero-pedido') };
    },
    invariante: o => o.ruta === '/checkout' && o.pedido === false
      && o.aviso === 'La dirección de entrega es obligatoria.',
  },
  {
    flujo: 'checkout-envio-gratis-sobre-el-umbral',
    observar: async c => {
      await entrar(c);
      await c.post('/carrito/agregar', { producto: 'p1', cantidad: '1' });
      const r = await c.get('/checkout');
      return { envio: textoDe(r.html, 'envio'), total: textoDe(r.html, 'total') };
    },
    invariante: o => o.envio === 'Gratis' && o.total === '$ 189.000',
  },
  {
    flujo: 'checkout-confirma-con-numero-de-pedido',
    observar: async c => {
      await entrar(c);
      await c.post('/carrito/agregar', { producto: 'p3', cantidad: '1' });
      const r = await c.post('/checkout', { direccion: 'Calle 1 #2-3', ciudad: 'Cali' });
      return { numero: textoDe(r.html, 'numero-pedido') };
    },
    invariante: o => o.numero === 'PED-1001',
  },
  {
    flujo: 'checkout-vacia-el-carrito',
    observar: async c => {
      await entrar(c);
      await c.post('/carrito/agregar', { producto: 'p3', cantidad: '1' });
      await c.post('/checkout', { direccion: 'Calle 1 #2-3', ciudad: 'Cali' });
      const r = await c.get('/carrito');
      return { vacio: tiene(r.html, 'carrito-vacio'), contador: textoDe(r.html, 'contador-carrito') };
    },
    invariante: o => o.vacio === true && o.contador === '0',
  },
  {
    flujo: 'perfil-guarda-el-nombre',
    observar: async c => {
      await entrar(c);
      const r = await c.post('/perfil', { nombre: 'Ana Robles' });
      return { nombre: textoDe(r.html, 'nombre-perfil') };
    },
    invariante: o => o.nombre === 'Ana Robles',
  },
  {
    flujo: 'pedidos-aparece-en-el-historial',
    observar: async c => {
      await entrar(c);
      await c.post('/carrito/agregar', { producto: 'p3', cantidad: '1' });
      await c.post('/checkout', { direccion: 'Calle 1 #2-3', ciudad: 'Cali' });
      const r = await c.get('/pedidos');
      return { pedidos: (r.html.match(/data-testid="pedido"/g) || []).length, html: r.html };
    },
    invariante: o => o.pedidos === 1 && o.html.includes('PED-1001'),
  },
  {
    flujo: 'perfil-cambia-la-contrasena',
    observar: async c => {
      await entrar(c);
      await c.post('/perfil/password', { actual: ANA.password, nueva: 'Rueda2027' });
      await c.post('/salir', {});
      const r = await entrar(c, 'Rueda2027');
      return { perfil: tiene(r.html, 'enlace-perfil'), ruta: r.ruta };
    },
    invariante: o => o.perfil === true && o.ruta === '/',
  },
  {
    flujo: 'newsletter-respeta-la-casilla',
    observar: async c => {
      const r = await c.post('/newsletter', { email: 'ana@pedal.test', acepto: 'si' });
      return { estado: textoDe(r.html, 'estado-suscripcion'), marcada: /id="acepto"[^>]*checked/.test(r.html) };
    },
    invariante: o => o.estado === 'Suscripción activa' && o.marcada === true,
  },
  {
    flujo: 'contacto-acepta-adjunto',
    observar: async c => {
      const r = await c.subir('/contacto',
        { asunto: 'Garantía del casco', mensaje: 'Adjunto la factura.' },
        { campo: 'adjunto', nombre: 'factura.txt', contenido: 'factura de prueba' });
      return { acuse: tiene(r.html, 'adjunto-recibido') };
    },
    invariante: o => o.acuse === true,
  },
  {
    flujo: 'estado-responde-ok',
    observar: async c => {
      const res = await c.estado('/estado');
      return { status: res.status };
    },
    invariante: o => o.status === 200,
  },
];

// --- Las pruebas -------------------------------------------------------------

const DEFECTO_DE = new Map(DEFECTOS.map(d => [d.flujo, d.id]));

for (const caso of FLUJOS) {
  const defecto = DEFECTO_DE.get(caso.flujo);

  test(`${caso.flujo}: se cumple en la versión buena`, async () => {
    const observado = await conVariante(null, caso.observar);
    assert.ok(caso.invariante(observado),
      'la invariante del flujo no se cumple contra la app BUENA, así que ningún spec ' +
      'correcto podría pasar: ' + JSON.stringify(observado, null, 2));
  });

  test(`${caso.flujo}: se rompe con --bug=${defecto}`, async () => {
    assert.ok(defecto, `el flujo ${caso.flujo} no tiene defecto en defectos.js`);
    const observado = await conVariante(defecto, caso.observar);
    assert.ok(!caso.invariante(observado),
      `el defecto "${defecto}" NO rompe su flujo. Un spec correcto pasaría también contra ` +
      'la mutante y el informe lo llamaría falso verde, culpando al generador de un ' +
      'problema de la app objetivo: ' + JSON.stringify(observado, null, 2));
  });
}

// --- Consistencia entre registro, servidor y manifiesto ---------------------

test('los 30 flujos del registro son los 30 que se prueban aquí', () => {
  assert.equal(DEFECTOS.length, 30, 'el protocolo pide 30 flujos como mínimo');
  assert.equal(FLUJOS.length, 30);
  assert.equal(new Set(IDS).size, 30, 'hay ids de defecto repetidos');
  assert.deepEqual(
    FLUJOS.map(f => f.flujo).sort(),
    DEFECTOS.map(d => d.flujo).sort(),
    'el registro de defectos y los flujos probados aquí no son el mismo conjunto');
});

test('cada defecto del registro se lee de verdad en el servidor', () => {
  for (const id of IDS) {
    assert.ok(FUENTE_SERVIDOR.includes(`activo('${id}')`),
      `el defecto "${id}" está declarado pero el servidor no lo consulta: la mutante ` +
      'serviría la versión buena.');
  }
});

test('el servidor no consulta defectos que no estén en el registro', () => {
  const usados = [...FUENTE_SERVIDOR.matchAll(/activo\('([^']+)'\)/g)].map(m => m[1]);
  for (const id of new Set(usados)) {
    assert.ok(IDS.includes(id),
      `el servidor consulta "${id}", que no está en defectos.js: nadie podría activarlo ` +
      'porque crearServidor rechaza los ids desconocidos.');
  }
});

test('la variante no arranca con un defecto desconocido', () => {
  assert.throws(() => crearServidor({ bug: 'no-existe-este-defecto' }), /Defecto desconocido/,
    'con un id inválido serviría la versión buena creyéndose mutante');
});

test('el manifiesto apunta a los mismos 30 flujos, cada uno con su defecto', () => {
  assert.equal(MANIFIESTO.flows.length, 30);
  const enManifiesto = MANIFIESTO.flows.map(f => f.id).sort();
  assert.deepEqual(enManifiesto, DEFECTOS.map(d => d.flujo).sort(),
    'el manifiesto y el registro de defectos no hablan de los mismos flujos');

  for (const flow of MANIFIESTO.flows) {
    const esperado = DEFECTO_DE.get(flow.id);
    assert.ok(flow.mutantCommand.includes('--bug=' + esperado),
      `el mutantCommand de ${flow.id} no activa "${esperado}": ${flow.mutantCommand}`);
  }
});

// --- El documento de requisitos ---------------------------------------------

function filasDelCsv() {
  const texto = fs.readFileSync(
    path.join(RAIZ, 'scripts/medicion/fixtures/tienda-pedal-requisitos.csv'), 'utf8');
  // CSV con campos entrecomillados: hay comas dentro de los criterios.
  const filas = [];
  let campo = '';
  let fila = [];
  let dentro = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (dentro) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') dentro = false;
      else campo += c;
    } else if (c === '"') dentro = true;
    else if (c === ',') { fila.push(campo); campo = ''; }
    else if (c === '\n') { fila.push(campo); filas.push(fila); fila = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  const [cabeceras, ...cuerpo] = filas.filter(f => f.some(v => v.trim()));
  return cuerpo.map(f => Object.fromEntries(cabeceras.map((h, i) => [h, f[i] ?? ''])));
}

test('el documento de requisitos cubre los 30 flujos, en el mismo orden', () => {
  const filas = filasDelCsv();
  assert.equal(filas.length, 30, 'el CSV tiene que traer un requisito por flujo');
  assert.deepEqual(
    filas.map(f => f.ID),
    MANIFIESTO.flows.map(f => f.requisito),
    'los RF-xx del CSV y los del manifiesto no coinciden: el spec generado para un ' +
    'requisito se mediría contra el defecto de otro flujo');
  for (const fila of filas) {
    assert.equal(fila['Categoría'], 'Funcional web',
      `${fila.ID}: la categoría declara el agente que generará el caso`);
    assert.ok(fila['Criterio de aceptación'].length > 60,
      `${fila.ID}: el criterio es demasiado corto para describir una invariante observable`);
  }
});

test('ningún criterio escribe una credencial en la forma que el linter bloquea', () => {
  // El linter de specs marca `hardcoded-secret` cuando ve una clave sensible
  // seguida de : o = y un valor. Si un criterio escribe «contraseña: Vuelta2026»,
  // el modelo lo copia tal cual al spec, el linter lo bloquea y ese flujo se
  // queda en L0 por la redacción del documento, no por el razonamiento del
  // modelo. Cinco flujos pasan por el login, así que no es un detalle.
  //
  // La regla se lee del propio linter y no se copia aquí, para que esta prueba
  // siga midiendo la regla de verdad si alguien la cambia.
  const fuente = fs.readFileSync(
    path.join(RAIZ, 'apps/api/src/scenarios/spec-linter.ts'), 'utf8');
  const m = /const SECRET_LITERAL = \/(.+)\/i;/.exec(fuente);
  assert.ok(m, 'no encuentro SECRET_LITERAL en spec-linter.ts; revisa esta prueba');
  const regla = new RegExp(m[1], 'i');

  for (const fila of filasDelCsv()) {
    assert.ok(!regla.test(fila['Criterio de aceptación']),
      `${fila.ID}: el criterio tiene una credencial en forma «clave: valor», que el ` +
      'linter bloquea. Escríbela sin los dos puntos ni el igual.');
  }
});

test('el manifiesto se sirve en un origen que el propio spec no bloquea', () => {
  // El url-guard horneado en el spec generado corta cualquier URL con puerto
  // explícito o con hostname que sea IP literal, y lo hace en TODAS las
  // peticiones, la primera navegación incluida. Un targetOrigin con puerto
  // haría fallar los 30 specs contra la versión BUENA, y el informe lo leería
  // como «el spec está mal, no la app».
  const url = new URL(MANIFIESTO.targetOrigin);
  assert.equal(url.port, '', 'targetOrigin no puede llevar puerto: el spec lo bloquearía');
  assert.doesNotMatch(url.hostname, /^\d+\.\d+\.\d+\.\d+$/,
    'targetOrigin no puede ser una IP literal: el spec la bloquearía');
  assert.ok(['http:', 'https:'].includes(url.protocol));

  // Y tampoco un nombre que solo resuelva el navegador. Chromium resuelve
  // cualquier `algo.localhost` por su cuenta, pero Node no: en Windows,
  // dns.lookup('objetivo.localhost') da ENOTFOUND. startVariant sondea el
  // origen con http.request antes de pasarle ningún spec, así que un nombre
  // así aborta la corrida entera con «la variante no respondió» sin medir ni
  // un flujo. Comprobado el 2026-12-04.
  assert.doesNotMatch(url.hostname, /\.(?:localhost|test|invalid|example|local)$/i,
    'targetOrigin usa un nombre especial que resuelve el navegador pero no Node: usa ' +
    '«localhost» a secas o un host con DNS de verdad');

  for (const flow of MANIFIESTO.flows) {
    assert.ok(!flow.origin || flow.origin === MANIFIESTO.targetOrigin,
      `${flow.id}: la mutante tiene que servirse en el mismo origen que la buena`);
  }
});
