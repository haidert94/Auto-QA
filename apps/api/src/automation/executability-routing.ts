// Enrutado por ejecutabilidad: traduce el juicio del análisis documental
// —«¿sabe AutoQA ejecutar este requisito?»— en a qué agente va cada requisito
// y cuál no va a ninguno.
//
// Hasta ahora ese juicio solo se pintaba en Datos. La generación no lo leía,
// así que un requisito que el propio análisis había marcado como inejecutable
// —descargar un PDF, girar el teléfono— se le mandaba igual al agente
// automatizable, que no podía cubrirlo; y como un solo requisito sin prueba
// descarta el lote entero (ver pipeline-runner), se llevaba por delante todo
// lo que sí había salido bien. El usuario veía «el agente no devolvió casos»
// para algo que el sistema ya sabía de antemano que no podía hacer.
//
// Dos reglas, y las dos importan:
//
// 1. El eje habla SOLO de automatización de navegador con la DSL. El
//    analizador emite su juicio contra el catálogo de verbos (ver
//    VERB_CATALOG en ai-document-analyzer), así que solo vincula a los
//    agentes que producen pasos DSL. Un monitor de disponibilidad, una
//    auditoría Lighthouse o un análisis de accesibilidad no dependen de esos
//    verbos y se ejecutan igual.
// 2. `null` significa «el analizador no opinó», no «inejecutable». Las
//    columnas se añadieron como nulables y sin backfill, así que todo lo
//    analizado antes del eje las tiene vacías. Tratarlas como inejecutables
//    dejaría sin generar proyectos enteros en silencio, que es peor que el
//    problema original.

export type ExecutabilityVerdict = 'AUTOMATABLE' | 'MANUAL_ONLY' | 'UNSUPPORTED';

export type ExecutabilitySource = {
  executability?: ExecutabilityVerdict | null;
  executabilityReason?: string | null;
};

export type RequirementExecutability = {
  executability: ExecutabilityVerdict | null;
  executabilityReason: string | null;
};

// Los agentes que escriben pasos de la DSL en un navegador. Los demás
// (availability, performance, ux) no consultan el catálogo de verbos, así que
// el eje no les aplica.
const DSL_STEP_AGENTS = new Set(['functional_web', 'mobile_emulated', 'compatibility', 'manual']);

const SEVERITY: Record<ExecutabilityVerdict, number> = {
  AUTOMATABLE: 0, MANUAL_ONLY: 1, UNSUPPORTED: 2,
};

/**
 * Juicio de un requisito a partir de sus fuentes. Un requisito puede venir de
 * varios documentos y cada finding trae el suyo.
 *
 * Gana el más restrictivo: basta que UNA fuente nombre una acción que no
 * existe para que el requisito no se pueda automatizar entero, y el motivo
 * que acompaña es el de esa fuente, que es el accionable. Al revés —quedarse
 * con el más permisivo— mandaríamos al agente algo que ya sabemos que no
 * puede, que es justo lo que este módulo viene a evitar.
 */
export function requirementExecutability(
  sources: ReadonlyArray<ExecutabilitySource> | null | undefined,
): RequirementExecutability {
  let verdict: ExecutabilityVerdict | null = null;
  let reason: string | null = null;
  for (const source of sources ?? []) {
    const value = source.executability ?? null;
    if (!value) continue;
    if (verdict === null || SEVERITY[value] > SEVERITY[verdict]) {
      verdict = value;
      reason = source.executabilityReason?.trim() || null;
    }
  }
  return { executability: verdict, executabilityReason: verdict === 'AUTOMATABLE' ? null : reason };
}

/**
 * ¿Este agente puede hacerse cargo de un requisito con este juicio?
 *
 * - Los agentes que no escriben pasos DSL aceptan cualquier cosa.
 * - UNSUPPORTED no lo acepta nadie.
 * - MANUAL_ONLY solo lo acepta el agente manual.
 * - AUTOMATABLE y `null` se comportan como siempre.
 */
export function agentAcceptsRequirement(
  type: string, executability: ExecutabilityVerdict | null | undefined,
): boolean {
  if (!DSL_STEP_AGENTS.has(type)) return true;
  const verdict = executability ?? 'AUTOMATABLE';
  if (verdict === 'UNSUPPORTED') return false;
  if (verdict === 'MANUAL_ONLY') return type === 'manual';
  return true;
}

/**
 * ¿Le toca este requisito al agente manual por su ejecutabilidad, al margen
 * de la categoría que el documento declare?
 *
 * Sí: el documento puede haber listado el requisito como funcional y el
 * análisis haber concluido después que el navegador no puede comprobarlo.
 * Si respetáramos la categoría declarada, el requisito no sería elegible
 * para ningún agente y saldría del alcance con un motivo falso («el
 * proyecto no genera casos manuales») cuando sí los genera.
 */
export function belongsToManualAgent(
  type: string, executability: ExecutabilityVerdict | null | undefined,
): boolean {
  return type === 'manual' && executability === 'MANUAL_ONLY';
}

/**
 * ¿Hay algún motivo de ejecutabilidad para dejar este requisito fuera de la
 * generación? Devuelve null cuando no lo hay.
 *
 * `aceptadoPorAlgunAgente` lo decide quien llama, porque depende de qué tipos
 * seleccionó el proyecto y de qué documentos alimentan cada tipo. Aquí solo
 * se exige la segunda mitad: que la causa sea el eje y no otra cosa. Un
 * requisito que se quedó sin agente por cualquier otro motivo sigue siendo un
 * fallo de cobertura y tiene que seguir saliendo como tal.
 */
export function excludedForExecutability(
  requirement: { executability?: ExecutabilityVerdict | null }, aceptadoPorAlgunAgente: boolean,
): NotExecutableRequirement['reason'] | null {
  if (aceptadoPorAlgunAgente) return null;
  if (requirement.executability === 'UNSUPPORTED') return 'unsupported';
  if (requirement.executability === 'MANUAL_ONLY') return 'manual-not-available';
  return null;
}

export type NotExecutableRequirement = {
  id: string;
  title: string;
  externalKey?: string | null;
  /**
   * `unsupported`: el análisis no encontró forma de comprobarlo con las
   * acciones disponibles. `manual-not-available`: una persona sí podría,
   * pero el proyecto no genera casos manuales para este requisito, sea
   * porque no los seleccionó o porque ningún documento del tipo manual lo
   * alimenta.
   */
  reason: 'unsupported' | 'manual-not-available';
  detail?: string | null;
};
