# RFC for per-response CSP nonces

Status: proposal only. Static HTML continues to use final-byte hashes. This release adds no runtime middleware.

## Contract

The server owns a nonce for exactly one HTML response. Generate at least 16 random bytes with Web Crypto before rendering, encode as base64 and keep the result in request-local state. Supply the same value to the trusted template and the CSP response builder. Give only authorized script and style elements the nonce. Never annotate arbitrary user HTML, event handlers or every script found in the rendered page. Do not log, persist or reuse the value.

Finalize the enforcing and report-only policies independently before flushing headers. Refuse conflicting middleware ownership. Preserve existing restrictions and reporting destinations. If rendering fails before headers, start a new policy for the error page. After headers, abort a failed stream. Skip redirects, non-HTML and bodyless responses. Disable shared caching and conditional 304 reuse for nonce-bearing HTML. Use static hashes for cached prerendered pages.

## Integration points

| Runtime | Proposed ownership |
| --- | --- |
| Nitro and Nuxt | Bind request context before rendering and pass it to trusted head and hydration hooks. |
| SvelteKit | Prefer the framework nonce and template placeholder. The handle hook verifies policy ownership without generating a second nonce. |
| Hono | Set a typed context variable in middleware and pass it through the JSX renderer. |
| Cloudflare Workers | Generate with Web Crypto. Transform only trusted template slots across stream boundaries before returning the response. |

## Acceptance tests

Interleave concurrent requests and compare header and markup values for equality within a response and uniqueness across responses. Replay cached pages and conditional requests. Split template markers across chunks. Cover hydration, error pages, redirects, policy conflicts and injected scripts. Confirm browser execution of trusted elements and blocking of injected elements. Ensure no nonce reaches logs or static assets.
