export const FRAME_REPAIR_FILENAME = 'autoqa-frame-repair.json';

// Qué paso estaba en curso cuando el test falló. NO es un diagnóstico: es el
// dato que el runner no puede deducir del reporte de Playwright, porque el
// mensaje de error trae el locator pero no el ordinal del paso que lo usó.
// Lo consume el proponedor de reparación de selector
// (scenarios/selector-repair-agent.ts), que necesita saber qué paso reescribir.
export const FAILED_STEP_FILENAME = 'autoqa-failed-step.json';

// Los elementos interactivos de la página EN EL MOMENTO DEL FALLO, con
// cuántos elementos resuelve cada pista. Es lo que una persona mira al
// inspeccionar el DOM cuando una prueba falla, y lo que convierte la
// propuesta de locator en una comprobación en vez de una suposición sobre un
// mapa que puede ser de hace meses.
//
// Vive y muere en el directorio de trabajo del run, que se borra al terminar:
// incluye textos y etiquetas visibles, que pueden llevar datos de la persona
// que usa la aplicación. Lo único que se persiste es el locator elegido.
export const LIVE_ELEMENTS_FILENAME = 'autoqa-live-elements.json';

// Extracción del inventario de la página viva, inyectada como texto en el
// spec. Es un gemelo de extractElementInventory() en
// apps/explorer/src/explorer.ts, y tiene que seguir siéndolo: el formato que
// produce lo parsea element-inventory.ts, que es el mismo para los dos
// caminos. La prueba `la extracción en vivo y la del explorer recogen los
// mismos campos` vigila que no se separen.
//
// Duplicado a propósito, no por descuido: el spec es código generado que
// corre en el entorno del cliente y no puede importar de apps/explorer.
//
// Dos diferencias deliberadas con el gemelo del explorer:
//   - Añade `counts`: cuántos elementos de la página resuelve cada pista.
//     Con eso el proponedor descarta lo que no resuelve exactamente uno.
//   - Nada más. En particular NO lee .value, igual que el otro: el
//     inventario es estructural y no debe arrastrar lo que alguien escribió.
const LIVE_INVENTORY_SOURCE = String.raw`
async function captureLiveElements(page: Page) {
  return page.$$eval('button, a[href], input, select, textarea, [role="button"]', nodes => {
    function text(value: string | null | undefined, limit = 80): string | undefined {
      const trimmed = (value ?? '').replace(/\s+/g, ' ').trim();
      return trimmed ? trimmed.slice(0, limit) : undefined;
    }
    function labelFor(el: Element): string | undefined {
      const id = el.getAttribute('id');
      if (id) {
        const associated = document.querySelector('label[for="' + CSS.escape(id) + '"]');
        const fromFor = text(associated?.textContent);
        if (fromFor) return fromFor;
      }
      const fromWrap = text(el.closest('label')?.textContent);
      if (fromWrap) return fromWrap;
      return text(el.getAttribute('aria-label')) ?? text(el.getAttribute('placeholder'));
    }
    // Se compara el valor con getAttribute en vez de meterlo en el selector:
    // así no hay nada que escapar y un valor con comillas o barras no puede
    // romper la consulta ni colarse como sintaxis. El nombre del atributo sí
    // va en el selector, pero sale de una lista fija de este fichero.
    function attributeCount(attribute: string, value: string): number {
      try {
        let total = 0;
        document.querySelectorAll('[' + attribute + ']').forEach(node => {
          if (node.getAttribute(attribute) === value) total += 1;
        });
        return total;
      } catch { return 0; }
    }
    const TESTID_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
    const collected: Array<Record<string, unknown>> = [];
    for (const el of nodes) {
      if (collected.length >= 200) break;
      const tag = el.tagName.toLowerCase();
      let testid: string | undefined; let testidAttr: string | undefined;
      for (const attribute of TESTID_ATTRS) {
        const value = el.getAttribute(attribute);
        if (value) { testid = value; testidAttr = attribute; break; }
      }
      const id = el.getAttribute('id') ?? undefined;
      const name = el.getAttribute('name') ?? undefined;
      const visibleText = tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button'
        ? text((el as HTMLElement).innerText ?? el.textContent) : undefined;
      const label = tag === 'input' || tag === 'select' || tag === 'textarea' ? labelFor(el) : undefined;
      const href = tag === 'a' ? (el.getAttribute('href') ?? undefined) : undefined;
      const type = tag === 'input' ? (el.getAttribute('type') ?? 'text') : undefined;
      if (!testid && !id && !name && !visibleText && !label) continue;
      collected.push({ tag, type, testid, testidAttr, id, name, text: visibleText, label,
        href: text(href, 200), counts: {} });
    }
    // Recuentos. Los de atributo se preguntan al documento entero, porque un
    // duplicado fuera de la lista de elementos interactivos también rompe el
    // locator. Los de texto y etiqueta se cuentan ENTRE LOS RECOGIDOS: es una
    // aproximación de getByText/getByLabel, y se queda corta solo en
    // elementos que no son interactivos, que no son candidatos a reparación.
    for (const row of collected) {
      const counts = row.counts as Record<string, number>;
      if (row.testid && row.testidAttr) counts.testid = attributeCount(row.testidAttr as string, row.testid as string);
      if (row.name) counts.name = attributeCount('name', row.name as string);
      if (row.id) counts.id = attributeCount('id', row.id as string);
      if (row.text) counts.text = collected.filter(other => other.text === row.text).length;
      if (row.label) counts.label = collected.filter(other => other.label === row.label).length;
    }
    return collected;
  });
}
`;

// Código de observación incluido solo en el spec que ejecuta Explorer.
export const FRAME_DIAGNOSTICS_SOURCE = String.raw`
let locatorStep: { step: number; kind: string; target: string } | undefined;
// El paso en curso, para TODOS los pasos. locatorStep se queda en undefined
// cuando el paso está dentro de un iframe o su verbo no acepta frameLocator,
// porque la detección de marco no puede trabajar con él; el ordinal, en
// cambio, sirve igual, y sin esto un fallo dentro de un iframe nunca llegaba
// a tener propuesta de reparación.
let currentStep: number | undefined;
` + LIVE_INVENTORY_SOURCE + String.raw`

function frameInScope(frame: Frame): boolean {
  const url = frame.url();
  if (url === 'about:blank' || url === 'about:srcdoc') {
    const parent = frame.parentFrame();
    return parent !== null && frameInScope(parent);
  }
  return scopeAllowed(new URL(url));
}

async function framePath(frame: Frame): Promise<string[] | null> {
  const path: string[] = [];
  for (let parent = frame.parentFrame(); parent; parent = frame.parentFrame()) {
    if (path.length === 3 || !frameInScope(frame)) return null;
    const element = await frame.frameElement();
    let unique: string | undefined;
    try {
      for (const attribute of ['data-testid', 'id', 'name']) {
        const value = await element.getAttribute(attribute);
        if (!value || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) continue;
        const selector = 'iframe[' + attribute + '="' + value + '"]';
        if (await parent.locator(selector).count() === 1) {
          unique = selector;
          break;
        }
      }
    } finally { await element.dispose(); }
    if (!unique) return null;
    path.unshift(unique);
    frame = parent;
  }
  return path;
}

async function detectFrame(page: Page, failed: NonNullable<typeof locatorStep>) {
  const frames = page.frames();
  if (frames.length < 2 || frames.length > 20) return null;
  const find = (frame: Frame) => {
    if (failed.kind === 'click-text') return frame.getByText(failed.target, { exact: true });
    if (failed.kind === 'expect-text') return frame.getByText(failed.target);
    if (failed.kind === 'fill-label') return frame.getByLabel(failed.target, { exact: true });
    return frame.locator(failed.target);
  };
  const counts = await Promise.all(frames.map(async frame => {
    if (!frameInScope(frame)) throw new Error('Marco fuera de alcance');
    return find(frame).count();
  }));
  const candidate = frames[counts.indexOf(1)];
  if (!candidate?.parentFrame() || counts.reduce((sum, count) => sum + count, 0) !== 1) return null;
  const path = await framePath(candidate);
  return path?.length ? { step: failed.step, frames: path } : null;
}

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  const failed = locatorStep;
  // El paso en curso se registra SIEMPRE, antes de cualquier observación y
  // aunque la página esté cerrada: solo necesita el ordinal, que ya está en
  // memoria. Las dos observaciones que vienen después —inventario en vivo y
  // detección de marco— sí requieren la página viva.
  if (currentStep) {
    try {
      await writeFile('${FAILED_STEP_FILENAME}', JSON.stringify({ step: currentStep }), 'utf8');
    } catch {
      // Sin este archivo el runner no propone reparación de selector; el
      // resultado del test no cambia.
    }
  }
  if (page.isClosed()) return;
  // Inventario de la página viva. Acotado en tiempo como la detección de
  // marco y con el error tragado: es una observación, y una observación
  // incompleta no cambia el resultado del test.
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const live = await Promise.race([
      captureLiveElements(page),
      new Promise<null>(resolve => { liveTimer = setTimeout(() => resolve(null), 3000); }),
    ]);
    if (live && live.length) {
      await writeFile('${LIVE_ELEMENTS_FILENAME}', JSON.stringify(live), 'utf8');
    }
  } catch {
    // Sin inventario en vivo el runner cae al de la exploración.
  } finally {
    clearTimeout(liveTimer);
  }
  // La detección de marco sí necesita el objetivo del paso, no solo su
  // ordinal, así que solo corre para los pasos que lo publicaron.
  if (!failed) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const repair = await Promise.race([
      detectFrame(page, failed),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2000); }),
    ]);
    if (repair) await writeFile('${FRAME_REPAIR_FILENAME}', JSON.stringify(repair), 'utf8');
  } catch {
    // Una observación incompleta no modifica el resultado original.
  } finally {
    clearTimeout(timer);
  }
});
`;
