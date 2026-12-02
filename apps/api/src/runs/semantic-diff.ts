// Diff semántico de UI entre dos snapshots de accesibilidad.
//
// Un snapshot describe la UI por su estructura semántica: roles ARIA
// (button, link, textbox, heading, main, form, ...) y accessible names, en
// un árbol de profundidad acotada. NO es un diff píxel-a-píxel: lo que
// cambia visualmente pero deja intacta la semántica no dispara ruido.
//
// El motor es puro. Quien capture el snapshot (hoy aún no lo hace el runner
// de Playwright; ver RUNTIME_CONTRACT al final) lo persiste vía
// ScenarioSemanticSnapshot. Cuando llega un snapshot nuevo, se compara con
// el último del mismo (scenarioId, environmentId) y se marcan los pasos del
// escenario afectados para pedir regeneración selectiva.

export const SEMANTIC_ENGINE = 'autoqa-semantic@1';

export const MAX_SNAPSHOT_NODES = 2000;
export const MAX_SNAPSHOT_DEPTH = 12;
export const MAX_NAME_LENGTH = 200;

export type SemanticNode = {
  role: string;
  name?: string;
  level?: number;
  children?: SemanticNode[];
};

export type SemanticSnapshot = {
  engine: typeof SEMANTIC_ENGINE;
  capturedAt: string;
  url?: string;
  root: SemanticNode;
};

export type SemanticNodeRef = {
  role: string;
  name: string | null;
  level?: number;
};

export type SemanticDiff = {
  engine: typeof SEMANTIC_ENGINE;
  added: SemanticNodeRef[];
  removed: SemanticNodeRef[];
  renamed: Array<{ role: string; from: string; to: string }>;
  score: number;
  summary: { previousNodes: number; currentNodes: number };
};

// Normaliza un snapshot crudo recortando profundidad, cantidad y longitud de
// name. Es tolerante: ignora nodos sin role o con role vacío. La forma
// resultante es el input real del diff.
export function normalizeSnapshot(raw: unknown): SemanticSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.engine !== SEMANTIC_ENGINE) return null;
  // Fallback determinista (cadena vacía): `capturedAt` es metadato que se
  // arrastra, no interviene en el diff. Leer el reloj aquí rompería la pureza
  // del motor y su reproducibilidad para una misma entrada.
  const capturedAt = typeof obj.capturedAt === 'string' ? obj.capturedAt : '';
  const url = typeof obj.url === 'string' ? obj.url.slice(0, 500) : undefined;
  const budget = { count: 0 };
  const root = normalizeNode(obj.root, 0, budget);
  if (!root) return null;
  return { engine: SEMANTIC_ENGINE, capturedAt, url, root };
}

function normalizeNode(raw: unknown, depth: number, budget: { count: number }): SemanticNode | null {
  if (!raw || typeof raw !== 'object') return null;
  if (depth > MAX_SNAPSHOT_DEPTH) return null;
  if (budget.count >= MAX_SNAPSHOT_NODES) return null;
  const obj = raw as Record<string, unknown>;
  const role = typeof obj.role === 'string' ? obj.role.trim().toLowerCase() : '';
  if (!role) return null;
  budget.count++;
  const node: SemanticNode = { role };
  if (typeof obj.name === 'string') {
    const name = obj.name.trim().slice(0, MAX_NAME_LENGTH);
    if (name) node.name = name;
  }
  if (typeof obj.level === 'number' && Number.isInteger(obj.level) && obj.level >= 1 && obj.level <= 6) {
    node.level = obj.level;
  }
  const childrenRaw = Array.isArray(obj.children) ? obj.children : [];
  const children: SemanticNode[] = [];
  for (const child of childrenRaw) {
    const normalized = normalizeNode(child, depth + 1, budget);
    if (normalized) children.push(normalized);
    if (budget.count >= MAX_SNAPSHOT_NODES) break;
  }
  if (children.length) node.children = children;
  return node;
}

// Aplana el árbol a un multiset por (role, name, level). Multiset: contamos
// repeticiones para que 3 botones "Eliminar" no se confundan con 1.
function flatten(root: SemanticNode): Map<string, number> {
  const bag = new Map<string, number>();
  const stack: SemanticNode[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    const key = refKey({ role: node.role, name: node.name ?? null, level: node.level });
    bag.set(key, (bag.get(key) ?? 0) + 1);
    if (node.children) for (const child of node.children) stack.push(child);
  }
  return bag;
}

function refKey(ref: SemanticNodeRef): string {
  return JSON.stringify([ref.role, ref.name ?? '', ref.level ?? 0]);
}

function parseKey(key: string): SemanticNodeRef {
  const [role, name, level] = JSON.parse(key) as [string, string, number];
  return { role, name: name || null, level: level || undefined };
}

export function diffSnapshots(previous: SemanticSnapshot | null, current: SemanticSnapshot): SemanticDiff {
  const currentBag = flatten(current.root);
  const previousBag = previous ? flatten(previous.root) : new Map<string, number>();

  const added: SemanticNodeRef[] = [];
  const removed: SemanticNodeRef[] = [];
  for (const [key, count] of currentBag) {
    const prev = previousBag.get(key) ?? 0;
    for (let i = prev; i < count; i++) added.push(parseKey(key));
  }
  for (const [key, count] of previousBag) {
    const curr = currentBag.get(key) ?? 0;
    for (let i = curr; i < count; i++) removed.push(parseKey(key));
  }

  // "Renamed": heurística — para cada role, si el número total de nodos en
  // previous y current coincide pero los names difieren, emparejamos los
  // sobrantes por posición. No pretende ser exacto; sirve para separar
  // "cambió el texto del botón" de "desapareció el botón".
  const renamed: Array<{ role: string; from: string; to: string }> = [];
  const rolesWithRemoved = new Map<string, string[]>();
  const rolesWithAdded = new Map<string, string[]>();
  for (const ref of removed) {
    if (!ref.name) continue;
    const list = rolesWithRemoved.get(ref.role) ?? [];
    list.push(ref.name);
    rolesWithRemoved.set(ref.role, list);
  }
  for (const ref of added) {
    if (!ref.name) continue;
    const list = rolesWithAdded.get(ref.role) ?? [];
    list.push(ref.name);
    rolesWithAdded.set(ref.role, list);
  }
  for (const [role, removedNames] of rolesWithRemoved) {
    const addedNames = rolesWithAdded.get(role) ?? [];
    const pairCount = Math.min(removedNames.length, addedNames.length);
    for (let i = 0; i < pairCount; i++) {
      renamed.push({ role, from: removedNames[i], to: addedNames[i] });
    }
  }

  const previousNodes = [...previousBag.values()].reduce((a, b) => a + b, 0);
  const currentNodes = [...currentBag.values()].reduce((a, b) => a + b, 0);
  const totalChanges = added.length + removed.length;
  const denominator = Math.max(previousNodes, 1);
  const score = Math.round(Math.min(1, totalChanges / denominator) * 100) / 100;

  return {
    engine: SEMANTIC_ENGINE,
    added,
    removed,
    renamed,
    score,
    summary: { previousNodes, currentNodes },
  };
}

// Pasos del escenario cuya ejecución probablemente se ve afectada por el diff.
// Heurística: si un paso referencia un name (role+name o texto) que aparece en
// removed o renamed.from, lo marcamos. No lee el DOM: lee la propia DSL.
//
// Acciones reconocidas por la DSL (ver scenarios/playwright-generator.ts):
//   click-text: <texto>, click-role: <role> <name>, fill: <selector> | <value>,
//   expect-text: <texto>, expect-visible: <selector>, etc.
export function mapDiffToSteps(
  diff: SemanticDiff,
  steps: ReadonlyArray<{ ordinal: number; action: string; data?: string | null }>,
): number[] {
  if (steps.length === 0) return [];
  const needles: Array<{ role?: string; name: string }> = [];
  for (const ref of diff.removed) if (ref.name) needles.push({ role: ref.role, name: ref.name.toLowerCase() });
  for (const change of diff.renamed) needles.push({ role: change.role, name: change.from.toLowerCase() });
  if (needles.length === 0) return [];

  const affected = new Set<number>();
  for (const step of steps) {
    const haystack = (step.action + ' ' + (step.data ?? '')).toLowerCase();
    for (const needle of needles) {
      if (!needle.name) continue;
      if (haystack.includes(needle.name)) {
        affected.add(step.ordinal);
        break;
      }
    }
  }
  return [...affected].sort((a, b) => a - b);
}

export function serializeDiff(diff: SemanticDiff): Record<string, unknown> {
  return {
    engine: diff.engine,
    added: diff.added.map(serializeRef),
    removed: diff.removed.map(serializeRef),
    renamed: diff.renamed.map(r => ({ role: r.role, from: r.from, to: r.to })),
    score: diff.score,
    summary: { ...diff.summary },
  };
}

function serializeRef(ref: SemanticNodeRef): Record<string, unknown> {
  return { role: ref.role, name: ref.name, ...(ref.level ? { level: ref.level } : {}) };
}

// RUNTIME_CONTRACT (fuera de esta entrega):
//   El runner de Playwright debe terminar cada spec con un hook que llame a
//   page.accessibility.snapshot({ interestingOnly: false }) y escriba el
//   árbol como JSON junto a los artefactos del run. El worker lo recoge
//   junto a trace/video, lo pasa a normalizeSnapshot y lo persiste en
//   ScenarioSemanticSnapshot. El diff con el snapshot previo del mismo
//   (scenarioId, environmentId) genera affectedSteps que la UI usa para
//   ofrecer regeneración selectiva.
