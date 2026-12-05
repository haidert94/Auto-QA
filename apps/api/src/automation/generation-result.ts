import type { AgentOutcome } from './agents/agent-types';
import type { NotExecutableRequirement } from './executability-routing';

export type { NotExecutableRequirement };

export type GenerationIssue =
  | 'ai-budget-exhausted'
  | 'ai-unavailable'
  | 'invalid-agent-response'
  | 'no-base-scenarios'
  | 'no-environment'
  | 'missing-traceability'
  | 'missing-assertion'
  | 'no-cases'
  | 'manual-only'
  | 'agent-error'
  | 'coverage-changed';

export type GenerationSummary = {
  totalCreated: number;
  // `missing` son fallos: habia que generar una prueba y no salio.
  // `notExecutable` no lo es: el analisis ya habia dicho que AutoQA no
  // sabe ejecutar ese requisito, asi que no entra en la generacion y no
  // descarta el lote. Son dos listas porque significan cosas distintas.
  coverage?: {
    total: number;
    missing: MissingGenerationRequirement[];
    notExecutable?: NotExecutableRequirement[];
  };
  outcomes: Array<Omit<AgentOutcome, 'errors'> & { errorCount: number; issue?: GenerationIssue }>;
};

export type MissingGenerationRequirement = {
  id: string;
  title: string;
  externalKey?: string | null;
  issue: GenerationIssue;
  type?: string;
};

export function outcomeIssue(errors: string[]): GenerationIssue {
  if (errors.includes('ai-budget-exhausted')) return 'ai-budget-exhausted';
  if (errors.includes('ai-unavailable')) return 'ai-unavailable';
  if (errors.includes('invalid-agent-response')) return 'invalid-agent-response';
  if (errors.includes('compatibility-no-linked-base')) return 'no-base-scenarios';
  if (errors.includes('no-environment-selected')) return 'no-environment';
  if (errors.some(error => /-sin-requisito(?:-verificable)?$/.test(error))) return 'missing-traceability';
  if (errors.some(error => /-sin-(?:asercion|resultado-esperado)$/.test(error))) return 'missing-assertion';
  // Lo ultimo antes de 'agent-error': si ademas hubo fallos de verdad,
  // esos son mas accionables y ya se devolvieron arriba.
  if (errors.some(error => /-solo-manual$/.test(error))) return 'manual-only';
  return errors.length ? 'agent-error' : 'no-cases';
}

/**
 * ¿Quedó algún tipo de prueba exigible sin producir ni un caso?
 *
 * `model: 'not-called'` no cuenta como incompleto: significa que al agente
 * no le quedaba nada que hacer porque todo lo suyo ya estaba cubierto. Es
 * el estado normal del segundo intento, el que solo persigue los huecos; si
 * contara, ese intento fallaría siempre por los tipos ya completos.
 */
export function incompleteGenerationTypes(
  requiredTypes: readonly string[],
  outcomes: readonly Pick<AgentOutcome, 'type' | 'created' | 'model'>[],
): string[] {
  return requiredTypes.filter(type => {
    const outcome = outcomes.find(candidate => candidate.type === type);
    return !outcome || (outcome.created === 0 && outcome.model !== 'not-called');
  });
}

/**
 * Los requisitos que el lote SÍ tenía que dejar cubiertos.
 *
 * El runner comprueba contra esto si se perdió cobertura por una carrera
 * (un escenario que existía al empezar y dejó de existir al confirmar).
 * Los huecos que ya conocíamos no son una carrera y no pueden tirar el
 * lote: se restan, que es justo lo que `missing` enumera.
 */
export function expectedCoverageIds(
  scoped: readonly { id: string }[], missing: readonly { id: string }[],
): Set<string> {
  const expected = new Set(scoped.map(requirement => requirement.id));
  for (const item of missing) expected.delete(item.id);
  return expected;
}

export function summarizeGeneration(outcomes: AgentOutcome[]): GenerationSummary {
  return {
    totalCreated: outcomes.reduce((total, outcome) => total + outcome.created, 0),
    outcomes: outcomes.map(({ errors, ...outcome }) => ({
      ...outcome,
      errorCount: errors.length,
      ...(outcome.created === 0 && outcome.model !== 'not-called' ? { issue: outcomeIssue(errors) } : {}),
    })),
  };
}
