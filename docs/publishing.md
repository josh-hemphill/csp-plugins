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

Use npm 11.21.0. Set APPROVE_TYPED_BRIDGE=yes for both commands to include the bare name. Retain release.json and its exact archive digests with the review, then remove the temporary output. Consumer tests serve read-only package metadata over loopback and fetch external dependencies from npm. Packing checks npm before each dry run. For an existing version, compare the archive digest and require provenance for stable releases. Only unpublished versions need a publish dry run. No dry run validates live OIDC.

## Release scope

Run verify from main with **typed-bridge** enabled for the eight-package candidate. Set `export APPROVE_TYPED_BRIDGE=yes` before local packing, testing and drafting. Without this opt-in the plan contains only the seven scoped packages. Use the same selection for every stage. All eight names already exist. Verify npm ownership, available versions and the previous tags on each name, especially the standalone project moving to this repository. Check for conflicting automation before switching trust.

The seven scoped versions are 2.1.0. The final entry is `csp-typed-directives@2.0.0`, an ESM bridge pinned to `@csp-plugins/typed-directives@2.1.0`. Promotion changes the bare default from 1.2.0. Confirm approval for that major upgrade and keep CommonJS users on v1. Leave vite-plugin-csp untouched.

## Authorization record

Protect main. Restrict npm-release to main and require manual approval by josh-hemphill. Allow self-review and keep administrator bypass disabled. In each package's [trusted publisher settings](https://docs.npmjs.com/trusted-publishers/) verify the repository, release.yml, environment, active binding and both direct publishing and tag management. Stage-only access fails even with tag rights. Record dated redacted evidence. No tokens in the repository, logs or approval record.

For each protected dispatch supply the environment variable RELEASE_APPROVAL as reviewed JSON. The example deliberately cannot authorize a run. Replace each example value and include exactly one entry per approved package. Use validated true only after confirming the binding. A new binding requires the actual creation time. Approval expires after one hour. Recheck settings for the current SHA and digests before approving your own dispatch. Use your GitHub login in both owner and reviewer. GitHub enforces the manual approval. The script checks the recorded login against the repository owner. It cannot read private npm settings or detect later changes until npm responds. Cancel the job immediately if evidence changes.

```json
{
  "action": "next",
  "target": "@csp-plugins/typed-directives",
  "runId": "GitHub run ID as a string",
  "runAttempt": "GitHub run attempt as a string",
  "sha": "full candidate SHA",
  "owner": "josh-hemphill",
  "reviewer": "josh-hemphill",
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

The default dispatch advances one target. Enable batch for grouped releases. Select typed-bridge separately to include the eighth package. The two protected deployments each require a fresh approval. The first publishes the remaining immutable versions under next. The second promotes all verified versions to latest. Do not approve promotion until the first run finishes and every package passes its consumer tests.

### Batch approval

Review the run ID, attempt, SHA, complete manifest, all grants and all registry tags before approving the protected job. The approval uses an ordered targets array in place of target. It must list every pending name in dependency order, with no duplicates or omissions. Set receiptVerified only for already completed entries after checking their receipts. The workflow checks both default and exact installations and runs npm audit signatures on the exact install. It checks the signed subject, archive digest, repository, workflow, main ref and commit. A failed check stops the job before the next write.

For each dispatch, use a clean checkout of its commit and extract its reviewed-packages artifact into a fresh directory. Set `stable` to that directory and `runId` and `attempt` to the matching GitHub run values. Create a private draft directory outside the checkout and artifacts. Keep it for both stages and retain the reviewed records for recovery.

```bash
export APPROVE_TYPED_BRIDGE=yes
drafts=$(mktemp -d) || exit 1
names=(@csp-plugins/{typed-directives,core,adapters,basic-fscache,shared,unplugin,cli} csp-typed-directives)
node scripts/approval-draft.mjs "$stable" next "$runId" "$attempt" --batch "${names[@]}" > "$drafts/next.json"
```

All grants start disabled. Keep previousTags and previousLatest from the reviewed baseline for recovery. After publication verify next, unchanged latest, archive integrity, signatures, provenance and installs. Test the CLI preview with TypeScript and both bridge export paths. For the separate promotion dispatch, refresh `stable`, `runId` and `attempt`. Compare all digests to the publication receipts. Use the same shell or restore `drafts`, `names` and the bridge selection.

```bash
node scripts/approval-draft.mjs "$stable" promote "$runId" "$attempt" --batch "${names[@]}" > "$drafts/promote.json"
```

For promotion confirm smokePassed, provenanceRepository and provenanceSha against the reviewed main commit. Every archive in this release must match that commit. A batch is sequential and can finish partially. After an interruption, reconcile the registry and review every completed receipt. Start a new run on the same commit with fresh evidence and list only the remaining packages. For example, if only the bridge remains, replace the array expansion with `csp-typed-directives` and mark the seven reviewed receipts verified. Never replay an old approval. Keep recovery single-target.

On authorization failure, unexpected tags, delayed visibility beyond five minutes or digest mismatch, stop dependent jobs. Preserve receipts and reconcile with fresh registry reads. Resume only matching versions and verified permissions. Restore previously recorded safe tags with separate authorization. For a new name without a safe prior version arrange an approved patch and advisory. Never overwrite an immutable version. No automatic deprecation, Git push or JSR publication.

## Recover one default tag

Freeze downstream releases and obtain separate recovery approval. Use recover for a single target whose latest moved to this candidate. Set previousLatest to the saved safe version and previousTags to the expected complete tag map after restoration, retaining other tags unchanged. Supply restoreApproved true and restoreIntegrity from that saved release. Review the package and all permissions again. The job checks both digests, refuses unrelated tag drift, restores latest once, and verifies the registry and clean installs. Repeat with separate approvals in reverse dependency order where needed. If the first publication left latest absent, stop and separately approve establishing a safe default after testing that exact prerelease. Recovery cannot create a missing baseline or remove a tag.
