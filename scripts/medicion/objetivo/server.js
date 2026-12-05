'use strict';
// APP OBJETIVO del Experimento 1 (L2/L3/L4) — «Tienda Pedal».
//
// Una tienda pequeña, servida entera desde el servidor, con 30 flujos de
// comportamiento conocido. Existe para una sola cosa: comprobar si los specs
// que genera AutoQA ATRAPAN un bug. Por eso el mismo binario sirve la versión
// buena y las 30 mutantes, una cada vez:
//
//   node scripts/medicion/objetivo/server.js --port 80                  (buena)
//   node scripts/medicion/objetivo/server.js --port 80 --bug=<id>       (mutante)
//
// El id tiene que estar en defectos.js. Con uno desconocido el proceso NO
// arranca, a propósito: si arrancara, estaríamos sirviendo la versión buena
// creyendo que es la mutante, el spec pasaría contra ella y el informe diría
// «falso verde: el test no comprueba nada». Un número equivocado que además
// acusa al sitio equivocado.
//
// ── Por qué un hostname sin puerto ──────────────────────────────────────────
// El spec generado trae su propio url-guard horneado (generateHarnessedSpec en
// apps/api/src/scenarios/playwright-generator.ts) y ese guard corta CUALQUIER
// petición cuya URL tenga puerto explícito o un hostname que sea IP literal:
//
//   if (!['http:','https:'].includes(p) || ...  || target.port) return false;
//   if (target.hostname.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(...)) return false;
//
// Y el filtro se aplica en un context.route('**&#47;*'), o sea a todas las
// peticiones, incluida la primera navegación. Servir esto en
// http://127.0.0.1:4700 haría que los 30 specs fallaran contra la versión
// BUENA, con el informe culpando a los specs. Así que la variante se sirve en
// un nombre de host, en el puerto 80 (o 443), y ese nombre va en el allowlist
// del entorno de AutoQA. Ver docs/EXPERIMENTS_MEDICION.md.
//
// ── Estado ──────────────────────────────────────────────────────────────────
// Los datos sembrados son inmutables; todo lo que cambia (sesión, carrito,
// pedidos, usuarios nuevos) cuelga de la cookie. El arnés levanta la buena UNA
// vez y le pasa los 30 specs seguidos, y cada spec corre en su propio contexto
// de navegador: cookie distinta, mundo distinto. Así el orden de ejecución y
// los reintentos no cambian el resultado.

const http = require('node:http');
const crypto = require('node:crypto');
const {
  PRODUCTOS, PRODUCTOS_POR_ID, USUARIOS_SEMILLA, CUPONES, ENVIO, POR_PAGINA,
  normaliza,
} = require('./datos');
const V = require('./vistas');
const { existe, IDS } = require('./defectos');

const COOKIE = 'pedal_sid';

/**
 * Crea el servidor. `bug` activa UN defecto sembrado; null = versión buena.
 * No llama a listen(): eso lo hace el CLI o la prueba.
 */
function crearServidor({ bug = null } = {}) {
  if (bug !== null && !existe(bug)) {
    throw new Error(
      `Defecto desconocido: "${bug}".\n` +
      'La variante NO arranca con un id que no esté en defectos.js, porque serviría la\n' +
      'versión buena disfrazada de mutante y el informe lo leería como falso verde.\n' +
      'Defectos válidos:\n  - ' + IDS.join('\n  - '));
  }

  // El único interruptor del archivo. Cada defecto se lee en el sitio exacto
  // donde cambia el comportamiento, nunca en una rama global.
  const activo = id => bug === id;

  const sesiones = new Map();

  function nuevaSesion() {
    return {
      carrito: [],                 // [{ id, cantidad }], en orden de llegada
      cupon: null,                 // código tal y como lo escribió la persona
      cuponValido: false,
      descuentoRatio: 0,
      usuario: null,               // { email, nombre }
      registrados: new Map(),      // email -> { email, password, nombre }
      pedidos: [],
      ultimoPedido: null,
      secuencia: 1000,
      boletin: { email: null, activa: false },
      entrega: { direccion: '', ciudad: '' },
      aviso: null,
      avisoError: false,
    };
  }

  function sesionDe(req, res) {
    let sid = leerCookie(req.headers.cookie, COOKIE);
    if (!sid || !sesiones.has(sid)) {
      sid = crypto.randomUUID();
      sesiones.set(sid, nuevaSesion());
      res.setHeader('Set-Cookie', `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax`);
    }
    return sesiones.get(sid);
  }

  // --- Usuarios --------------------------------------------------------------

  function buscarUsuario(s, email) {
    const clave = String(email || '').trim().toLowerCase();
    if (!clave) return null;
    if (s.registrados.has(clave)) return s.registrados.get(clave);
    return USUARIOS_SEMILLA.find(u => u.email === clave) || null;
  }

  // --- Carrito ---------------------------------------------------------------

  function lineasDe(s) {
    return s.carrito.map(item => {
      const producto = PRODUCTOS_POR_ID.get(item.id);
      // DEFECTO: el subtotal de la línea cobra una sola unidad.
      const unidadesCobradas = activo('subtotal-ignora-la-cantidad') ? 1 : item.cantidad;
      return { producto, cantidad: item.cantidad, subtotal: producto.precio * unidadesCobradas };
    });
  }

  function totalesDe(s) {
    const lineas = lineasDe(s);
    const subtotal = lineas.reduce((suma, l) => suma + l.subtotal, 0);
    // DEFECTO: el cupón se acepta y se anuncia, pero descuenta 0.
    const aplicaDescuento = s.cuponValido && !activo('el-cupon-no-descuenta');
    const descuento = aplicaDescuento ? Math.round(subtotal * s.descuentoRatio) : 0;
    // DEFECTO: el contador de la cabecera se queda en 0.
    const unidades = activo('agregar-no-actualiza-el-contador')
      ? 0 : s.carrito.reduce((suma, i) => suma + i.cantidad, 0);
    return { lineas, subtotal, descuento, unidades, total: subtotal - descuento };
  }

  function envioDe(subtotal) {
    // DEFECTO: cobra el envío aunque el subtotal pase el umbral.
    if (activo('envio-gratis-no-se-aplica')) return ENVIO.costo;
    return subtotal >= ENVIO.umbralGratis ? 0 : ENVIO.costo;
  }

  // --- Render ----------------------------------------------------------------

  function pintar(res, s, titulo, cuerpo, codigo = 200) {
    const { unidades } = totalesDe(s);
    const html = V.layout({
      titulo, cuerpo, unidades, usuario: s.usuario,
      aviso: s.aviso, avisoError: s.avisoError,
    });
    s.aviso = null;
    s.avisoError = false;
    res.writeHead(codigo, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  }

  // 303 siempre. El spec generado reenvía los POST con maxRedirects:0 y solo
  // acepta la redirección si el método pasa a GET; un 307 lo abortaría.
  function redirigir(res, destino) {
    res.writeHead(303, { Location: destino, 'Cache-Control': 'no-store' });
    res.end();
  }

  function avisar(s, texto, esError = false) {
    s.aviso = texto;
    s.avisoError = esError;
  }

  // --- Rutas -----------------------------------------------------------------

  async function manejar(req, res, url, s) {
    const ruta = url.pathname.replace(/\/+$/, '') || '/';
    const metodo = req.method.toUpperCase();

    // ---- Estado (sonda) ----
    if (ruta === '/estado') {
      // DEFECTO: el endpoint de estado contesta 500.
      const codigo = activo('estado-responde-500') ? 500 : 200;
      res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ estado: codigo === 200 ? 'ok' : 'error', productos: PRODUCTOS.length }));
      return;
    }

    // ---- Catálogo ----
    if (ruta === '/' && metodo === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      const categoria = url.searchParams.get('categoria') || '';
      const orden = url.searchParams.get('orden') || '';
      let pagina = Number.parseInt(url.searchParams.get('pagina') || '1', 10);
      if (!Number.isFinite(pagina) || pagina < 1) pagina = 1;

      // DEFECTO: al pasar de página se pierde el término de búsqueda.
      const termino = activo('filtro-se-pierde-en-pagina-2') && pagina > 1 ? '' : q;

      let lista = PRODUCTOS.slice();
      // DEFECTO: el catálogo descarta el último producto.
      if (activo('catalogo-se-come-un-producto')) lista = lista.slice(0, -1);

      // DEFECTO: la búsqueda devuelve todo, sin filtrar por el término.
      if (termino && !activo('busqueda-ignora-el-termino')) {
        const aguja = normaliza(termino);
        lista = lista.filter(p =>
          normaliza(p.nombre).includes(aguja) || normaliza(p.descripcion).includes(aguja));
      }
      // DEFECTO: el filtro de categoría no se aplica.
      if (categoria && !activo('filtro-de-categoria-no-aplica')) {
        lista = lista.filter(p => p.categoria === categoria);
      }
      // DEFECTO: sin coincidencias muestra el catálogo entero en vez de avisar.
      if (lista.length === 0 && activo('sin-resultados-muestra-todo')) {
        lista = PRODUCTOS.slice();
      }
      if (orden === 'precio-asc') {
        // DEFECTO: ascendente devuelve el orden descendente.
        lista.sort((a, b) => activo('orden-por-precio-invertido')
          ? b.precio - a.precio : a.precio - b.precio);
      } else if (orden === 'precio-desc') {
        lista.sort((a, b) => b.precio - a.precio);
      }

      const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
      if (pagina > paginas) pagina = paginas;
      const desde = (pagina - 1) * POR_PAGINA;

      pintar(res, s, 'Catálogo', V.catalogo({
        productos: lista.slice(desde, desde + POR_PAGINA),
        total: lista.length,
        consulta: termino, categoria, orden, pagina, paginas,
      }));
      return;
    }

    // ---- Detalle ----
    const detalle = /^\/producto\/([a-z0-9-]+)$/.exec(ruta);
    if (detalle && metodo === 'GET') {
      const producto = PRODUCTOS_POR_ID.get(detalle[1]);
      if (!producto) { pintar(res, s, 'No encontrado', V.noEncontrado(), 404); return; }
      // DEFECTO: dice «Disponible» sin mirar el stock real.
      const textoStock = activo('detalle-siempre-dice-disponible')
        ? 'Disponible'
        : producto.stock === 0 ? 'Agotado'
          : producto.stock === 1 ? 'Queda 1 unidad'
            : `Quedan ${producto.stock} unidades`;
      pintar(res, s, producto.nombre, V.detalle({ producto, textoStock }));
      return;
    }

    // ---- Carrito ----
    if (ruta === '/carrito' && metodo === 'GET') {
      const t = totalesDe(s);
      pintar(res, s, 'Carrito', V.carrito({
        lineas: t.lineas, subtotal: t.subtotal, descuento: t.descuento,
        cupon: s.cupon, total: t.total, unidades: t.unidades,
      }));
      return;
    }

    if (ruta === '/carrito/agregar' && metodo === 'POST') {
      const cuerpo = await leerFormulario(req);
      const producto = PRODUCTOS_POR_ID.get(cuerpo.get('producto'));
      if (!producto) { avisar(s, 'Ese producto no existe.', true); redirigir(res, '/carrito'); return; }
      let cantidad = Number.parseInt(cuerpo.get('cantidad') || '1', 10);
      if (!Number.isFinite(cantidad) || cantidad < 1) cantidad = 1;

      const linea = s.carrito.find(i => i.id === producto.id);
      const pedidas = (linea ? linea.cantidad : 0) + cantidad;
      // DEFECTO: acepta más unidades de las que hay en stock, sin avisar.
      if (pedidas > producto.stock && !activo('permite-pedir-mas-del-stock')) {
        cantidad = Math.max(0, producto.stock - (linea ? linea.cantidad : 0));
        avisar(s, producto.stock === 1
          ? `Solo queda 1 unidad de ${producto.nombre}.`
          : `Solo quedan ${producto.stock} unidades de ${producto.nombre}.`, true);
      }
      if (cantidad > 0) {
        if (linea) linea.cantidad += cantidad;
        else s.carrito.push({ id: producto.id, cantidad });
      }
      redirigir(res, '/carrito');
      return;
    }

    if (ruta === '/carrito/cantidad' && metodo === 'POST') {
      const cuerpo = await leerFormulario(req);
      const linea = s.carrito.find(i => i.id === cuerpo.get('producto'));
      let cantidad = Number.parseInt(cuerpo.get('cantidad') || '1', 10);
      if (!Number.isFinite(cantidad) || cantidad < 1) cantidad = 1;
      // DEFECTO: cambiar la cantidad no la cambia.
      if (linea && !activo('cambiar-cantidad-no-tiene-efecto')) {
        const producto = PRODUCTOS_POR_ID.get(linea.id);
        if (cantidad > producto.stock && !activo('permite-pedir-mas-del-stock')) {
          cantidad = producto.stock;
          avisar(s, `Solo quedan ${producto.stock} unidades de ${producto.nombre}.`, true);
        }
        linea.cantidad = cantidad;
      }
      redirigir(res, '/carrito');
      return;
    }

    if (ruta === '/carrito/eliminar' && metodo === 'POST') {
      const cuerpo = await leerFormulario(req);
      // DEFECTO: eliminar no elimina.
      if (!activo('eliminar-no-quita-la-linea')) {
        s.carrito = s.carrito.filter(i => i.id !== cuerpo.get('producto'));
      }
      redirigir(res, '/carrito');
      return;
    }

    if (ruta === '/carrito/cupon' && metodo === 'POST') {
      const cuerpo = await leerFormulario(req);
      const codigo = String(cuerpo.get('cupon') || '').trim().toUpperCase();
      s.cupon = codigo || null;
      if (CUPONES[codigo]) {
        s.cuponValido = true;
        s.descuentoRatio = CUPONES[codigo];
        avisar(s, `Cupón ${codigo} aplicado.`);
      } else {
        // DEFECTO: el cupón inválido se rechaza por pantalla y descuenta igual.
        s.cuponValido = activo('cupon-invalido-descuenta-igual');
        s.descuentoRatio = s.cuponValido ? 0.10 : 0;
        avisar(s, 'Cupón no válido.', true);
      }
      redirigir(res, '/carrito');
      return;
    }

    // ---- Sesión ----
    if (ruta === '/login' && metodo === 'GET') { pintar(res, s, 'Entrar', V.login()); return; }

    if (ruta === '/login' && metodo === 'POST') {
      const cuerpo = await leerFormulario(req);
      const usuario = buscarUsuario(s, cuerpo.get('email'));
      if (!usuario) { avisar(s, 'Correo o contraseña incorrectos.', true); redirigir(res, '/login'); return; }
      // DEFECTO: entra con cualquier contraseña si el correo existe.
      // DEFECTO: rechaza la contraseña correcta.
      const correcta = activo('acepta-cualquier-password') ? true
        : activo('rechaza-la-password-correcta') ? false
          : String(cuerpo.get('password') || '') === usuario.password;
      if (!correcta) { avisar(s, 'Correo o contraseña incorrectos.', true); redirigir(res, '/login'); return; }
      s.usuario = { email: usuario.email, nombre: usuario.nombre };
      avisar(s, `Hola, ${usuario.nombre}.`);
      redirigir(res, '/');
      return;
    }

    if (ruta === '/salir' && metodo === 'POST') {
      // DEFECTO: redirige pero deja la sesión viva.
      if (!activo('logout-no-cierra-sesion')) s.usuario = null;
      avisar(s, 'Sesión cerrada.');
      redirigir(res, '/');
      return;
    }

    if (ruta === '/registro' && metodo === 'GET') { pintar(res, s, 'Crear cuenta', V.registro()); return; }

    if (ruta === '/registro' && metodo === 'POST') {
      const cuerpo = await leerFormulario(req);
      const email = String(cuerpo.get('email') || '').trim().toLowerCase();
      const nombre = String(cuerpo.get('nombre') || '').trim();
      const password = String(cuerpo.get('password') || '');
      if (!email || !password) {
        avisar(s, 'El correo y la contraseña son obligatorios.', true);
        redirigir(res, '/registro');
        return;
      }
      // DEFECTO: no comprueba si el correo ya existe.
      if (buscarUsuario(s, email) && !activo('registro-permite-email-repetido')) {
        avisar(s, 'Ese correo ya tiene una cuenta.', true);
        redirigir(res, '/registro');
        return;
      }
      // DEFECTO: guarda la cuenta con el nombre vacío.
      const guardado = activo('registro-ignora-el-nombre') ? '' : nombre;
      s.registrados.set(email, { email, password, nombre: guardado });
      s.usuario = { email, nombre: guardado };
      avisar(s, 'Cuenta creada.');
      redirigir(res, '/perfil');
      return;
    }

    // ---- Perfil ----
    if (ruta === '/perfil' && metodo === 'GET') {
      if (!s.usuario) { avisar(s, 'Entra para ver tu perfil.', true); redirigir(res, '/login'); return; }
      pintar(res, s, 'Mi perfil', V.perfil({ usuario: s.usuario }));
      return;
    }

    if (ruta === '/perfil' && metodo === 'POST') {
      if (!s.usuario) { redirigir(res, '/login'); return; }
      const cuerpo = await leerFormulario(req);
      const nombre = String(cuerpo.get('nombre') || '').trim();
      // DEFECTO: guardar no cambia el nombre.
      if (nombre && !activo('perfil-no-guarda-el-nombre')) {
        s.usuario.nombre = nombre;
        const registrado = s.registrados.get(s.usuario.email);
        if (registrado) registrado.nombre = nombre;
        else {
          const semilla = USUARIOS_SEMILLA.find(u => u.email === s.usuario.email);
          if (semilla) s.registrados.set(semilla.email, { ...semilla, nombre });
        }
      }
      avisar(s, 'Perfil guardado.');
      redirigir(res, '/perfil');
      return;
    }

    if (ruta === '/perfil/password' && metodo === 'POST') {
      if (!s.usuario) { redirigir(res, '/login'); return; }
      const cuerpo = await leerFormulario(req);
      const usuario = buscarUsuario(s, s.usuario.email);
      if (!usuario || String(cuerpo.get('actual') || '') !== usuario.password) {
        avisar(s, 'La contraseña actual no coincide.', true);
        redirigir(res, '/perfil');
        return;
      }
      const nueva = String(cuerpo.get('nueva') || '');
      if (!nueva) { avisar(s, 'La contraseña nueva es obligatoria.', true); redirigir(res, '/perfil'); return; }
      // DEFECTO: dice que sí y deja la anterior en vigor.
      if (!activo('el-cambio-de-contrasena-no-aplica')) {
        s.registrados.set(usuario.email, { ...usuario, password: nueva });
      }
      avisar(s, 'Contraseña actualizada.');
      redirigir(res, '/perfil');
      return;
    }

    // ---- Checkout ----
    if (ruta === '/checkout' && metodo === 'GET') {
      // DEFECTO: el checkout se abre sin sesión.
      if (!s.usuario && !activo('checkout-sin-sesion')) {
        avisar(s, 'Entra para completar el pedido.', true);
        redirigir(res, '/login');
        return;
      }
      const t = totalesDe(s);
      const envio = envioDe(t.subtotal);
      pintar(res, s, 'Checkout', V.checkout({
        subtotal: t.subtotal, descuento: t.descuento, envio,
        total: t.total + envio, direccion: s.entrega.direccion, ciudad: s.entrega.ciudad,
      }));
      return;
    }

    if (ruta === '/checkout' && metodo === 'POST') {
      if (!s.usuario && !activo('checkout-sin-sesion')) { redirigir(res, '/login'); return; }
      const cuerpo = await leerFormulario(req);
      s.entrega = {
        direccion: String(cuerpo.get('direccion') || '').trim(),
        ciudad: String(cuerpo.get('ciudad') || '').trim(),
      };
      // DEFECTO: confirma con la dirección vacía.
      if (!s.entrega.direccion && !activo('checkout-acepta-direccion-vacia')) {
        avisar(s, 'La dirección de entrega es obligatoria.', true);
        redirigir(res, '/checkout');
        return;
      }
      const t = totalesDe(s);
      const envio = envioDe(t.subtotal);
      const numero = 'PED-' + (++s.secuencia);
      const pedido = {
        numero, total: t.total + envio,
        unidades: s.carrito.reduce((suma, i) => suma + i.cantidad, 0),
      };
      // La confirmación siempre encuentra el pedido: lo que el defecto de
      // historial rompe es el listado, no la página de confirmación.
      s.ultimoPedido = pedido;
      // DEFECTO: el pedido no entra en el historial.
      if (!activo('el-historial-no-registra-el-pedido')) s.pedidos.unshift(pedido);
      // DEFECTO: el pedido no vacía el carrito.
      if (!activo('el-pedido-no-vacia-el-carrito')) {
        s.carrito = [];
        s.cupon = null;
        s.cuponValido = false;
        s.descuentoRatio = 0;
      }
      redirigir(res, '/pedido/' + numero);
      return;
    }

    const confirmacion = /^\/pedido\/([A-Za-z0-9-]+)$/.exec(ruta);
    if (confirmacion && metodo === 'GET') {
      const numero = confirmacion[1];
      const pedido = (s.ultimoPedido && s.ultimoPedido.numero === numero)
        ? s.ultimoPedido : s.pedidos.find(p => p.numero === numero);
      if (!pedido) { pintar(res, s, 'No encontrado', V.noEncontrado(), 404); return; }
      pintar(res, s, 'Pedido confirmado', V.pedido({
        numero: pedido.numero, total: pedido.total,
        // DEFECTO: la confirmación no muestra el número de pedido.
        mostrarNumero: !activo('confirmacion-sin-numero-de-pedido'),
      }));
      return;
    }

    if (ruta === '/pedidos' && metodo === 'GET') {
      if (!s.usuario) { avisar(s, 'Entra para ver tus pedidos.', true); redirigir(res, '/login'); return; }
      pintar(res, s, 'Mis pedidos', V.pedidos({ lista: s.pedidos }));
      return;
    }

    // ---- Boletín ----
    if (ruta === '/newsletter' && metodo === 'GET') {
      pintar(res, s, 'Boletín', V.newsletter({ email: s.boletin.email, activa: s.boletin.activa }));
      return;
    }

    if (ruta === '/newsletter' && metodo === 'POST') {
      const cuerpo = await leerFormulario(req);
      const marcada = cuerpo.get('acepto') === 'si';
      // DEFECTO: no mira la casilla, la suscripción queda inactiva igual.
      s.boletin = {
        email: String(cuerpo.get('email') || '').trim(),
        activa: activo('newsletter-ignora-la-casilla') ? false : marcada,
      };
      avisar(s, s.boletin.activa ? 'Te suscribimos al boletín.' : 'No te suscribimos al boletín.');
      redirigir(res, '/newsletter');
      return;
    }

    // ---- Contacto ----
    if (ruta === '/contacto' && metodo === 'GET') { pintar(res, s, 'Contacto', V.contacto()); return; }

    if (ruta === '/contacto' && metodo === 'POST') {
      const crudo = await leerCuerpo(req);
      const adjunto = nombreDeAdjunto(crudo, req.headers['content-type'] || '');
      // DEFECTO: no acusa recibo del adjunto.
      const acusa = adjunto && !activo('contacto-descarta-el-adjunto');
      pintar(res, s, 'Mensaje enviado', V.contactoEnviado({ adjunto: acusa }));
      return;
    }

    pintar(res, s, 'No encontrado', V.noEncontrado(), 404);
  }

  const servidor = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://' + (req.headers.host || 'tienda.pedal'));
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('URL inválida');
      return;
    }
    const s = sesionDe(req, res);
    manejar(req, res, url, s).catch(error => {
      // Un 500 por un error del arnés sería indistinguible de un defecto
      // sembrado, así que al menos deja rastro en stderr, que es lo que
      // startVariant captura y muestra si la variante no levanta.
      process.stderr.write('[objetivo] error al servir ' + req.url + ': ' + (error && error.message) + '\n');
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Error del servidor');
    });
  });

  servidor.on('close', () => sesiones.clear());
  return servidor;
}

// --- Utilidades --------------------------------------------------------------

// Devuelve UNA cookie por nombre, en vez de construir un objeto con todas.
// No es estilo: escribir `salida[nombre] = valor` con el nombre sacado de la
// cabecera es inyección de propiedades —una cookie llamada `__proto__` toca el
// prototipo—, y CodeQL lo marca con razón (js/remote-property-injection).
// Aquí solo se necesita una cookie, así que la forma segura es también la
// más corta.
function leerCookie(cabecera, nombre) {
  for (const parte of String(cabecera || '').split(';')) {
    const corte = parte.indexOf('=');
    if (corte < 0) continue;
    if (parte.slice(0, corte).trim() === nombre) return parte.slice(corte + 1).trim();
  }
  return null;
}

function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    const trozos = [];
    let bytes = 0;
    req.on('data', trozo => {
      bytes += trozo.length;
      // Tope defensivo: esta app no recibe archivos grandes y un cuerpo sin
      // límite dejaría el proceso a merced de quien le hable.
      if (bytes > 2 * 1024 * 1024) { req.destroy(); reject(new Error('cuerpo demasiado grande')); return; }
      trozos.push(trozo);
    });
    req.on('end', () => resolve(Buffer.concat(trozos)));
    req.on('error', reject);
  });
}

// Solo urlencoded: es lo que mandan todos los formularios menos el de
// contacto, y ese no necesita sus campos de texto, solo saber si vino un
// archivo. Un parser de multipart aquí sería la parte más frágil del archivo
// a cambio de nada.
//
// Devuelve el URLSearchParams tal cual y no un objeto. Volcarlo a `{}` campo a
// campo es el mismo patrón de inyección de propiedades que en leerCookie: el
// nombre del campo lo elige quien manda el formulario. Con `.get()` no hay
// escritura dinámica que valga, y además queda explícito qué campo se lee.
async function leerFormulario(req) {
  const crudo = await leerCuerpo(req);
  return new URLSearchParams(crudo.toString('utf8'));
}

/**
 * ¿Vino un archivo con nombre en el multipart? Devuelve el nombre o null.
 * No se usa para mostrarlo —el fixture sintético de la DSL tiene un nombre
 * que el spec no conoce— sino para saber si hay adjunto.
 */
function nombreDeAdjunto(crudo, contentType) {
  if (!String(contentType).startsWith('multipart/form-data')) return null;
  const m = /filename="([^"]+)"/.exec(crudo.toString('latin1'));
  return m && m[1] ? m[1] : null;
}

// --- CLI ---------------------------------------------------------------------

function leerArgumentos(argv) {
  const opciones = { port: 8080, host: '0.0.0.0', bug: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') opciones.port = Number.parseInt(argv[++i], 10);
    else if (arg.startsWith('--port=')) opciones.port = Number.parseInt(arg.slice(7), 10);
    else if (arg === '--host') opciones.host = argv[++i];
    else if (arg.startsWith('--host=')) opciones.host = arg.slice(7);
    else if (arg === '--bug') opciones.bug = argv[++i];
    else if (arg.startsWith('--bug=')) opciones.bug = arg.slice(6);
    else if (arg === '--defectos') opciones.listar = true;
    else throw new Error(`Argumento desconocido: ${arg}`);
  }
  if (!Number.isInteger(opciones.port) || opciones.port < 1 || opciones.port > 65535) {
    throw new Error('--port tiene que ser un entero entre 1 y 65535.');
  }
  return opciones;
}

if (require.main === module) {
  try {
    const opciones = leerArgumentos(process.argv.slice(2));
    if (opciones.listar) {
      const { DEFECTOS } = require('./defectos');
      for (const d of DEFECTOS) console.log(d.id.padEnd(38) + d.flujo);
      process.exit(0);
    }
    const servidor = crearServidor({ bug: opciones.bug });
    servidor.listen(opciones.port, opciones.host, () => {
      const etiqueta = opciones.bug ? 'MUTANTE · ' + opciones.bug : 'BUENA';
      console.log(`[objetivo] ${etiqueta} escuchando en ${opciones.host}:${opciones.port}`);
    });
    const cerrar = () => servidor.close(() => process.exit(0));
    process.on('SIGTERM', cerrar);
    process.on('SIGINT', cerrar);
  } catch (error) {
    process.stderr.write('[objetivo] ' + (error && error.message) + '\n');
    process.exit(1);
  }
}

module.exports = { crearServidor, leerArgumentos };
