# December 19 candidate triage

Refresh the [pull requests](https://github.com/josh-hemphill/csp-plugins/pulls) and advisory status before release. No PRs or issues are closed by this candidate.

| Target | Pull requests | Disposition |
| --- | --- | --- |
| main | #43 terser and #44 Vite | Both checks failed upstream. Reconcile the catalog and lockfile with terser 5.51.4 and Vite 8.4.4 in the workspace, with the 8.3.7 consumer floor fixture. Include cursoragent in spelling checks for the generated contributor list. Verify the frozen install, spell check and full matrix together. Compare the final dependency graph before marking either superseded. |
| latest | #32 shell-quote, #34 Rollup, #35 minimatch | No reported checks. The main Markdown tooling also resolved picomatch 2.3.1. The candidate updates it to 2.3.2. Reproduce with the legacy package manager before any backport. |
| latest | #36 flatted, #37 picomatch, #38 handlebars, #39 lodash | Earlier checks passed. Refresh the advisory and dependency path on the legacy line and retest there. Do not merge legacy lockfiles into main. |

Keep [issue 1](https://github.com/josh-hemphill/csp-plugins/issues/1) open. Track nonce ownership in the [RFC](ssr-nonces-rfc.md). Evaluate external source warnings, static analysis of JavaScript strings and multiple hashing algorithms separately. Keep [issue 2](https://github.com/josh-hemphill/csp-plugins/issues/2) open pending confirmation against the reporter's module paths. Exercise nested HTML, base URL, CSS and script fixtures and record performance before claiming resolution.

## Dependency paths

At legacy commit `52dc2a254214ec7d211b70f37245a1e9a19a783d`, run `npm ls --package-lock-only --all shell-quote rollup minimatch flatted picomatch handlebars lodash`. The legacy lock resolves shell-quote 1.7.2 through npm-run-all, Rollup 2.74.1 through Vite 2.9.9, and minimatch 3.0.4 through npm-run-all with additional 3.1.2, 5.0.1 and 5.1.0 resolutions. It resolves flatted 3.2.2 through flat-cache, picomatch 2.3.1 through Rollup plugin utilities, handlebars 4.7.7 through conventional-changelog-writer and lodash 4.17.21 through commitlint.

On the candidate run `pnpm why -r shell-quote rollup minimatch flatted picomatch handlebars lodash terser vite`. Check the separate paths through cspell, TypeDoc and Markdown tooling. A version match alone does not establish runtime exposure.
