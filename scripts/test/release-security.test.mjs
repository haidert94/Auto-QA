import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessCodeQL, assessQuality, auditDependencies, createEvidence, POLICY, verifyDeploymentEvidence } from '../release-security.mjs';

const kev = { vulnerabilities: [{ cveID: 'CVE-2024-99999' }] };
const reference = 'GHSA-abcd-efgh-ijkl';
const report = (severity) => ({
  auditReportVersion: 2,
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, [severity]: 1, total: 1 } },
  vulnerabilities: { dependency: { severity, via: [{ url: 'https://github.com/advisories/' + reference }] } },
});
const advisory = (cve) => async (ghsa_id) => ({ ghsa_id, identifiers: [{ type: 'CVE', value: cve }] });

test('blocks high runtime severity, KEV matches and incomplete audits', async () => {
  assert.equal(await auditDependencies(report('moderate'), kev, advisory('CVE-2024-12345')), 1);
  await assert.rejects(auditDependencies(report('moderate'), kev, advisory('CVE-2024-99999')), /KEV/u);
  await assert.rejects(auditDependencies(report('high'), kev, advisory('CVE-2024-12345')), /altos o críticos/u);
  await assert.rejects(auditDependencies({ error: {} }, kev, advisory('CVE-2024-12345')), /verificables/u);
});

function sarif(score) {
  return [{ version: '2.1.0', runs: [{ tool: { driver: { name: 'CodeQL', rules: [{ id: 'js/example',
    properties: { tags: ['security'], ...(score != null && { 'security-severity': score }) } }] } }, results: [{ ruleId: 'js/example' }] }] }];
}

test('requires real CodeQL evidence and rejects high or unclassified security findings', () => {
  assert.equal(assessCodeQL(sarif('4.1')), 1);
  assert.throws(() => assessCodeQL(sarif('7.0')), /alto/u);
  assert.throws(() => assessCodeQL(sarif(null)), /clasificación/u);
  assert.throws(() => assessCodeQL([]), /SARIF/u);
});

// Igual que sarif(), pero para reglas de calidad: sin security-severity y con
// la etiqueta quality, que es como las publica CodeQL. El nivel va en
// result.level, no en defaultConfiguration, tal y como llega el SARIF real.
function calidad(level) {
  return [{ version: '2.1.0', runs: [{ tool: { driver: { name: 'CodeQL', rules: [{ id: 'js/quality',
    defaultConfiguration: { level: 'warning' },
    properties: { tags: ['correctness', 'quality'] } }] } }, results: [{ ruleId: 'js/quality', level }] }] }];
}

test('the quality gate blocks error findings and ignores the security ones', () => {
  assert.equal(assessQuality(calidad('note')), 1);
  assert.equal(assessQuality(calidad('warning')), 1);
  assert.throws(() => assessQuality(calidad('error')), /calidad/u);
  // Un hallazgo de seguridad no es cosa suya: lo cuenta assessCodeQL.
  assert.equal(assessQuality(sarif('7.0')), 0);
  assert.throws(() => assessQuality([]), /SARIF/u);
});

test('approval binds the web checks to the workflow attempt and the exact candidate', () => {
  const sha = 'a'.repeat(40);
  const env = {
    GITHUB_REPOSITORY: 'example/demo', GITHUB_SHA: sha, APPROVED_SHA: sha, APPROVED_CHANNEL: 'web',
    APPROVED_CANDIDATE_ID: '3', APPROVED_CANDIDATE_RUN: '22', APPROVED_CANDIDATE_DIGEST: 'sha256:' + 'b'.repeat(64),
    GITHUB_RUN_ID: '26', GITHUB_RUN_ATTEMPT: '2',
  };
  const ok = ['success', 'success', 'success', 'success'];
  const manifest = createEvidence(env, 'c'.repeat(64), ok);
  assert.equal(manifest.policy, POLICY);
  assert.equal(manifest.runAttempt, 2);
  assert.equal(manifest.candidate.runId, 22);
  assert.equal(manifest.candidate.packageSha256, 'c'.repeat(64));
  assert.equal(manifest.checks['web-controls'].status, 'passed');
  const deploy = { ...env, APPROVED_EVIDENCE_RUN: '26', APPROVED_PACKAGE_SHA256: 'c'.repeat(64) };
  assert.doesNotThrow(() => verifyDeploymentEvidence(manifest, deploy));
  assert.throws(() => verifyDeploymentEvidence(manifest, { ...deploy, APPROVED_PACKAGE_SHA256: 'd'.repeat(64) }), /no coincide/u);
  assert.throws(() => verifyDeploymentEvidence(manifest, deploy, Date.now() + 25 * 3600_000), /expiró/u);
  assert.throws(() => createEvidence(env, 'c'.repeat(64), ['success', 'skipped', ...ok.slice(2)]), /aprobados/u);
  assert.throws(() => createEvidence({ ...env, APPROVED_CHANNEL: 'ios' }, 'c'.repeat(64), ok), /candidato Web/u);
});
