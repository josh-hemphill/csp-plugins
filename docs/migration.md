# Moving to the CSP Plugins monorepo

The seven scoped packages are available at 2.1.0. New development targets these packages. We plan npm deprecation warnings for `vite-plugin-csp@1.x` and `csp-typed-directives@1.x` only. Existing versions remain installable. The `csp-typed-directives@2.0.0` bridge is outside that plan.

Start on a branch with your config, source files, package manifest and lockfile committed. Save the current production build and response headers for comparison. Use Node.js 22.13+ and ESM. Upgrade each direct dependency separately. Avoid dependency overrides that would force v2 into legacy tools.

Run `npm ls vite-plugin-csp csp-typed-directives` to identify direct and transitive dependencies. If `csp-typed-directives` appears only under `vite-plugin-csp`, [migrate the Vite plugin](#migrating-vite-plugin-csp-1x). Removing the old plugin removes that dependency too. You can skip the separate typed directives install. If another package brings in a legacy dependency, look for an upgrade to that parent package.

## Typed directives

For direct users of `csp-typed-directives`, run `npm install @csp-plugins/typed-directives@2`. Replace the package name in imports, preserving the `/csp.types` subpath for type imports. Keep CommonJS consumers on `csp-typed-directives@1.2.0` until they switch to ESM. ESM users who need to keep the bare import can run `npm install csp-typed-directives@2.0.0`. It re-exports the scoped 2.1.0 implementation. Keep the bare dependency installed while using the bridge. Prefer the scoped package for new code.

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

## Migrating vite-plugin-csp 1.x

Use Vite 8 and Node 22.13 or newer. The v1 default includes inline attribute hashes and permissive script sources. The static Vite plugin hashes final script and style content and uses separate HTTP output. These defaults differ. There is no drop-in Vite bridge. Keep v1 for configurations relying on attribute hashing, plugin callbacks or CommonJS until manually migrated.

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

Preview your original config first if you want to use the CLI below. Run `npm install -D vite@8 @csp-plugins/unplugin@2` after checking other plugins for Vite 8 compatibility. Replace the old import and plugin call together. The example above illustrates the new shape. Preserve your own policy.

### Optional preview

Run this from your project root against the original config. The migration command requires `@csp-plugins/cli@2.1.0` or later and TypeScript 5 or 6.

```sh
npm exec --package=@csp-plugins/cli@2.1.0 --package=typescript@6 -- csp-cli migrate vite vite.config.ts
```

If `csp-cli` does not recognize `migrate`, check `npm ls @csp-plugins/cli` for an older local installation and run the pinned command above in a clean directory with a copy of the config. If the preview refuses your config, use the example and mapping table for a manual migration. Keep the original policy until you have verified the replacement.

For local testing the workspace already includes TypeScript. From the repository root, run `pnpm install --frozen-lockfile` and `pnpm build:all`, then preview your original config.

```sh
node packages/cli/dist/cli.mjs migrate vite /path/to/vite.config.ts
```

The tool prints a proposed config to stdout. It never evaluates the input. Do not redirect stdout to the input file. Review the diff before replacing your config, including comments inside rewritten calls that may be lost. Use a single default or named `ViteCspPlugin` import and direct calls. Review mixed imports manually. The preview refuses additional `vite-plugin-csp` string literals, including dynamic imports, CommonJS calls and re-exports, and computed module names in direct `import()` or `require()` calls. Check indirect loaders and aliases yourself. It accepts literal policy objects with explicit script-src and style-src values, one- or two-argument calls, explicit `onDev: 'skip'`, and both attribute hash switches explicitly disabled. Use `plugin(policy, options)` or `plugin({ policy, ...options })` with all properties written out as literals. Leave script and style hashing enabled. It maps `inject` to `injectMetaTag` and `hashingMethod` to `hashAlgorithm` (default `sha384`). With `inject: false`, arrange HTTP delivery before deploying. Dynamic plugin arguments and unsupported options require manual review.

| Legacy setting | Review action |
| --- | --- |
| No arguments, enabled, debugPlugin | Select an explicit policy. Remove the plugin to disable it. |
| policy tuple, reportSubset, sendReportsTo, referrerHeaderOverride | Move each value into the matching base directive field. Test separate HTTP headers. |
| injectReporting, processFn, srvConfDir | Configure CLI hosting output. Move custom callbacks into a separate post-build step. |
| mapHtmlFiles | Process explicit route policies separately and compare the final route map. |
| hashEnabled, nonceEnabled | Move inline event handlers to scripts. Leave runtime nonces to the response handler. |
| onDev | Configure development policy independently and verify style injection and WebSocket access. |

## Verify and switch

Remove only the direct packages you replaced with `npm uninstall vite-plugin-csp` or `npm uninstall csp-typed-directives`. Rebuild from the updated lockfile with `npm ci` and your production build command. Check which legacy version your baseline used, since 1.1.10 and 1.2.0 differ. Verify the installed module format, final HTML, headers, hashes and integrity attributes. Check allowed and blocked scripts in a browser before switching traffic. Test styles, inline handlers and report delivery separately. Check that report-only violations do not block execution. If any result differs unexpectedly, restore the saved config, imports, manifest and lockfile together, run `npm ci` and redeploy the previous build.

Empty source lists now stop migration. Use an explicit `none` for a deny-all source list and review any default fallback. Supply boolean flags as true or false. In trusted-types, use `{ policyName: 'none' }` or `{ policyName: 'allow-duplicates' }` for literal policy names that collide with the corresponding keywords.
