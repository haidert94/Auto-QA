'use strict';
// HTML de la app objetivo. Renderizado en el servidor, sin JavaScript de
// cliente y sin peticiones asíncronas.
//
// Esa austeridad es parte del experimento, no pereza. Lo que se mide es si el
// generador escribe un test que ATRAPA un bug; cualquier espera, animación o
// render diferido añadiría fallos intermitentes que el informe no sabe
// distinguir de un spec malo. Aquí cada acción es un POST con redirección
// 303, así que el estado de la página es función de la URL y de la cookie, y
// nada más.
//
// Por qué 303 y no 302 ni 307: el propio spec generado reenvía los POST con
// `route.fetch({ maxRedirects: 0 })` y solo deja pasar la redirección si el
// método pasa a GET —303 siempre, y 301/302 solo desde POST—. Un 307 lo
// abortaría con 'blockedbyclient' y el test fallaría sin tocar la app.
// Ver generateHarnessedSpec en apps/api/src/scenarios/playwright-generator.ts.
//
// Los elementos llevan a la vez id, name, <label for> y texto visible claro.
// Es a propósito: sin exploración previa el generador no tiene inventario de
// elementos y tiene que adivinar el selector. Dándole varias pistas que
// apuntan al mismo sitio, un fallo en L2 señala el razonamiento del modelo y
// no la lotería del selector. Sesga la medición hacia el caso optimista —una
// app bien construida— y eso queda dicho en docs/EXPERIMENTS_MEDICION.md.

const { pesos, CATEGORIAS, etiquetaCategoria } = require('./datos');

function esc(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const ESTILO = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #15202b; background: #fff; }
  header { display: flex; gap: 24px; align-items: center; padding: 16px 24px; border-bottom: 2px solid #15202b; }
  header a { color: #15202b; text-decoration: none; font-weight: 600; }
  header nav { display: flex; gap: 20px; margin-left: auto; }
  main { max-width: 900px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 28px; margin: 0 0 16px; }
  h2 { font-size: 20px; margin: 32px 0 12px; }
  ul.catalogo { list-style: none; padding: 0; display: grid; gap: 16px; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
  ul.catalogo li { border: 1px solid #c7d0d9; border-radius: 8px; padding: 16px; }
  ul.catalogo h3 { margin: 0 0 8px; font-size: 17px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #c7d0d9; }
  label { display: block; font-weight: 600; margin: 12px 0 4px; }
  input[type=text], input[type=email], input[type=password], input[type=number], select, textarea {
    font: inherit; padding: 8px 10px; border: 1px solid #8c99a6; border-radius: 6px; width: 100%; max-width: 360px; }
  input[type=number] { max-width: 110px; }
  button { font: inherit; font-weight: 600; padding: 9px 16px; border: 0; border-radius: 6px; background: #15202b; color: #fff; cursor: pointer; }
  form.en-linea { display: flex; gap: 10px; align-items: flex-end; flex-wrap: wrap; }
  .aviso { border-left: 4px solid #15202b; background: #f1f4f7; padding: 12px 16px; margin: 0 0 20px; }
  .aviso.error { border-color: #a3262c; }
  .totales td { font-weight: 600; }
  .filtros { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; margin-bottom: 24px; }
  .paginacion { display: flex; gap: 16px; margin-top: 24px; }
  footer { padding: 24px; border-top: 1px solid #c7d0d9; color: #51606e; }
`;

/**
 * Esqueleto común. `unidades` es el contador del carrito y `usuario` decide
 * si la cabecera ofrece «Entrar» o «Mi perfil».
 */
function layout({ titulo, cuerpo, unidades = 0, usuario = null, aviso = null, avisoError = false }) {
  const sesion = usuario
    ? `<a href="/perfil" id="enlace-perfil">Mi perfil</a>
       <a href="/pedidos" id="enlace-pedidos">Mis pedidos</a>
       <form method="post" action="/salir" style="margin:0">
         <button type="submit" id="salir">Cerrar sesión</button>
       </form>`
    : '<a href="/login" id="enlace-login">Entrar</a>';

  const bloqueAviso = aviso
    ? `<p class="aviso${avisoError ? ' error' : ''}" id="aviso" data-testid="aviso" role="${avisoError ? 'alert' : 'status'}">${esc(aviso)}</p>`
    : '';

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titulo)} · Tienda Pedal</title>
<style>${ESTILO}</style>
</head>
<body>
<header>
  <a href="/" id="inicio">Tienda Pedal</a>
  <nav aria-label="Principal">
    <a href="/" id="enlace-catalogo">Catálogo</a>
    <a href="/carrito" id="enlace-carrito">Carrito (<span id="contador-carrito" data-testid="contador-carrito">${unidades}</span>)</a>
    <a href="/contacto" id="enlace-contacto">Contacto</a>
    <a href="/newsletter" id="enlace-newsletter">Boletín</a>
    ${sesion}
  </nav>
</header>
<main>
${bloqueAviso}
${cuerpo}
</main>
<footer>App objetivo de medición. Datos sembrados, sin información real.</footer>
</body>
</html>`;
}

function opcionesCategoria(seleccionada) {
  const opciones = ['<option value="">Todas las categorías</option>'];
  for (const c of CATEGORIAS) {
    const sel = c.valor === seleccionada ? ' selected' : '';
    opciones.push(`<option value="${esc(c.valor)}"${sel}>${esc(c.etiqueta)}</option>`);
  }
  return opciones.join('\n        ');
}

function catalogo({ productos, total, consulta, categoria, orden, pagina, paginas }) {
  const filtros = `
  <form method="get" action="/" class="filtros" id="filtros">
    <div>
      <label for="q">Buscar productos</label>
      <input type="text" id="q" name="q" value="${esc(consulta)}" placeholder="casco, luz, cadena…">
    </div>
    <div>
      <label for="categoria">Categoría</label>
      <select id="categoria" name="categoria">
        ${opcionesCategoria(categoria)}
      </select>
    </div>
    <div>
      <label for="orden">Ordenar por</label>
      <select id="orden" name="orden">
        <option value=""${orden ? '' : ' selected'}>Relevancia</option>
        <option value="precio-asc"${orden === 'precio-asc' ? ' selected' : ''}>Precio: de menor a mayor</option>
        <option value="precio-desc"${orden === 'precio-desc' ? ' selected' : ''}>Precio: de mayor a menor</option>
      </select>
    </div>
    <button type="submit" id="buscar">Buscar</button>
  </form>`;

  const vacio = `<p class="aviso" id="sin-resultados" data-testid="sin-resultados">Sin resultados para «${esc(consulta)}».</p>`;

  const tarjetas = productos.map(p => `
    <li class="producto" data-testid="producto" data-producto="${esc(p.id)}">
      <h3 class="nombre-producto">${esc(p.nombre)}</h3>
      <p class="categoria">${esc(etiquetaCategoria(p.categoria))}</p>
      <p class="descripcion">${esc(p.descripcion)}</p>
      <p class="precio" data-testid="precio">${esc(pesos(p.precio))}</p>
      <a href="/producto/${esc(p.id)}" class="ver-detalle">Ver ${esc(p.nombre)}</a>
    </li>`).join('');

  const query = extra => {
    const partes = [];
    if (consulta) partes.push('q=' + encodeURIComponent(consulta));
    if (categoria) partes.push('categoria=' + encodeURIComponent(categoria));
    if (orden) partes.push('orden=' + encodeURIComponent(orden));
    partes.push('pagina=' + extra);
    return '/?' + partes.join('&amp;');
  };
  const paginacion = paginas <= 1 ? '' : `
  <nav class="paginacion" aria-label="Paginación" id="paginacion">
    ${pagina > 1 ? `<a href="${query(pagina - 1)}" rel="prev" id="pagina-anterior">Anterior</a>` : ''}
    <span id="pagina-actual" data-testid="pagina-actual">Página ${pagina} de ${paginas}</span>
    ${pagina < paginas ? `<a href="${query(pagina + 1)}" rel="next" id="pagina-siguiente">Siguiente</a>` : ''}
  </nav>`;

  return `
  <h1>Catálogo</h1>
  ${filtros}
  <p id="resumen-resultados" data-testid="resumen-resultados">${total} ${total === 1 ? 'producto' : 'productos'}</p>
  ${productos.length === 0 ? vacio : `<ul class="catalogo" id="catalogo">${tarjetas}</ul>`}
  ${paginacion}`;
}

// Ojo con los atributos `max` y `required` en los campos: no están y no deben
// volver. El navegador valida esas restricciones ANTES de enviar el formulario,
// así que un max="1" impediría enviar cantidad 3 y el flujo que comprueba el
// límite de stock fallaría también contra la versión buena; un required haría
// lo mismo con el flujo de la dirección vacía. Aquí la validación es del
// servidor, que es justo lo que esos dos flujos miden.
function detalle({ producto, textoStock }) {
  return `
  <p><a href="/" id="volver">Volver al catálogo</a></p>
  <h1 id="nombre-producto" data-testid="nombre-producto">${esc(producto.nombre)}</h1>
  <p id="descripcion-producto">${esc(producto.descripcion)}</p>
  <p id="precio" data-testid="precio">${esc(pesos(producto.precio))}</p>
  <p>Categoría: <span id="categoria-producto">${esc(etiquetaCategoria(producto.categoria))}</span></p>
  <p id="stock" data-testid="stock">${esc(textoStock)}</p>
  <form method="post" action="/carrito/agregar" class="en-linea" id="form-agregar">
    <input type="hidden" name="producto" value="${esc(producto.id)}">
    <div>
      <label for="cantidad">Cantidad</label>
      <input type="number" id="cantidad" name="cantidad" value="1" min="1">
    </div>
    <button type="submit" id="agregar-al-carrito">Agregar al carrito</button>
  </form>`;
}

function carrito({ lineas, subtotal, descuento, cupon, total, unidades }) {
  if (!lineas.length) {
    return `
  <h1>Carrito</h1>
  <p id="carrito-vacio" data-testid="carrito-vacio">El carrito está vacío.</p>
  <p><a href="/" id="seguir-comprando">Seguir comprando</a></p>`;
  }

  const filas = lineas.map(l => `
    <tr class="linea" data-testid="linea" data-producto="${esc(l.producto.id)}">
      <td class="nombre-producto">${esc(l.producto.nombre)}</td>
      <td class="precio-unitario">${esc(pesos(l.producto.precio))}</td>
      <td>
        <form method="post" action="/carrito/cantidad" class="en-linea">
          <input type="hidden" name="producto" value="${esc(l.producto.id)}">
          <label for="cantidad-${esc(l.producto.id)}">Cantidad de ${esc(l.producto.nombre)}</label>
          <input type="number" id="cantidad-${esc(l.producto.id)}" name="cantidad"
                 class="cantidad" value="${l.cantidad}" min="1">
          <button type="submit" class="actualizar">Actualizar</button>
        </form>
      </td>
      <td class="subtotal" data-testid="subtotal">${esc(pesos(l.subtotal))}</td>
      <td>
        <form method="post" action="/carrito/eliminar">
          <input type="hidden" name="producto" value="${esc(l.producto.id)}">
          <button type="submit" class="eliminar">Eliminar ${esc(l.producto.nombre)}</button>
        </form>
      </td>
    </tr>`).join('');

  const filaDescuento = `
    <tr class="totales">
      <td colspan="3">Descuento${cupon ? ' (' + esc(cupon) + ')' : ''}</td>
      <td id="descuento" data-testid="descuento">${esc(pesos(descuento))}</td>
      <td></td>
    </tr>`;

  return `
  <h1>Carrito</h1>
  <p id="unidades-carrito">${unidades} ${unidades === 1 ? 'unidad' : 'unidades'}</p>
  <table id="carrito">
    <thead>
      <tr><th>Producto</th><th>Precio</th><th>Cantidad</th><th>Subtotal</th><th></th></tr>
    </thead>
    <tbody>${filas}</tbody>
    <tfoot>
      <tr class="totales"><td colspan="3">Subtotal</td><td id="subtotal" data-testid="subtotal-carrito">${esc(pesos(subtotal))}</td><td></td></tr>
      ${filaDescuento}
      <tr class="totales"><td colspan="3">Total</td><td id="total" data-testid="total">${esc(pesos(total))}</td><td></td></tr>
    </tfoot>
  </table>

  <h2>Cupón de descuento</h2>
  <form method="post" action="/carrito/cupon" class="en-linea" id="form-cupon">
    <div>
      <label for="cupon">Código del cupón</label>
      <input type="text" id="cupon" name="cupon" value="${esc(cupon || '')}">
    </div>
    <button type="submit" id="aplicar-cupon">Aplicar cupón</button>
  </form>

  <p style="margin-top:28px"><a href="/checkout" id="ir-al-checkout">Ir al checkout</a></p>`;
}

function login() {
  return `
  <h1>Entrar</h1>
  <form method="post" action="/login" id="form-login">
    <label for="email">Correo electrónico</label>
    <input type="email" id="email" name="email" autocomplete="username">
    <label for="password">Contraseña</label>
    <input type="password" id="password" name="password" autocomplete="current-password">
    <p><button type="submit" id="entrar">Entrar</button></p>
  </form>
  <p><a href="/registro" id="enlace-registro">Crear una cuenta</a></p>`;
}

function registro() {
  return `
  <h1>Crear cuenta</h1>
  <form method="post" action="/registro" id="form-registro">
    <label for="nombre">Nombre completo</label>
    <input type="text" id="nombre" name="nombre" autocomplete="name">
    <label for="email">Correo electrónico</label>
    <input type="email" id="email" name="email" autocomplete="email">
    <label for="password">Contraseña</label>
    <input type="password" id="password" name="password" autocomplete="new-password">
    <p><button type="submit" id="crear-cuenta">Crear cuenta</button></p>
  </form>`;
}

function perfil({ usuario }) {
  return `
  <h1>Mi perfil</h1>
  <p id="email-perfil" data-testid="email-perfil">${esc(usuario.email)}</p>
  <p>Nombre registrado: <strong id="nombre-perfil" data-testid="nombre-perfil">${esc(usuario.nombre)}</strong></p>

  <h2>Datos personales</h2>
  <form method="post" action="/perfil" id="form-perfil">
    <label for="nombre">Nombre completo</label>
    <input type="text" id="nombre" name="nombre" value="${esc(usuario.nombre)}">
    <p><button type="submit" id="guardar-perfil">Guardar</button></p>
  </form>

  <h2>Contraseña</h2>
  <form method="post" action="/perfil/password" id="form-password">
    <label for="password-actual">Contraseña actual</label>
    <input type="password" id="password-actual" name="actual" autocomplete="current-password">
    <label for="password-nuevo">Contraseña nueva</label>
    <input type="password" id="password-nuevo" name="nueva" autocomplete="new-password">
    <p><button type="submit" id="cambiar-password">Cambiar contraseña</button></p>
  </form>`;
}

function checkout({ subtotal, descuento, envio, total, direccion, ciudad }) {
  return `
  <h1>Checkout</h1>
  <table id="resumen">
    <tbody>
      <tr><td>Subtotal</td><td id="subtotal" data-testid="subtotal-checkout">${esc(pesos(subtotal))}</td></tr>
      <tr><td>Descuento</td><td id="descuento">${esc(pesos(descuento))}</td></tr>
      <tr><td>Envío</td><td id="envio" data-testid="envio">${esc(envio === 0 ? 'Gratis' : pesos(envio))}</td></tr>
      <tr><td>Total</td><td id="total" data-testid="total-checkout">${esc(pesos(total))}</td></tr>
    </tbody>
  </table>
  <form method="post" action="/checkout" id="form-checkout">
    <label for="direccion">Dirección de entrega</label>
    <input type="text" id="direccion" name="direccion" value="${esc(direccion || '')}" autocomplete="street-address">
    <label for="ciudad">Ciudad</label>
    <input type="text" id="ciudad" name="ciudad" value="${esc(ciudad || '')}" autocomplete="address-level2">
    <p><button type="submit" id="confirmar-pedido">Confirmar pedido</button></p>
  </form>`;
}

function pedido({ numero, total, mostrarNumero }) {
  return `
  <h1>Pedido confirmado</h1>
  ${mostrarNumero
    ? `<p>Número de pedido: <strong id="numero-pedido" data-testid="numero-pedido">${esc(numero)}</strong></p>`
    : '<p id="sin-numero">Gracias por tu compra.</p>'}
  <p>Total pagado: <span id="total-pedido" data-testid="total-pedido">${esc(pesos(total))}</span></p>
  <p><a href="/pedidos" id="ver-pedidos">Ver mis pedidos</a></p>`;
}

function pedidos({ lista }) {
  if (!lista.length) {
    return `
  <h1>Mis pedidos</h1>
  <p id="sin-pedidos" data-testid="sin-pedidos">Todavía no tienes pedidos.</p>`;
  }
  const filas = lista.map(p => `
    <li class="pedido" data-testid="pedido" data-numero="${esc(p.numero)}">
      <strong class="numero">${esc(p.numero)}</strong> · ${esc(pesos(p.total))} · ${p.unidades} ${p.unidades === 1 ? 'unidad' : 'unidades'}
    </li>`).join('');
  return `
  <h1>Mis pedidos</h1>
  <ul id="historial">${filas}</ul>`;
}

function newsletter({ email, activa }) {
  return `
  <h1>Boletín</h1>
  <p>Estado de la suscripción:
    <strong id="estado-suscripcion" data-testid="estado-suscripcion">${activa ? 'Suscripción activa' : 'Suscripción inactiva'}</strong>
  </p>
  <form method="post" action="/newsletter" id="form-newsletter">
    <label for="email">Correo electrónico</label>
    <input type="email" id="email" name="email" value="${esc(email || '')}">
    <p>
      <label for="acepto" style="display:inline">
        <input type="checkbox" id="acepto" name="acepto" value="si"${activa ? ' checked' : ''}>
        Quiero recibir el boletín
      </label>
    </p>
    <p><button type="submit" id="suscribirme">Suscribirme</button></p>
  </form>`;
}

function contacto() {
  return `
  <h1>Contacto</h1>
  <form method="post" action="/contacto" enctype="multipart/form-data" id="form-contacto">
    <label for="asunto">Asunto</label>
    <input type="text" id="asunto" name="asunto">
    <label for="mensaje-contacto">Mensaje</label>
    <textarea id="mensaje-contacto" name="mensaje" rows="4"></textarea>
    <label for="adjunto">Adjuntar archivo</label>
    <input type="file" id="adjunto" name="adjunto">
    <p><button type="submit" id="enviar-contacto">Enviar</button></p>
  </form>`;
}

// Confirmación del formulario de contacto. El acuse del adjunto NO nombra el
// archivo: el verbo `upload` de la DSL genera un fixture sintético en runtime
// y el spec no conoce su nombre, así que exigirle que lo compare sería
// pedirle lo imposible. Lo comprobable es que la app acuse recibo.
function contactoEnviado({ adjunto }) {
  return `
  <h1>Mensaje enviado</h1>
  ${adjunto
    ? '<p id="adjunto-recibido" data-testid="adjunto-recibido">Adjunto recibido: 1 archivo.</p>'
    : '<p id="sin-adjunto" data-testid="sin-adjunto">Mensaje enviado sin adjuntos.</p>'}
  <p><a href="/contacto" id="nuevo-mensaje">Escribir otro mensaje</a></p>`;
}

function noEncontrado() {
  return `
  <h1>No encontrado</h1>
  <p id="no-encontrado">Esta página no existe.</p>
  <p><a href="/">Volver al catálogo</a></p>`;
}

module.exports = {
  esc, layout, catalogo, detalle, carrito, login, registro, perfil, checkout,
  pedido, pedidos, newsletter, contacto, contactoEnviado, noEncontrado,
};
