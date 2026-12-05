'use strict';
// Datos sembrados de la app objetivo. Fijos y de solo lectura.
//
// Nada aquí cambia durante una corrida, y eso es deliberado: el arnés levanta
// la variante buena UNA vez y le pasa los 30 specs seguidos (ver measure() en
// exp1-l3.cjs). Si agregar al carrito descontara stock, el flujo que comprueba
// «quedan 2 unidades» mediría un número distinto según el orden en que
// Playwright corriera los specs, y un reintento cambiaría el resultado. Ese
// tipo de ruido en una medición es indistinguible de un spec malo.
//
// Todo el estado que sí cambia (carrito, sesión, pedidos, usuarios nuevos)
// vive por sesión, atado a la cookie, así que cada spec corre en su propio
// mundo aunque comparta el proceso.

// Precios en pesos colombianos, sin decimales.
//
// Los textos no son decorado: la búsqueda mira el nombre Y la descripción, y
// los flujos dependen de cuántos productos casa cada término. Hoy:
//   «casco»     → 2  (los dos cascos, por nombre)
//   «aluminio»  → 7  (por descripción; siete pasan de una página, que es lo
//                     que hace medible el flujo de paginación con filtro)
//   «patineta»  → 0  (el aviso de «sin resultados»)
// Cambiar un nombre o una descripción puede mover esas cuentas y dejar sin
// sentido el criterio de aceptación del flujo. app-objetivo.test.cjs las fija.
const PRODUCTOS = [
  { id: 'p1', nombre: 'Casco Urbano Vértice', categoria: 'cascos', precio: 189000, stock: 5,
    descripcion: 'Carcasa de aluminio y espuma de alta densidad.' },
  { id: 'p2', nombre: 'Casco Infantil Bruma', categoria: 'cascos', precio: 98000, stock: 3,
    descripcion: 'Talla pequeña con correa reflectiva.' },
  { id: 'p3', nombre: 'Luz Delantera Faro 600', categoria: 'luces', precio: 75000, stock: 12,
    descripcion: 'Cuerpo de aluminio, 600 lúmenes y batería recargable.' },
  { id: 'p4', nombre: 'Luz Trasera Rubí', categoria: 'luces', precio: 42000, stock: 20,
    descripcion: 'Tres modos de destello y clip para el sillín.' },
  { id: 'p5', nombre: 'Cadena Acero Nueve', categoria: 'transmision', precio: 65000, stock: 8,
    descripcion: 'Nueve velocidades, pasadores de aluminio tratado.' },
  { id: 'p6', nombre: 'Piñón Trece Dientes', categoria: 'transmision', precio: 38000, stock: 2,
    descripcion: 'Trece dientes mecanizados en aluminio.' },
  { id: 'p7', nombre: 'Llanta Todoterreno 29', categoria: 'llantas', precio: 145000, stock: 6,
    descripcion: 'Aro de aluminio con labrado agresivo.' },
  { id: 'p8', nombre: 'Llanta Urbana 700', categoria: 'llantas', precio: 132000, stock: 4,
    descripcion: 'Aro de aluminio y banda antipinchazos.' },
  { id: 'p9', nombre: 'Bomba de Pie Ciclón', categoria: 'taller', precio: 88000, stock: 7,
    descripcion: 'Base de aluminio y manómetro analógico.' },
  { id: 'p10', nombre: 'Kit de Parches Remiendo', categoria: 'taller', precio: 15000, stock: 30,
    descripcion: 'Ocho parches, lija y pegante.' },
  { id: 'p11', nombre: 'Guantes Media Palma', categoria: 'ropa', precio: 54000, stock: 9,
    descripcion: 'Gel en la palma y cierre de velcro.' },
  { id: 'p12', nombre: 'Maillot Ladera', categoria: 'ropa', precio: 119000, stock: 1,
    descripcion: 'Tela técnica con tres bolsillos traseros.' },
];

const CATEGORIAS = [
  { valor: 'cascos', etiqueta: 'Cascos' },
  { valor: 'luces', etiqueta: 'Luces' },
  { valor: 'transmision', etiqueta: 'Transmisión' },
  { valor: 'llantas', etiqueta: 'Llantas' },
  { valor: 'taller', etiqueta: 'Taller' },
  { valor: 'ropa', etiqueta: 'Ropa' },
];

// Cuentas sembradas. Las contraseñas son de una app de pruebas que solo existe
// para medir el generador: no hay datos reales detrás, y el repositorio no
// guarda ninguna credencial de ningún servicio real (ver AGENTS.md). El
// registro de usuarios nuevos NO toca esta lista: cada sesión guarda los suyos.
const USUARIOS_SEMILLA = [
  { email: 'ana@pedal.test', password: 'Vuelta2026', nombre: 'Ana Ruiz' },
  { email: 'beto@pedal.test', password: 'Cadena2026', nombre: 'Beto Salas' },
];

const CUPONES = { PEDAL10: 0.10 };

const ENVIO = { costo: 12000, umbralGratis: 150000 };

const POR_PAGINA = 6;

const PRODUCTOS_POR_ID = new Map(PRODUCTOS.map(p => [p.id, p]));

function etiquetaCategoria(valor) {
  const encontrada = CATEGORIAS.find(c => c.valor === valor);
  return encontrada ? encontrada.etiqueta : valor;
}

// Formato colombiano con punto de miles, el mismo en toda la app. Los specs
// comparan texto, así que una sola función evita que la portada diga
// "189.000" y el carrito "189000" por un descuido.
//
// A mano y no con toLocaleString('es-CO'): el formato de Intl depende de los
// datos ICU del Node que levante la variante, y si la buena y la mutante se
// sirven con builds distintos, el separador cambiaría y el spec fallaría por
// el motivo equivocado. Aquí el separador es el mismo siempre.
function pesos(valor) {
  return '$ ' + String(Math.round(valor)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// Sin tildes y en minúsculas, para que buscar «pinon» encuentre «Piñón». Que
// la búsqueda sea tolerante quita del medio una fuente de fallos que no dice
// nada del generador: si el modelo escribe el término sin tilde, lo que
// mediríamos es el teclado, no el razonamiento.
function normaliza(texto) {
  return String(texto ?? '').normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
}

module.exports = {
  PRODUCTOS, PRODUCTOS_POR_ID, CATEGORIAS, USUARIOS_SEMILLA, CUPONES, ENVIO,
  POR_PAGINA, etiquetaCategoria, pesos, normaliza,
};
