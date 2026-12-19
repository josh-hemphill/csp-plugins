# Moving to the CSP Plugins monorepo

These examples target the unpublished 2.0.0 candidate. Keep your current lockfile until the candidate is available and you have compared the generated policies.

## Typed directives

Prefer `@csp-plugins/typed-directives` for new ESM applications. The optional `csp-typed-directives@2` entry point re-exports the same class, types and `./csp.types` subpath. Both use the same exact implementation version. Keep CommonJS consumers on `csp-typed-directives@1.2.0` until they switch to ESM. The unscoped package requires separate maintainer approval.

```ts
import { CspDirectives } from '@csp-plugins/typed-directives';

const policy = new CspDirectives(
  { 'script-src': ['self', 'inline-speculation-rules'], 'report-to': 'csp' },
  [],
  { 'default-src': 'none' },
  undefined,
  { csp: 'https://example.org/reports' },
);
const headers = policy.getHeaders();
```

Send nonempty headers on the response. Use `getMetaPolicy()` only for the enforcing subset supported by HTML. Report-only mode, reporting, sandbox and frame ancestors require HTTP delivery. A CLI policy file can provide `CSP`, `ReportOnly`, `ReportingEndpoints`, legacy `ReportTo` and `ReferrerHeader`. Put all enforcing directives inside `CSP` whenever a header option is present. Mixed flat and wrapped directives fail before output. Never declare the same endpoint name in both formats.

Use bare tokens such as `self` in the API. The CLI accepts legacy quoted source keywords. Unlike 1.1.10, 1.2.0 already serializes report-only values independently and supports inline speculation rules and WebAssembly keywords. Both behaviors carry forward. Explicit fenced frame policies are experimental, use HTTPS and check browser support. Browsers may remove this feature. The fallback chain runs through frame, child and default sources.

## Vite 1.1.2

Use Vite 8 and Node 22.13 or newer. The v1 default includes inline attribute hashes and permissive script sources. The static Vite plugin hashes final script and style content and uses separate HTTP output. These defaults differ. The candidate therefore holds the bare Vite v2 bridge. Keep v1 for configurations relying on attribute hashing, plugin callbacks or CommonJS until manually migrated.

```ts
import csp from '@csp-plugins/unplugin/vite';

export default {
  plugins: [
    csp({
      cspProcessorOptions: {
        baseDirectives: { CSP: { 'default-src': 'self', 'object-src': 'none' } },
        hashAlgorithm: 'sha384',
      },
    }),
  ],
};
```

After building the workspace, preview a conversion without executing the old config.

```sh
node scripts/migrate-vite.mjs path/to/vite.config.ts
```

The tool prints a proposed config to stdout. Review the diff before replacing your config. It accepts literal policy objects with explicit script-src and style-src values, one- or two-argument calls, explicit `onDev: 'skip'`, and both attribute hash switches explicitly disabled. It maps `inject` and `hashingMethod` and stops on dynamic or unsupported inputs.

| Legacy setting | Review action |
| --- | --- |
| No arguments, enabled, debugPlugin | Select an explicit policy. Remove the plugin to disable it. |
| policy tuple, reportSubset, sendReportsTo, referrerHeaderOverride | Move each value into the matching base directive field. Test separate HTTP headers. |
| injectReporting, processFn, srvConfDir | Configure CLI hosting output. Move custom callbacks into a separate post-build step. |
| mapHtmlFiles | Process explicit route policies separately and compare the final route map. |
| hashEnabled, nonceEnabled | Move inline event handlers to scripts. Leave runtime nonces to the response handler. |
| onDev | Configure development policy independently and verify style injection and WebSocket access. |

Compare both old lockfiles resolving typed directives 1.1.10 and fresh installs resolving 1.2.0. Verify the installed module format, final HTML, headers, hashes and integrity attributes. Check allowed and blocked scripts in a browser before switching traffic. Do not deprecate either v1 name automatically.

Empty source lists now stop migration. Use an explicit `none` for a deny-all source list and review any default fallback. Supply boolean flags as true or false. In trusted-types, use `{ policyName: 'none' }` or `{ policyName: 'allow-duplicates' }` for literal policy names that collide with the corresponding keywords.
