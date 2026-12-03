import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const POLICY = 'claude-city-release/v1';
const checks = ['dependencies', 'secrets', 'static-analysis', 'sbom', 'provenance', 'web-controls'];
const gitSha = /^[a-f0-9]{40}$/u;
const sha256 = /^[a-f0-9]{64}$/u;
const artifactDigest = /^sha256:[a-f0-9]{64}$/u;
const positive = (value) => Number.isSafeInteger(value) && value > 0;

export async function auditDependencies(report, catalog, advisory) {
  const counts = report?.metadata?.vulnerabilities;
  if (report?.error || report?.auditReportVersion !== 2 || !counts ||
      !report.vulnerabilities || !Array.isArray(catalog?.vulnerabilities) || catalog.vulnerabilities.length === 0 ||
      !['info', 'low', 'moderate', 'high', 'critical', 'total'].every((key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0) ||
      Object.keys(report.vulnerabilities).length !== counts.total) throw new Error('La auditoría npm o el catálogo KEV no son verificables.');
  if (counts.critical || counts.high) throw new Error('Dependencias de producción con hallazgos altos o críticos.');

  const kev = new Set(catalog.vulnerabilities.map((entry) => entry.cveID));
  const refs = new Set();
  for (const item of Object.values(report.vulnerabilities)) {
    if (!Array.isArray(item.via) || !item.via.length) throw new Error('La auditoría npm no identifica la procedencia de un aviso.');
    for (const cause of item.via) {
      if (typeof cause === 'string' && Object.hasOwn(report.vulnerabilities, cause)) continue;
      const link = /^https:\/\/github\.com\/advisories\/(GHSA-[\w-]+)$/iu.exec(cause?.url ?? '');
      if (!link) throw new Error('Hay avisos que requieren revisión de correspondencia con KEV.');
      refs.add(link[1].toUpperCase());
    }
  }
  if (counts.total && !refs.size) throw new Error('No se identificaron los avisos de las dependencias afectadas.');
  for (const ref of refs) {
    const response = await advisory(ref);
    if (response?.ghsa_id?.toUpperCase() !== ref || !Array.isArray(response.identifiers)) {
      throw new Error('No se pudo verificar un aviso de dependencias.');
    }
    if (response.identifiers.some(({ type, value }) => type === 'CVE' && kev.has(value))) {
      throw new Error('Una dependencia de producción coincide con el catálogo KEV.');
    }
  }
  return counts.total;
}

export function assessCodeQL(files) {
  if (!files.length) throw new Error('CodeQL debe generar al menos un informe SARIF.');
  let count = 0;
  for (const file of files) {
    if (file?.version !== '2.1.0' || !Array.isArray(file.runs) || !file.runs.length) {
      throw new Error('Informe CodeQL inválido.');
    }
    for (const run of file.runs) {
      if (run.tool?.driver?.name !== 'CodeQL' || !Array.isArray(run.results)) throw new Error('La ejecución CodeQL está incompleta.');
      const rules = new Map([run.tool.driver, ...(run.tool.extensions ?? [])].flatMap((tool) =>
        (tool.rules ?? []).map((rule) => [rule.id, rule.properties ?? {}])));
      for (const result of run.results) {
        const rule = rules.get(result.ruleId);
        if (!rule) throw new Error('Un hallazgo de CodeQL carece de su regla verificable.');
        const severity = Number(rule['security-severity']);
        const isSecurity = Object.hasOwn(rule, 'security-severity') || rule.tags?.includes('security');
        if (isSecurity && (!Number.isFinite(severity) || severity >= 7)) {
          throw new Error('CodeQL detectó un hallazgo de seguridad alto, crítico o sin clasificación.');
        }
        if (isSecurity) count++;
      }
    }
  }
  return count;
}

// Hallazgos de calidad: los que CodeQL no marca como de seguridad. La política
// de publicación (assessCodeQL) se define sobre la severidad de seguridad y no
// los mira, así que este control vive aparte y corre en push y pull request,
// donde lo que interesa es que un error de corrección no entre en silencio.
// Mantenerlos separados también evita cambiar lo que atestigua la evidencia
// firmada, cuya política es claude-city-release/v1.
//
// El nivel se lee de result.level, que es el que GitHub publica como severidad
// de la alerta. No sirve defaultConfiguration.level: en el SARIF real vale
// "warning" incluso para reglas cuyos hallazgos salen como error.
export function assessQuality(files) {
  if (!files.length) throw new Error('CodeQL debe generar al menos un informe SARIF.');
  let count = 0;
  for (const file of files) {
    if (file?.version !== '2.1.0' || !Array.isArray(file.runs) || !file.runs.length) {
      throw new Error('Informe CodeQL inválido.');
    }
    for (const run of file.runs) {
      if (run.tool?.driver?.name !== 'CodeQL' || !Array.isArray(run.results)) throw new Error('La ejecución CodeQL está incompleta.');
      const rules = new Map([run.tool.driver, ...(run.tool.extensions ?? [])].flatMap((tool) =>
        (tool.rules ?? []).map((rule) => [rule.id, rule.properties ?? {}])));
      for (const result of run.results) {
        const rule = rules.get(result.ruleId);
        if (!rule) throw new Error('Un hallazgo de CodeQL carece de su regla verificable.');
        if (Object.hasOwn(rule, 'security-severity') || rule.tags?.includes('security')) continue;
        if (result.level === 'error') throw new Error('CodeQL detectó un hallazgo de calidad con nivel error.');
        count++;
      }
    }
  }
  return count;
}

export function createEvidence(env, packageSha256, resultFlags, now = new Date()) {
  const repository = env.GITHUB_REPOSITORY;
  const sha = env.GITHUB_SHA;
  const candidate = { id: Number(env.APPROVED_CANDIDATE_ID), runId: Number(env.APPROVED_CANDIDATE_RUN),
    digest: env.APPROVED_CANDIDATE_DIGEST, packageSha256 };
  const runId = Number(env.GITHUB_RUN_ID);
  const runAttempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (!/^[\w-]+\/[\w.-]+$/u.test(repository ?? '') || !gitSha.test(sha ?? '') || sha !== env.APPROVED_SHA ||
      env.APPROVED_CHANNEL !== 'web' || !positive(candidate.id) || !positive(candidate.runId) ||
      !artifactDigest.test(candidate.digest ?? '') || !sha256.test(packageSha256) || !positive(runId) || !positive(runAttempt) ||
      resultFlags.length !== 4 || resultFlags.some((flag) => flag !== 'success')) {
    throw new Error('La evidencia requiere un candidato Web válido y cuatro jobs aprobados.');
  }
  return { policy: POLICY, repository, commit: sha, channel: 'web', runId, runAttempt, candidate, issuedAt: now.toISOString(),
    checks: Object.fromEntries(checks.map((name) => [name, { status: 'passed' }])) };
}

export function verifyDeploymentEvidence(report, env, now = Date.now()) {
  const issued = Date.parse(report?.issuedAt);
  if (report?.policy !== POLICY || report.commit !== env.GITHUB_SHA || report.commit !== env.APPROVED_SHA ||
      report.repository !== env.GITHUB_REPOSITORY || report.channel !== 'web' || env.APPROVED_CHANNEL !== 'web' ||
      report.runId !== Number(env.APPROVED_EVIDENCE_RUN) || !positive(report.runAttempt) ||
      report.candidate?.id !== Number(env.APPROVED_CANDIDATE_ID) || report.candidate?.runId !== Number(env.APPROVED_CANDIDATE_RUN) ||
      report.candidate?.digest !== env.APPROVED_CANDIDATE_DIGEST || report.candidate?.packageSha256 !== env.APPROVED_PACKAGE_SHA256 ||
      !Number.isFinite(issued) || issued > now + 60_000 || now - issued >= 24 * 3600_000 ||
      checks.some((name) => report.checks?.[name]?.status !== 'passed')) {
    throw new Error('La evidencia de despliegue expiró o no coincide con el paquete y los controles aprobados.');
  }
}

const readJson = async (filename) => JSON.parse(await fs.readFile(filename, 'utf8'));

async function main() {
  const [command, source, target, ...flags] = process.argv.slice(2);
  if (command === 'npm') {
    const auth = process.env.GH_TOKEN;
    const summary = await auditDependencies(await readJson(source), await readJson(target), async (id) => {
      const result = await fetch('https://api.github.com/advisories/' + encodeURIComponent(id), {
        headers: { Accept: 'application/vnd.github+json', ...(auth && { Authorization: 'Bearer ' + auth }) },
        redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      if (!result.ok) throw new Error('El catálogo de avisos no está disponible.');
      return result.json();
    });
    console.log('Avisos de dependencias por debajo del umbral: ' + summary);
  } else if (command === 'codeql') {
    const names = (await fs.readdir(source)).filter((name) => name.endsWith('.sarif'));
    const count = assessCodeQL(await Promise.all(names.map((name) => readJson(path.join(source, name)))));
    console.log('Hallazgos de seguridad por debajo del umbral: ' + count);
  } else if (command === 'codeql-quality') {
    const names = (await fs.readdir(source)).filter((name) => name.endsWith('.sarif'));
    const count = assessQuality(await Promise.all(names.map((name) => readJson(path.join(source, name)))));
    console.log('Hallazgos de calidad por debajo del umbral: ' + count);
  } else if (command === 'sbom') {
    const report = await readJson(source);
    if (report.bomFormat !== 'CycloneDX' || !Array.isArray(report.components) || !report.components.length) {
      throw new Error('El candidato debe contener un inventario CycloneDX con componentes.');
    }
  } else if (command === 'evidence') {
    const report = createEvidence(process.env, source, flags);
    await fs.writeFile(target, JSON.stringify(report) + '\n', { flag: 'wx' });
  } else if (command === 'verify') {
    verifyDeploymentEvidence(await readJson(source), process.env);
  } else {
    throw new Error('Control de publicación desconocido.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((cause) => {
    // Los mensajes del analizador no incluyen fragmentos SARIF, secretos ni resultados npm.
    console.error(cause instanceof SyntaxError || cause.code ? 'Un archivo requerido no se pudo leer o interpretar.' : cause.message);
    process.exitCode = 1;
  });
}
