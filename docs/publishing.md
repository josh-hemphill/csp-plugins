# Release runbook

The release workflow is manual. Its default verify operation never writes to npm. Keep root and E2E private. Release seven scoped packages together. The bare typed bridge is opt-in. The Vite bridge is held pending the [migration checks](migration.md). Monup remains for future local versioning because 0.3.0 contains unresolved workspace dependencies. Do not push a new source tag automatically.

## Verify

Use a clean candidate at the reviewed SHA. Run the Node matrix, CLI, browser suite, docs, tests and JSR source dry run in the workflow. Node 22.13 is the minimum consumer check. Node 24 builds npm artifacts. JSR uses source exports in jsr.json and requires a separate release decision. Keep npm exports compiled. Preserve explicit TypeScript extensions in source and their rewrite to mjs in built files.

```bash
set -euo pipefail
pnpm install --frozen-lockfile
pnpm build:all
node --test scripts/*.test.mjs
out=$(mktemp -d)
node scripts/release.mjs pack "$out"
node scripts/consumer-smoke.mjs "$out"
```

See the [candidate triage](release-triage.md) and run `node scripts/legacy-smoke.mjs` to compare published v1 dependency resolutions.

Use npm 11.21.0. Set APPROVE_TYPED_BRIDGE=yes for both commands to include the bare name. Retain release.json and its exact archive digests with the review, then remove the temporary output. Consumer tests serve read-only package metadata over loopback and fetch external dependencies from npm. The pack operation uses only dry runs. No dry run validates live OIDC.

## First names

Check registry ownership, version availability and current tags independently. New names may immediately acquire latest regardless of the requested tag. Require explicit owner approval of the exposure, installer impact, exact digest, recovery owner, 2FA and any bootstrap-only provenance exception. Use a fully functional, separately reviewed prerelease with installable dependencies in graph order. Reserve 2.0.0 for CI. Never bootstrap with an empty placeholder. If no safe default install exists, stop.

Read back all tags, integrity and default installs for each name. Bind trust immediately after creation, before the next bootstrap. Complete the first trusted publication within two days. Recreate expired configurations with approval. Do not assume latest can be deleted. Existing names require their current maintainer's authorization.

## Authorization record

Protect main and the npm-release environment with required independent reviewers. Restrict the environment to main. In each package's [trusted publisher settings](https://docs.npmjs.com/trusted-publishers/) verify the repository, release.yml, environment, active binding and both direct publishing and tag management. Stage-only access fails even with tag rights. Record dated redacted evidence. No tokens in the repository, logs or approval record.

For each protected dispatch supply the environment variable RELEASE_APPROVAL as reviewed JSON. The example deliberately cannot authorize a run. Replace each example value and include exactly one entry per approved package. Use validated true only after confirming the binding. A new binding requires the actual creation time. Approval expires after one hour. A maintainer and a different reviewer must recheck settings for the current SHA and digests. The script validates attestations supplied by people. It cannot read private npm settings or detect later changes until npm responds. Cancel the job immediately if evidence changes.

```json
{
  "action": "next",
  "target": "@csp-plugins/typed-directives",
  "runId": "GitHub run ID as a string",
  "runAttempt": "GitHub run attempt as a string",
  "sha": "full candidate SHA",
  "owner": "maintainer",
  "reviewer": "second reviewer",
  "checkedAt": "ISO timestamp",
  "repository": "josh-hemphill/csp-plugins",
  "workflow": "release.yml",
  "environment": "npm-release",
  "packages": {
    "@csp-plugins/typed-directives": {
      "evidence": "redacted record reference",
      "directPublish": false,
      "distTag": false,
      "validated": false,
      "createdAt": "ISO timestamp",
      "integrity": "sha512 digest from release.json",
      "previousLatest": "verified prior tag",
      "previousTags": { "latest": "verified prior tag" }
    }
  }
}
```

## Publication and recovery

Only after a separate release decision dispatch next. Each dispatch is limited to one target. For each successive target refresh the grants and run identifiers, examine every preceding receipt including provenance, then set receiptVerified true for those completed packages. An interrupted run can recheck the same target without writing again. Both exact and default installs and an independent npm view must agree with the registry response before advancing. If an independent check fails, stop and review visibility before a new dispatch. Record every prior tag in previousTags and save each digest. Bind the record to the current workflow run and attempt while the protected job awaits review. Compare all package identities and the artifact manifest with the approved run before allowing the protected job. Verify provenance against the repository and commit and test exact-version installs before promotion. Confirm default installs have not changed. Promotion needs a separate dispatch with action promote, a fresh approval and smokePassed true on every package. For each archive independently inspect the npm provenance statement and record its source in provenanceRepository and provenanceSha. The job compares those attestations to the approved repository and commit. It does not authenticate the statements itself. Follow dependency order with bridges last.

On authorization failure, unexpected tags, delayed visibility beyond five minutes or digest mismatch, stop dependent jobs. Preserve receipts and reconcile with fresh registry reads. Resume only matching versions and verified permissions. Restore previously recorded safe tags with separate authorization. For a new name without a safe prior version arrange an approved patch and advisory. Never overwrite an immutable version. No automatic deprecation, Git push or JSR publication.

## Recover one default tag

Freeze downstream releases and obtain separate recovery approval. Use recover for a single target whose latest moved to this candidate. Set previousLatest to the saved safe version and previousTags to the expected complete tag map after restoration, retaining other tags unchanged. Supply restoreApproved true and restoreIntegrity from that saved release. Review the package and all permissions again. The job checks both digests, refuses unrelated tag drift, restores latest once, and verifies the registry and clean installs. Repeat with separate approvals in reverse dependency order where needed. If the first publication left latest absent, stop and separately approve establishing a safe default after testing that exact prerelease. Recovery cannot create a missing baseline or remove a tag.
