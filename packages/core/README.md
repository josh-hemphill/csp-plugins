# CSP processor

Use `import { CSPProcessor } from '@csp-plugins/core'` to process HTML.
Set `enableNonces: false` for static files. Deliver the returned headers with the matching HTML.
Report-only policies, sandbox and frame ancestors require an HTTP response.
