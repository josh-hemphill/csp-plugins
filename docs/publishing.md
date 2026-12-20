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

## First names

Check registry ownership, version availability and current tags independently. New names may immediately acquire latest regardless of the requested tag. Require explicit owner approval of the exposure, installer impact, exact digest, recovery owner, 2FA and any bootstrap-only provenance exception. Use a fully functional, separately reviewed prerelease with installable dependencies in graph order. Reserve 2.0.0 for CI. Never bootstrap with an empty placeholder. If no safe default install exists, stop.

Read back all tags, integrity and default installs for each name. Bind trust immediately after creation, before the next bootstrap. Complete the first trusted publication within two days. Recreate expired configurations with approval. Do not assume latest can be deleted. Existing names require their current maintainer's authorization.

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

Only after a separate release decision dispatch next. Each dispatch is limited to one target. For each successive target refresh the grants and run identifiers, examine every preceding receipt including provenance, then set receiptVerified true for those completed packages. An interrupted run can recheck the same target without writing again. Both exact and default installs and an independent npm view must agree with the registry response before advancing. If an independent check fails, stop and review visibility before a new dispatch. Record every prior tag in previousTags and save each digest. Bind the record to the current workflow run and attempt while the protected job awaits review. Compare all package identities and the artifact manifest with the approved run before allowing the protected job. Verify provenance against the repository and commit and test exact-version installs before promotion. Confirm default installs have not changed. Promotion needs a separate dispatch with action promote, a fresh approval and smokePassed true on every package. For each archive independently inspect the npm provenance statement and record its source in provenanceRepository and provenanceSha. The job checks the repository and release commit for each archive. For @csp-plugins/typed-directives@2.0.0 use the original commit `8a2f9f9fcb91fd4142debcd8a3ef86c7f2935e23` from [its publication](https://github.com/josh-hemphill/csp-plugins/actions/runs/50595520595). The release script pins that archive’s digest and source commit. All other packages must match the current release commit. It does not authenticate the statements itself. Follow dependency order with bridges last.

On authorization failure, unexpected tags, delayed visibility beyond five minutes or digest mismatch, stop dependent jobs. Preserve receipts and reconcile with fresh registry reads. Resume only matching versions and verified permissions. Restore previously recorded safe tags with separate authorization. For a new name without a safe prior version arrange an approved patch and advisory. Never overwrite an immutable version. No automatic deprecation, Git push or JSR publication.

## Recover one default tag

Freeze downstream releases and obtain separate recovery approval. Use recover for a single target whose latest moved to this candidate. Set previousLatest to the saved safe version and previousTags to the expected complete tag map after restoration, retaining other tags unchanged. Supply restoreApproved true and restoreIntegrity from that saved release. Review the package and all permissions again. The job checks both digests, refuses unrelated tag drift, restores latest once, and verifies the registry and clean installs. Repeat with separate approvals in reverse dependency order where needed. If the first publication left latest absent, stop and separately approve establishing a safe default after testing that exact prerelease. Recovery cannot create a missing baseline or remove a tag.

## First release rehearsal

The owner confirmed control of the npm scope. Check npm membership and 2FA again before release. Before starting the two-day window, confirm that the sole maintainer can approve deployments in npm-release. If maintainership changes, update the environment reviewers and release checks together.

Use the verify dispatch on main with the bridge disabled. It uploads separate reviewed-packages and bootstrap-candidate artifacts without publish permissions. The latter contains seven public-ready 2.0.0-rc.1 archives and bootstrap.json. From a clean Linux checkout with GNU tar and the tools listed above, reproduce both sets locally.

```bash
set -euo pipefail
export APPROVE_TYPED_BRIDGE=no
stable=$(mktemp -d)
candidate=$(mktemp -d)
pnpm install --frozen-lockfile
pnpm build:all
node scripts/release.mjs pack "$stable"
node scripts/bootstrap.mjs prepare "$stable" "$candidate"
sha256sum "$candidate/bootstrap.json"
```

Preparation repacks the audited stable files with prerelease manifest versions and exact internal pins. Compiled code stays identical, including the core user agent version. All seven archive checks and isolated npm and pnpm installs must pass before the manifest is written. Compare the SHA and archive digests with the verify artifact and keep the reviewed manifest digest outside the artifact directory. Never run the publishing step from CI.

### Separately authorized first publication

Only after approval of the exact artifacts, public exposure, recovery owner and 2FA plan, use an interactive npm login with npm 11.21.0. Unset NPM_TOKEN and NODE_AUTH_TOKEN. After a write, allow up to five minutes for missing registry entries or tags to appear. Conflicting values stop the session. Run `node scripts/bootstrap.mjs publish "$candidate" "$approvedDigest"` from the reviewed main checkout. This is a **live public operation**. The guided session checks the registry, requests confirmation for each new name and invokes npm with scripts disabled. npm may prompt separately for authentication. The bootstrap tag can also become the default. The tool requires both bootstrap and latest to identify the reviewed prerelease, verifies both installation paths, and waits for confirmation of each trusted publisher before continuing. Only confirm after completing the settings in the authorization section.

On interruption inspect npm before restarting with the same manifest and digest. The tool rechecks already published packages in dependency order and skips their writes. It refuses gaps, extra versions, changed digests and unexpected tags. For missing latest, independently verify the exact installation and obtain separate approval for establishing the safe default. Never restart after an ambiguous write until registry visibility is resolved. Reserve 2.0.0 for the protected next and promote operations.

### Generate a stable approval draft

Use the reviewed-packages artifact for the current protected run and the same clean SHA. With the run awaiting approval, supply the actual operation, run ID, attempt and target.

```bash
node scripts/bootstrap.mjs draft "$stable" next "$runId" "$attempt" @csp-plugins/typed-directives > "$stable/approval.json"
```

Keep the draft outside the checkout. The draft reads the live registry and fills in digests and observed tags. Verify these against saved receipts. For recovery use the saved safe tags in place of the observed tags. New names have no baseline until bootstrap completes. All grants and approval flags start disabled. Follow the authorization record requirements above and set RELEASE_APPROVAL only for that specific deployment. Never store credentials in this file.
