import type { Environment, Executability, FindingKind, Prisma, Project, TestRole } from '@prisma/client';
import { matchesScope, parseBaseUrl, type ScopePath } from '../projects/scope';
import { isRequirement } from './document-analysis';
import { analysisSelect, documentAnalysisSignature, metadata, readDocumentSnapshot, type DocumentRecord } from './document-records';
import { IPA_AUTOMATION_THRESHOLD, MISSING_TRACEABLE_REQUIREMENT, UNLINKED_CRITERIA, UNLINKED_SCENARIOS } from './readiness-policy';

type ReadinessProject = Project & { environments: Environment[]; roles: TestRole[] };

// Hallazgo enriquecido: siempre incluye los IDs necesarios para enlazar la
// evidencia del IPA a la fuente concreta (documento, versión, requisito).
// Los dos puntos de entrada (report() y analyze()) deben construir este
// shape antes de llamar a readiness(); no exponemos la forma antigua.
export type ReadinessFinding = {
  id: string;
  kind: FindingKind;
  pendingConfirmation: boolean;
  text: string;
  locator: string | null;
  documentId: string;
  documentFilename: string;
  versionId: string;
  versionNumber: number;
  requirementId: string | null;
  hasCriteria?: boolean;
  // null = el analizador no opinó (histórico, o motor por reglas). No penaliza.
  executability?: Executability | null;
  executabilityReason?: string | null;
};

type AnalysisFindingRow = Prisma.DocumentAnalysisGetPayload<{ select: typeof analysisSelect }>['findings'][number];

export function toReadinessFinding(row: AnalysisFindingRow): ReadinessFinding {
  return {
    id: row.id, kind: row.kind, pendingConfirmation: row.pendingConfirmation,
    text: row.text, locator: row.locator, documentId: row.version.document.id,
    documentFilename: row.version.document.filename, versionId: row.version.id,
    versionNumber: row.version.number, requirementId: row.requirementId,
    hasCriteria: (row.requirement?._count.criteria ?? 0) > 0,
    executability: row.executability, executabilityReason: row.executabilityReason,
  };
}

export function unlinkedScenarioCount(tx: Prisma.TransactionClient, projectId: string) {
  return tx.testScenario.count({ where: { projectId, archivedAt: null, requirementId: null } });
}

export async function currentReadiness(tx: Prisma.TransactionClient, projectId: string) {
  const [project, documents, unlinked] = await Promise.all([
    tx.project.findUniqueOrThrow({ where: { id: projectId }, include: { environments: true, roles: true } }),
    readDocumentSnapshot(tx, projectId),
    unlinkedScenarioCount(tx, projectId),
  ]);
  const analysis = await tx.documentAnalysis.findUnique({
    where: { projectId_signature: { projectId, signature: documentAnalysisSignature(documents) } }, select: analysisSelect,
  });
  return { analysis, ipa: readiness(project, documents, (analysis?.findings ?? []).map(toReadinessFinding), unlinked) };
}

export type Anchor = {
  kind: 'environment' | 'document' | 'version' | 'finding' | 'requirement';
  id: string;
  label: string;
  locator?: string | null;
  documentId?: string;
  versionNumber?: number;
};

type Signal = {
  criterion: string;
  weight: number;
  points: number;
  available: string[];
  missing: string[];
  anchors: Anchor[];
  blocking: boolean;
};

function scoped(environment: Environment) {
  function paths(value: unknown): ScopePath[] {
    return Array.isArray(value) ? value.filter(path => path && typeof path.host === 'string' && typeof path.path === 'string') : [];
  }
  const allowed = paths(environment.allowedPaths);
  if (!environment.baseUrl || !Array.isArray(environment.allowedHosts) || !environment.allowedHosts.length ||
      environment.allowedHosts.some(host => !allowed.some(path => path.host === host))) return false;
  try {
    const base = parseBaseUrl(environment.baseUrl);
    return matchesScope(base, allowed) && !matchesScope(base, paths(environment.excludedPaths));
  } catch {
    return false;
  }
}

function envLabel(env: Environment): string {
  const type = env.type ?? 'ENTORNO';
  const base = env.baseUrl ?? env.id.slice(0, 8);
  return `${type} · ${base}`;
}

function envAnchor(env: Environment): Anchor {
  return { kind: 'environment', id: env.id, label: envLabel(env) };
}

export function readiness(project: ReadinessProject, documents: DocumentRecord[], findings: ReadinessFinding[], unlinkedScenarios = 0) {
  const environments = project.environments;
  const hasEnvironments = environments.length > 0;
  const registered = hasEnvironments && environments.every(env => env.type && env.baseUrl) && !!(project.ownerId || project.ownerLabel);
  const authorized = hasEnvironments && environments.every(env => env.authorizationConfirmed && env.authorizedAt);
  const scopeReady = hasEnvironments && environments.every(scoped);
  const publicAccess = hasEnvironments && environments.every(env => env.accessMode === 'PUBLIC');
  const accessKnown = hasEnvironments && environments.every(env => env.accessMode);
  // Los roles son opt-in: solo cuando el cliente declara al menos uno, la
  // señal "Accesos y permisos" se activa y le exige matriz y referencias.
  // Sin roles declarados la señal queda con peso 0 y no penaliza el score.
  const rolesDeclared = project.roles.length > 0;
  const permissions = rolesDeclared && project.roles.every(role => Array.isArray(role.permissions) && role.permissions.length > 0);
  const references = permissions && project.roles.every(role => role.secretReference);
  const docStates = documents.map(metadata);
  const uploaded = docStates.filter(doc => doc.currentVersion?.uploadedAt).length;
  const processed = docStates.filter(doc => doc.currentVersion?.processedAt).length;
  const validated = docStates.filter(doc => doc.currentVersion?.validatedAt).length;
  const readable = docStates.filter(doc => doc.currentVersion?.processedAt && doc.currentVersion.hasText).length;
  const declared = docStates.filter(doc => doc.state === 'DECLARED').length;
  const verifiable = findings.filter(finding => isRequirement(finding.kind) && !finding.pendingConfirmation).length;
  const ambiguous = findings.filter(finding => isRequirement(finding.kind) && finding.pendingConfirmation).length;
  // Segundo eje. Un requisito bien escrito pero sin verbo del DSL que lo
  // exprese no produce ningún escenario, así que no puede contar como listo:
  // antes sumaba al 100/100 y el fallo aparecía al generar, con el lote ya
  // descartado. MANUAL_ONLY sí cuenta: sale como caso manual, que es un
  // escenario. Null no penaliza, para no mover el puntaje del histórico.
  const unsupported = findings.filter(finding => isRequirement(finding.kind)
    && !finding.pendingConfirmation && finding.executability === 'UNSUPPORTED');
  const manualOnly = findings.filter(finding => isRequirement(finding.kind)
    && !finding.pendingConfirmation && finding.executability === 'MANUAL_ONLY').length;
  const parents = new Set(findings.filter(finding => isRequirement(finding.kind)).map(finding => finding.requirementId));
  const orphanCriteria = findings.filter(finding => finding.kind === 'ACCEPTANCE_CRITERION'
    && (!finding.requirementId || !parents.has(finding.requirementId)));
  const linkedCriteria = new Set(findings.filter(finding => finding.kind === 'ACCEPTANCE_CRITERION'
    && !finding.pendingConfirmation && finding.requirementId).map(finding => finding.requirementId));
  const traceable = findings.some(finding => isRequirement(finding.kind) && !finding.pendingConfirmation
    && finding.requirementId && (finding.hasCriteria || linkedCriteria.has(finding.requirementId)));
  const traceabilityBlockers = [
    ...(orphanCriteria.length ? [UNLINKED_CRITERIA] : []),
    ...(!traceable && !orphanCriteria.length ? [MISSING_TRACEABLE_REQUIREMENT] : []),
    ...(unlinkedScenarios ? [UNLINKED_SCENARIOS] : []),
  ];

  // Anclas para trazabilidad: documentos con problemas, requisitos ambiguos,
  // entornos sin alcance definido. No reemplazan los textos available/missing
  // existentes (los tests y la UI vieja los siguen leyendo), se añaden.
  const unauthorizedEnvs = environments.filter(env => !env.authorizationConfirmed || !env.authorizedAt);
  const docAnchors: Anchor[] = docStates
    .filter(doc => !doc.currentVersion?.processedAt || !doc.currentVersion.hasText || !doc.currentVersion.validatedAt)
    .map(doc => ({
      kind: 'document',
      id: doc.id,
      label: doc.filename,
      documentId: doc.id,
      versionNumber: doc.currentVersion?.number,
    }));
  const ambiguousAnchors: Anchor[] = findings
    .filter(f => isRequirement(f.kind) && f.pendingConfirmation)
    .slice(0, 50)
    .map(f => ({
      kind: 'finding',
      id: f.id,
      label: f.text.slice(0, 140),
      locator: f.locator,
      documentId: f.documentId,
      versionNumber: f.versionNumber,
    }));
  const unsupportedAnchors: Anchor[] = unsupported.slice(0, 50).map((f): Anchor => ({
    kind: 'finding', id: f.id, label: f.text.slice(0, 140), locator: f.locator,
    documentId: f.documentId, versionNumber: f.versionNumber,
  }));
  const scopeAnchors: Anchor[] = environments.filter(env => !scoped(env)).map(envAnchor);
  const accessAnchors: Anchor[] = environments.filter(env => !env.accessMode).map(envAnchor);

  const signals: Signal[] = [
    {
      criterion: 'Aplicación y autorización', weight: 15, points: (registered ? 5 : 0) + (authorized ? 10 : 0),
      available: [...(registered ? ['Aplicación, propietario y entornos declarados.'] : []),
        ...(authorized ? ['Autorización declarada en todos los entornos.'] : [])],
      missing: [...(registered ? [] : ['Completa el propietario, el tipo y la URL de cada entorno.']),
        ...(authorized ? [] : ['Confirma la autorización expresa de todos los entornos.'])],
      anchors: unauthorizedEnvs.map(envAnchor),
      blocking: !authorized,
    },
    // Verificabilidad: antes era "¿hay al menos uno verificable?" (0 o 5).
    // Ahora es proporción de requisitos sin ambigüedad: 5 * verif/(verif+amb).
    // Así un signal con findings pendientes no puede marcar 100% mientras la
    // UI muestra "Aclara los requisitos marcados como pendientes".
    {
      criterion: 'Documentación funcional', weight: 30,
      points: (uploaded ? 5 : 0) + (readable ? 10 : 0)
        + Math.round(5 * Math.max(0, verifiable - unsupported.length) / Math.max(1, verifiable + ambiguous))
        + (validated ? 10 : 0),
      // Solo emitimos como "disponible" lo que realmente tiene un valor > 0.
      // Un contador en 0 no es disponibilidad; el mensaje faltante ya vive
      // en missing[] para la misma señal.
      available: [
        ...(uploaded ? ['Documentos cargados: ' + uploaded] : []),
        ...(processed ? ['Documentos procesados: ' + processed] : []),
        ...(validated ? ['Documentos revisados: ' + validated] : []),
        ...(verifiable ? ['Requisitos verificables: ' + verifiable] : []),
        ...(manualOnly ? ['Requisitos que salen como caso manual: ' + manualOnly] : []),
      ],
      missing: [...(uploaded ? [] : ['Adjunta documentación funcional.']),
        ...(readable ? [] : ['Analiza los archivos y aporta versiones con texto legible.']),
        ...traceabilityBlockers,
        ...(validated ? [] : ['Revisa las fuentes y valida al menos un documento procesado.']),
        ...(ambiguous ? ['Aclara los requisitos marcados como pendientes.'] : []),
        ...(unsupported.length ? ['AutoQA no sabe ejecutar ' + unsupported.length
          + (unsupported.length === 1 ? ' requisito' : ' requisitos')
          + ': revisa los marcados como no soportados y conviértelos en caso manual.'] : [])],
      anchors: [...docAnchors, ...ambiguousAnchors, ...unsupportedAnchors, ...orphanCriteria.slice(0, 50).map((finding): Anchor => ({
        kind: 'finding', id: finding.id, label: finding.text.slice(0, 140), locator: finding.locator,
        documentId: finding.documentId, versionNumber: finding.versionNumber,
      }))],
      blocking: traceabilityBlockers.length > 0,
    },
    {
      criterion: 'Accesos y permisos',
      weight: publicAccess || !rolesDeclared ? 0 : 20,
      points: publicAccess || !rolesDeclared ? 0 : (accessKnown && permissions ? 15 : 0) + (accessKnown && references ? 5 : 0),
      available: publicAccess ? ['No aplica: todos los entornos son públicos.']
        : !rolesDeclared ? ['No aplica: no se han declarado roles.']
        : [...(permissions ? ['Matriz de permisos declarada.'] : []), ...(references ? ['Referencias de acceso declaradas.'] : [])],
      missing: publicAccess || !rolesDeclared ? [] : [
        ...(accessKnown && permissions ? [] : ['Completa los modos de acceso y la matriz de permisos.']),
        ...(references ? [] : ['Identifica las cuentas de prueba mediante referencias externas.']),
      ],
      anchors: accessAnchors,
      blocking: false,
    },
    {
      criterion: 'Alcance y seguridad', weight: 15, points: scopeReady ? 15 : 0,
      available: scopeReady ? ['La URL base de cada entorno queda dentro del alcance declarado.'] : [],
      missing: scopeReady ? [] : ['Define los dominios, las rutas y las exclusiones de cada entorno.'],
      anchors: scopeAnchors,
      blocking: !scopeReady,
    },
  ];

  // Separar bloqueos (fuerzan BLOCKED) de recomendaciones (bajan puntaje).
  const archived = project.status === 'ARCHIVED';
  const blockers: string[] = [...traceabilityBlockers];
  if (archived) blockers.push('El proyecto está archivado.');
  if (!authorized) blockers.push('Faltan autorizaciones de entornos.');
  if (!scopeReady) blockers.push('El alcance de los entornos no está completo.');
  const hints = signals.flatMap(signal => signal.blocking ? [] : signal.missing);

  const denominator = signals.reduce((total, signal) => total + signal.weight, 0);
  const structuralScore = Math.round(100 * signals.reduce((total, signal) => total + signal.points, 0) / denominator);
  const score = traceabilityBlockers.length ? Math.min(structuralScore, IPA_AUTOMATION_THRESHOLD - 1) : structuralScore;
  const status = blockers.length ? 'BLOCKED' : 'ASSESSED';

  return {
    score, status, denominator, signals, verifiable, ambiguous,
    documents: { declared, uploaded, processed, validated },
    recommendations: signals.flatMap(signal => signal.missing),
    blockers, hints,
  };
}
