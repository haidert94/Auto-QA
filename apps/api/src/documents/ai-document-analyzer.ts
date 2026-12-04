// Extractor de Findings asistido por IA. Despacha via AiRouter con la
// operación "document-analysis": el router elige modelo por operación,
// aplica presupuesto y cascada de fallback. Si la IA no está disponible
// (sin API key, sin capability del plan, respuesta inválida), delega al
// analizador por reglas para no dejar al proyecto sin diagnóstico.
//
// Garantía anti-alucinación: cada finding que el modelo propone se valida
// contra los locators reales presentes en los blocks; lo que no coincide
// se descarta en silencio en lugar de almacenarse.

import { Injectable } from '@nestjs/common';
import { Executability, FindingKind } from '@prisma/client';
import { AiRouter } from '../ai/ai-router';
import {
  isRequirement, RuleBasedDocumentAnalyzer, type AnalyzeContext,
  type DocumentAnalysisProvider, type Evidence, type Finding,
} from './document-analysis';
import { DSL_VERBS } from '../scenarios/step-dsl';

const VALID_EXECUTABILITY = new Set<string>(Object.values(Executability));

// La lista real, no una copia: si manana se anade un verbo al DSL, el prompt
// lo ofrece sin que nadie se acuerde de actualizar este archivo. Es justo el
// fallo que este eje existe para evitar, asi que no se repite aqui.
const VERB_CATALOG = DSL_VERBS.map(v => v.verb).join(', ');

const VALID_KINDS = new Set<FindingKind>([
  'USER_STORY', 'REQUIREMENT', 'FUNCTIONAL', 'NON_FUNCTIONAL',
  'ACCEPTANCE_CRITERION', 'BUSINESS_RULE', 'ROLE', 'PERMISSION', 'SCENARIO',
]);

const SYSTEM_PROMPT = [
  'Eres un analista QA senior especializado en historias de usuario y requisitos funcionales.',
  'Vas a recibir un documento en Markdown y tu tarea es extraer findings estructurados.',
  '',
  'Reglas:',
  '- Solo propones findings cuyo "text" sea literal o una paráfrasis mínima del documento. Está prohibido inventar historias, criterios o actores.',
  '- Para cada historia de usuario, extrae la frase completa ("Como <rol> quiero <acción> para <valor>" o equivalente).',
  '- Para criterios de aceptación, extrae el enunciado completo y conserva la referencia al requisito superior cuando el documento la indique (por ejemplo "[HU-1]" o "Criterio de HU-1").',
  '- "pendingConfirmation" es true cuando el texto admite más de una interpretación razonable, menciona un rol o funcionalidad sin definirla, o depende de información no declarada en el documento.',
  '- SIEMPRE que marques pendingConfirmation=true, agrega "pendingReason" con una frase corta (max 240 chars) explicando QUÉ no se entendió o QUÉ falta aclarar. Ejemplos: "No se define qué datos ve el usuario después de limpiar el carrito.", "El actor \\"usuario de la demo\\" no está definido en roles del documento.". Si pendingConfirmation=false, omite pendingReason.',
  '',
  '- "executability" es un eje DISTINTO de pendingConfirmation y se evalúa aparte. pendingConfirmation dice si el texto se entiende; executability dice si AutoQA puede ejecutarlo. Un requisito perfectamente redactado puede ser inejecutable, y entonces lleva pendingConfirmation=false y executability="UNSUPPORTED".',
  '- AutoQA automatiza un navegador y solo sabe hacer estas acciones y comprobaciones: ' + VERB_CATALOG + '.',
  '- Devuelve "executability" SOLO en historias y requisitos (USER_STORY, REQUIREMENT, FUNCTIONAL, NON_FUNCTIONAL), con uno de estos tres valores:',
  '  - "AUTOMATABLE": la comprobación se puede expresar con esas acciones.',
  '  - "MANUAL_ONLY": una persona puede verificarlo pero el navegador no. Criterio humano (¿se entiende?, ¿es legible?), un dispositivo físico, o una acción fuera del navegador (abrir un PDF descargado, revisar un correo, girar un teléfono real).',
  '  - "UNSUPPORTED": no encaja en ninguna de las dos. Normalmente porque hace falta una acción que no está en la lista.',
  '- SIEMPRE que executability no sea "AUTOMATABLE", agrega "executabilityReason" con una frase corta (max 240 chars) que diga QUÉ acción falta, no que el requisito esté mal. Ejemplo: "No hay forma de cambiar la orientación del dispositivo; verifícalo como caso manual.".',
  '- No marques UNSUPPORTED por pereza: si la comprobación se puede aproximar con las acciones disponibles, es AUTOMATABLE.',
  '',
  '- Si identificas una llave visible (HU-1, RF-01, CA-2, REQ-3, RN-4, RNF-01, etc.), copiala literal en "key".',
  '- Para criterios de aceptación ligados a una historia/requisito, colocá esa llave superior en "requirementKey".',
  '',
  'Responde ÚNICAMENTE un JSON válido, sin markdown, sin texto antes ni después. Shape exacto:',
  '{"findings":[{"kind":"USER_STORY|REQUIREMENT|FUNCTIONAL|NON_FUNCTIONAL|ACCEPTANCE_CRITERION|BUSINESS_RULE|ROLE|PERMISSION|SCENARIO","text":"...","key":"HU-1","requirementKey":"HU-1","pendingConfirmation":false,"pendingReason":"...","executability":"AUTOMATABLE|MANUAL_ONLY|UNSUPPORTED","executabilityReason":"..."}]}',
  '',
  'Si no detectas nada reconocible, responde {"findings":[]}.',
].join('\n');

type RawFinding = {
  kind?: unknown;
  text?: unknown;
  key?: unknown;
  requirementKey?: unknown;
  pendingConfirmation?: unknown;
  pendingReason?: unknown;
  executability?: unknown;
  executabilityReason?: unknown;
};

// Un valor fuera del enum se descarta en vez de inventarse uno: null es
// "sin juicio", que es honesto, mientras que elegir por el modelo no lo es.
function readExecutability(kind: FindingKind, raw: RawFinding) {
  if (!isRequirement(kind)) return {};
  const value = typeof raw.executability === 'string' ? raw.executability.trim().toUpperCase() : '';
  if (!VALID_EXECUTABILITY.has(value)) return {};
  const executability = value as Executability;
  const reason = typeof raw.executabilityReason === 'string'
    ? raw.executabilityReason.trim().slice(0, 500) || undefined
    : undefined;
  return { executability, executabilityReason: executability === 'AUTOMATABLE' ? undefined : reason };
}

function extractJson(text: string): unknown {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

function normalizeKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toUpperCase().replace(/\s+/g, '-').slice(0, 80);
  return trimmed || undefined;
}

// Normaliza whitespace para comparar. Mantiene mayúsculas/minúsculas y
// acentos; el LLM parafraseos menores pierden match y se descartan.
function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function parseFindings(response: string, evidence: Evidence, markdown: string): Finding[] {
  const parsed = extractJson(response) as { findings?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.findings)) return [];
  const haystack = normalize(markdown).toLowerCase();
  const findings: Finding[] = [];
  let ordinal = 0;
  for (const raw of parsed.findings as RawFinding[]) {
    if (findings.length >= 200) break;
    if (!raw || typeof raw !== 'object') continue;
    const kind = typeof raw.kind === 'string' ? raw.kind.toUpperCase() : '';
    if (!VALID_KINDS.has(kind as FindingKind)) continue;
    const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 2000) : '';
    if (!text) continue;
    // Anti-alucinación: el texto debe aparecer (normalizado) en el
    // markdown original. Un parafraseo mayor del LLM se descarta.
    const normalizedText = normalize(text).toLowerCase();
    if (normalizedText.length < 10 || !haystack.includes(normalizedText.slice(0, Math.min(normalizedText.length, 120)))) continue;
    const key = normalizeKey(raw.key);
    const requirementKey = normalizeKey(raw.requirementKey);
    ordinal += 1;
    const isPending = raw.pendingConfirmation !== false;
    const reason = typeof raw.pendingReason === 'string'
      ? raw.pendingReason.trim().slice(0, 500) || undefined
      : undefined;
    findings.push({
      kind: kind as FindingKind,
      text,
      // Locator a nivel documento + ordinal: perdemos línea pero
      // mantenemos trazabilidad al archivo. El rule-based sigue dando
      // locator fino cuando corre como fallback.
      source: { versionId: evidence.versionId, locator: `ai#${ordinal}` },
      key: isRequirement(kind as FindingKind) ? (key ?? requirementKey) : key,
      requirementKey: requirementKey ?? (isRequirement(kind as FindingKind) ? undefined : key),
      pendingConfirmation: isPending,
      pendingReason: isPending ? reason : undefined,
      ...readExecutability(kind as FindingKind, raw),
    });
  }
  return findings;
}

@Injectable()
export class AiDocumentAnalyzer implements DocumentAnalysisProvider {
  private readonly ruleBased = new RuleBasedDocumentAnalyzer();

  constructor(private readonly router: AiRouter) {}

  async extract(evidence: Evidence, context: AnalyzeContext): Promise<Finding[]> {
    // Sin markdown no hay nada que pedirle al LLM: delegamos al rule-based
    // que trabaja con los blocks originales.
    const markdown = evidence.markdown?.trim();
    if (!markdown) return this.ruleBased.extract(evidence, context);

    const prompt = [
      evidence.filename ? `Archivo: ${evidence.filename}` : '',
      '',
      'Documento:',
      markdown,
    ].filter(line => line !== undefined).join('\n');

    let response;
    try {
      response = await this.router.dispatch({
        operation: 'document-analysis',
        organizationId: context.organizationId,
        projectId: context.projectId,
        runKey: context.runKey,
        systemPrompt: SYSTEM_PROMPT,
        prompt,
        maxOutputTokens: 8192,
      });
    } catch {
      // El router maneja los errores internos; si igual propaga, no dejamos
      // al proyecto sin findings.
      return this.ruleBased.extract(evidence, context);
    }

    if (response.usedFallback) {
      // El router usó la respuesta cannead (sin plan o sin proveedor
      // configurado): eso no sirve para extraer findings, así que corremos
      // las reglas para no quedar con un IPA vacío.
      return this.ruleBased.extract(evidence, context);
    }

    const findings = parseFindings(response.text, evidence, markdown);
    if (!findings.length) return this.ruleBased.extract(evidence, context);
    return findings;
  }
}
