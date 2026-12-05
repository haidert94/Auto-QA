// Metadatos y parse/serialize de la DSL de acción ejecutable de un paso.
// Un paso ejecutable es `verbo: objetivo` con datos opcionales tras ` | `,
// p. ej. `fill: #email | user@test.com`. El generador Playwright
// (playwright-generator.ts) consume exactamente este formato; aquí lo
// describimos para que un editor visual lo construya sin escribir el string.
//
// IMPORTANTE: este módulo NO importa el generador a propósito, para que pueda
// usarse en el cliente web sin arrastrar node:crypto. La dirección es la
// contraria: el generador importa de aquí, así que esta es la única fuente de
// verdad sobre qué verbo lleva dato. La sincronía con PLAYWRIGHT_OPERATIONS se
// verifica en step-dsl.test.cjs, y que el generador respete el dato de cada
// verbo, en step-dsl.test.cjs también (ver DSL_REQUIRED_DATA_VERBS).
//
// `needsData` significa "este verbo usa el segmento tras ' | '", no "es
// obligatorio". Dos verbos lo tienen opcional (`dataOptional`) porque admiten
// dos formas igual de válidas:
//   press: Enter               → pulsa la tecla donde esté el foco
//   press: #buscador | Enter   → la pulsa sobre ese elemento
//   expect-text: Pedido listo  → ese texto se ve en algún sitio de la página
//   expect-text: .ok | Pedido listo → ESE elemento contiene ese texto

export type DslVerb = {
  verb: string;
  label: string;        // etiqueta en español para la UI
  targetHint: string;   // qué poner en el objetivo
  needsData: boolean;   // si usa el segmento tras " | "
  dataOptional?: boolean; // si el verbo también funciona sin ese segmento
  dataHint?: string;
};

// Verbos soportados con su descripción de UI. El orden es el de uso típico.
export const DSL_VERBS: DslVerb[] = [
  { verb: 'navigate', label: 'Navegar a', targetHint: 'ruta relativa (/login)', needsData: false },
  { verb: 'click', label: 'Clic en selector', targetHint: 'selector CSS', needsData: false },
  { verb: 'click-text', label: 'Clic en texto', targetHint: 'texto visible', needsData: false },
  { verb: 'fill', label: 'Rellenar campo', targetHint: 'selector CSS', needsData: true, dataHint: 'valor a escribir' },
  { verb: 'fill-label', label: 'Rellenar por etiqueta', targetHint: 'etiqueta del campo', needsData: true, dataHint: 'valor a escribir' },
  { verb: 'press', label: 'Pulsar tecla', targetHint: 'selector CSS, o la tecla si se deja el dato vacío', needsData: true, dataOptional: true, dataHint: 'tecla (Enter, Tab)' },
  { verb: 'check', label: 'Marcar casilla', targetHint: 'selector CSS', needsData: false },
  { verb: 'uncheck', label: 'Desmarcar casilla', targetHint: 'selector CSS', needsData: false },
  { verb: 'select', label: 'Elegir opción', targetHint: 'selector del <select>', needsData: true, dataHint: 'valor de la opción' },
  { verb: 'select-label', label: 'Elegir por etiqueta', targetHint: 'etiqueta del <select>', needsData: true, dataHint: 'texto de la opción' },
  { verb: 'hover', label: 'Pasar el cursor', targetHint: 'selector CSS', needsData: false },
  { verb: 'hover-text', label: 'Pasar el cursor sobre texto', targetHint: 'texto visible', needsData: false },
  { verb: 'scroll-into-view', label: 'Desplazar hasta', targetHint: 'selector CSS', needsData: false },
  { verb: 'drag-to', label: 'Arrastrar a', targetHint: 'selector origen', needsData: true, dataHint: 'selector destino' },
  { verb: 'upload', label: 'Subir archivo', targetHint: 'selector del input', needsData: true, dataHint: 'fixture:<tipo> con tipo png, jpg, pdf, txt, csv o json' },
  { verb: 'open-tab', label: 'Abrir pestaña', targetHint: 'selector que abre la pestaña', needsData: true, dataHint: 'nombre lógico (minúsculas, 1-31, p. ej. detalle)' },
  { verb: 'close-tab', label: 'Cerrar pestaña', targetHint: 'nombre lógico', needsData: false },
  { verb: 'expect-text', label: 'Comprobar texto', targetHint: 'selector CSS, o el texto si se deja el dato vacío', needsData: true, dataOptional: true, dataHint: 'texto esperado' },
  { verb: 'expect-url', label: 'Comprobar URL', targetHint: 'URL o ruta esperada', needsData: false },
  { verb: 'expect-visible', label: 'Comprobar visible', targetHint: 'selector CSS', needsData: false },
  { verb: 'expect-hidden', label: 'Comprobar oculto', targetHint: 'selector CSS', needsData: false },
  { verb: 'expect-checked', label: 'Comprobar marcado', targetHint: 'selector CSS', needsData: false },
  { verb: 'expect-http-ok', label: 'Comprobar HTTP 2xx', targetHint: 'ruta a verificar', needsData: false },
];

const VERB_SET = new Set(DSL_VERBS.map(v => v.verb));

export type ParsedDsl = { verb: string; target: string; data: string } | null;

// Parte `verbo: objetivo | datos`. Devuelve null si el verbo no es de la DSL
// (p. ej. un paso en lenguaje natural Gherkin).
export function parseDslAction(action: string): ParsedDsl {
  const idx = action.indexOf(':');
  if (idx < 0) return null;
  const verb = action.slice(0, idx).trim().toLowerCase();
  if (!VERB_SET.has(verb)) return null;
  const rest = action.slice(idx + 1).trim();
  const sep = rest.indexOf(' | ');
  if (sep >= 0) return { verb, target: rest.slice(0, sep).trim(), data: rest.slice(sep + 3).trim() };
  return { verb, target: rest, data: '' };
}

export function buildDslAction(parts: { verb: string; target: string; data?: string }): string {
  const verb = parts.verb.trim().toLowerCase();
  const target = parts.target.trim();
  const data = (parts.data ?? '').trim();
  const base = `${verb}: ${target}`;
  return data ? `${base} | ${data}` : base;
}

export function isDslVerb(verb: string): boolean {
  return VERB_SET.has(verb.trim().toLowerCase());
}

// Verbos que usan el segmento tras " | ". El generador rescata ese segmento
// para todos ellos; antes solo lo hacía para fill/fill-label y los otros
// cinco acababan con el separador pegado al selector.
export const DSL_DATA_VERBS: ReadonlySet<string> = new Set(
  DSL_VERBS.filter(v => v.needsData).map(v => v.verb),
);

// Los que no tienen forma válida sin dato. Sin él no hay código que emitir:
// selectOption(''), dragTo(locator('')) o un upload sin fixture no son un
// spec más flojo, son un spec que falla. Quien prepara la automatización
// rechaza el paso antes de generarlo.
export const DSL_REQUIRED_DATA_VERBS: ReadonlySet<string> = new Set(
  DSL_VERBS.filter(v => v.needsData && !v.dataOptional).map(v => v.verb),
);

export function dslDataHint(verb: string): string | undefined {
  return DSL_VERBS.find(v => v.verb === verb.trim().toLowerCase())?.dataHint;
}
