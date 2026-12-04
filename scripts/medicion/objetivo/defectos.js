'use strict';
// Registro de los 30 defectos sembrados de la app objetivo (Exp 1 · L3).
//
// Es LA fuente de verdad del experimento. Cada entrada empareja un flujo con
// UN defecto de comportamiento, y el manifiesto de medición no puede nombrar
// otros: `app-objetivo.test.cjs` compara las tres listas (este registro, los
// `activo()` del servidor y los mutantCommand del manifiesto) y falla si se
// separan.
//
// Por qué tanto ceremonial para un puñado de strings: si un mutantCommand
// trae un id que el servidor no conoce, la variante arrancaría siendo la
// versión BUENA. El spec pasaría contra ella y el informe lo marcaría como
// FALSO VERDE: "el test no comprueba nada", cuando lo que falló fue el
// manifiesto. Un número equivocado y acusando al sitio equivocado es peor que
// no tener número. Por eso el servidor también se niega a arrancar con un
// --bug que no esté aquí.
//
// Regla de cada defecto (del protocolo, docs/EXPERIMENTS_MEDICION.md):
//   - es de COMPORTAMIENTO, no de compilación ni de arranque;
//   - se observa por la interfaz, sin mirar logs ni base de datos;
//   - rompe el flujo que le toca, y lo rompe de verdad: la prueba de tierra
//     firme comprueba que la invariante del flujo se cumple en la buena y NO
//     se cumple con el defecto activo.

/**
 * @type {Array<{id: string, flujo: string, que: string}>}
 * `flujo` es el id del flujo en el manifiesto; `que` describe el defecto en
 * una línea, como lo leería quien revisa el informe.
 */
const DEFECTOS = [
  // --- Autenticación ---------------------------------------------------
  // El par de login va cruzado a propósito. «Acepta cualquier contraseña» NO
  // rompe el flujo de credenciales válidas —ahí la contraseña es la correcta y
  // el login entra igual—, así que ese defecto le toca al flujo que comprueba
  // el RECHAZO. Un defecto que no rompe su flujo sale en el informe como falso
  // verde y acusa al spec de no comprobar nada.
  { id: 'rechaza-la-password-correcta', flujo: 'login-credenciales-validas',
    que: 'el login rechaza la contraseña correcta y no deja entrar a nadie.' },
  { id: 'acepta-cualquier-password', flujo: 'login-password-incorrecta',
    que: 'el login entra con cualquier contraseña si el correo existe.' },
  { id: 'logout-no-cierra-sesion', flujo: 'logout-cierra-sesion',
    que: 'cerrar sesión redirige a la portada pero deja la sesión viva.' },
  { id: 'registro-ignora-el-nombre', flujo: 'registro-crea-cuenta',
    que: 'el registro guarda la cuenta con el nombre vacío.' },
  { id: 'registro-permite-email-repetido', flujo: 'registro-rechaza-email-repetido',
    que: 'el registro no comprueba si el correo ya existe.' },

  // --- Catálogo y búsqueda ---------------------------------------------
  { id: 'catalogo-se-come-un-producto', flujo: 'catalogo-lista-los-doce-productos',
    que: 'el catálogo descarta el último producto del listado.' },
  { id: 'busqueda-ignora-el-termino', flujo: 'busqueda-filtra-por-nombre',
    que: 'la búsqueda devuelve el catálogo entero, sin filtrar por el término.' },
  { id: 'sin-resultados-muestra-todo', flujo: 'busqueda-sin-resultados-avisa',
    que: 'cuando no hay coincidencias muestra todo el catálogo en vez de avisar.' },
  { id: 'filtro-de-categoria-no-aplica', flujo: 'filtro-por-categoria',
    que: 'el filtro de categoría no se aplica al listado.' },
  { id: 'filtro-se-pierde-en-pagina-2', flujo: 'busqueda-mantiene-el-filtro-al-paginar',
    que: 'al pasar de página se pierde el término de búsqueda.' },
  { id: 'orden-por-precio-invertido', flujo: 'orden-por-precio-ascendente',
    que: 'ordenar por precio ascendente devuelve el orden descendente.' },
  { id: 'detalle-siempre-dice-disponible', flujo: 'detalle-muestra-stock-real',
    que: 'el detalle dice «Disponible» sin mirar el stock real.' },

  // --- Carrito ----------------------------------------------------------
  { id: 'agregar-no-actualiza-el-contador', flujo: 'carrito-agregar-producto',
    que: 'el producto entra al carrito pero el contador de la cabecera se queda en 0.' },
  { id: 'subtotal-ignora-la-cantidad', flujo: 'carrito-subtotal-por-cantidad',
    que: 'el subtotal de la línea cobra una unidad, sea cual sea la cantidad.' },
  { id: 'cambiar-cantidad-no-tiene-efecto', flujo: 'carrito-actualizar-cantidad',
    que: 'cambiar la cantidad de una línea no la cambia.' },
  { id: 'eliminar-no-quita-la-linea', flujo: 'carrito-eliminar-linea',
    que: 'eliminar una línea del carrito no la elimina.' },
  { id: 'el-cupon-no-descuenta', flujo: 'carrito-cupon-valido-descuenta',
    que: 'el cupón válido se acepta y se anuncia, pero descuenta 0.' },
  { id: 'cupon-invalido-descuenta-igual', flujo: 'carrito-cupon-invalido-no-descuenta',
    que: 'el cupón inválido se rechaza por pantalla y aun así aplica el descuento.' },
  { id: 'permite-pedir-mas-del-stock', flujo: 'carrito-respeta-el-stock',
    que: 'el carrito acepta más unidades de las que hay en stock, sin avisar.' },

  // --- Checkout ---------------------------------------------------------
  { id: 'checkout-sin-sesion', flujo: 'checkout-exige-sesion',
    que: 'el checkout se abre sin sesión iniciada.' },
  { id: 'checkout-acepta-direccion-vacia', flujo: 'checkout-exige-direccion',
    que: 'el checkout confirma el pedido con la dirección vacía.' },
  { id: 'envio-gratis-no-se-aplica', flujo: 'checkout-envio-gratis-sobre-el-umbral',
    que: 'cobra el envío aunque el subtotal pase el umbral de envío gratis.' },
  { id: 'confirmacion-sin-numero-de-pedido', flujo: 'checkout-confirma-con-numero-de-pedido',
    que: 'la confirmación no muestra el número de pedido.' },
  { id: 'el-pedido-no-vacia-el-carrito', flujo: 'checkout-vacia-el-carrito',
    que: 'tras confirmar el pedido el carrito sigue con los productos.' },

  // --- Cuenta -----------------------------------------------------------
  { id: 'perfil-no-guarda-el-nombre', flujo: 'perfil-guarda-el-nombre',
    que: 'guardar el perfil no cambia el nombre.' },
  { id: 'el-historial-no-registra-el-pedido', flujo: 'pedidos-aparece-en-el-historial',
    que: 'el pedido confirmado no aparece en el historial.' },
  { id: 'el-cambio-de-contrasena-no-aplica', flujo: 'perfil-cambia-la-contrasena',
    que: 'cambiar la contraseña dice que sí y deja la anterior en vigor.' },

  // --- Varios -----------------------------------------------------------
  { id: 'newsletter-ignora-la-casilla', flujo: 'newsletter-respeta-la-casilla',
    que: 'la suscripción al boletín no mira la casilla: queda inactiva igual.' },
  { id: 'contacto-descarta-el-adjunto', flujo: 'contacto-acepta-adjunto',
    que: 'el formulario de contacto no acusa recibo del archivo adjunto.' },
  { id: 'estado-responde-500', flujo: 'estado-responde-ok',
    que: 'el endpoint de estado contesta 500.' },
];

const IDS = DEFECTOS.map(d => d.id);
const POR_ID = new Map(DEFECTOS.map(d => [d.id, d]));

function existe(id) {
  return POR_ID.has(id);
}

module.exports = { DEFECTOS, IDS, POR_ID, existe };
