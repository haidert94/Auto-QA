#!/usr/bin/env bash
set -euo pipefail

mode="$1"
package="$2"
[[ "$mode" == candidate || "$mode" == publish ]]
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ && "$GITHUB_SHA" == "$APPROVED_SHA" && "$APPROVED_CHANNEL" == web ]]
[[ "$APPROVED_CANDIDATE_ID" =~ ^[1-9][0-9]*$ && "$APPROVED_CANDIDATE_RUN" =~ ^[1-9][0-9]*$ ]]
[[ "$APPROVED_CANDIDATE_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$GITHUB_REPOSITORY" =~ ^[a-zA-Z0-9_-]+/[a-zA-Z0-9_.-]+$ ]]
[[ ! -e "$package" && ! -L "$package" ]]

scratch="$(mktemp -d)"
trap 'rm -f -- "$scratch/candidate.zip" "$scratch/release-package.tgz" "$scratch/release-evidence.json"; rmdir -- "$scratch"' EXIT
verified="$scratch/release-package.tgz"
endpoint="repos/$GITHUB_REPOSITORY/actions/artifacts/$APPROVED_CANDIDATE_ID"
artifact_status="$(gh api "$endpoint" --jq '[.name, .digest, .expired, .workflow_run.id, .workflow_run.head_sha] | @tsv')"
expected_status="$(printf 'release-candidate\t%s\tfalse\t%s\t%s' "$APPROVED_CANDIDATE_DIGEST" "$APPROVED_CANDIDATE_RUN" "$APPROVED_SHA")"
[[ "$artifact_status" == "$expected_status" ]]

gh api "$endpoint/zip" > "$scratch/candidate.zip"
archive_sha="$(cut -d ':' -f 2 <<< "$APPROVED_CANDIDATE_DIGEST")"
printf '%s  %s\n' "$archive_sha" "$scratch/candidate.zip" | sha256sum --check --status
[[ "$(unzip -Z1 "$scratch/candidate.zip")" == release-package.tgz ]]
unzip -p "$scratch/candidate.zip" release-package.tgz > "$verified"

proof_args=(--repo "$GITHUB_REPOSITORY" --source-digest "$APPROVED_SHA" --source-ref "$GITHUB_REF"
  --signer-digest "$APPROVED_SHA" --deny-self-hosted-runners)
gh attestation verify "$verified" --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/ci.yml" "${proof_args[@]}" > /dev/null

if [[ "$mode" == publish ]]; then
  [[ "$APPROVED_PACKAGE_SHA256" =~ ^[a-f0-9]{64}$ && "$APPROVED_EVIDENCE_SHA256" =~ ^[a-f0-9]{64}$ ]]
  [[ "$APPROVED_EVIDENCE_RUN" =~ ^[1-9][0-9]*$ && "$APPROVED_SECURITY_WORKFLOW" =~ ^[a-zA-Z0-9_.-]+\.ya?ml$ ]]
  printf '%s  %s\n' "$APPROVED_PACKAGE_SHA256" "$verified" | sha256sum --check --status
  gh run download "$APPROVED_EVIDENCE_RUN" --repo "$GITHUB_REPOSITORY" --name release-security-evidence --dir "$scratch"
  proof="$scratch/release-evidence.json"
  printf '%s  %s\n' "$APPROVED_EVIDENCE_SHA256" "$proof" | sha256sum --check --status
  gh attestation verify "$proof" --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/$APPROVED_SECURITY_WORKFLOW" "${proof_args[@]}" > /dev/null
  node "$(dirname "$0")/release-security.mjs" verify "$proof"
fi

cp -- "$verified" "$package"
