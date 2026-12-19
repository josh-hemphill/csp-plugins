import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
// Compare published v1 entry points in isolated dependency trees with current builds.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CSPProcessor } from '../packages/core/dist/index.mjs';
import { CspDirectives } from '../packages/typed-directives/dist/index.mjs';

const html =
	'<html><head><script>x()</script></head><body onclick="x()" style="color:red"></body></html>';
const current = await new CSPProcessor({
	enableNonces: false,
	hashAlgorithm: 'sha384',
}).processHTML(html);
const policy = { 'img-src': '*', 'script-src': 'self' };
for (const version of ['1.1.10', '1.2.0']) {
	const cwd = await mkdtemp(join(tmpdir(), 'csp-legacy-'));
	try {
		await writeFile(
			join(cwd, 'package.json'),
			JSON.stringify({
				private: true,
				dependencies: {
					'csp-typed-directives': version,
					'vite-plugin-csp': '1.1.2',
					vite: '2.9.18',
				},
			}),
		);
		execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd });
		const result = JSON.parse(
			execFileSync(
				process.execPath,
				[
					'--input-type=module',
					'-e',
					`
 import {createRequire} from 'node:module';
 import {readFileSync} from 'node:fs';
 import assert from 'node:assert/strict';
 import csp,{ViteCspPlugin} from 'vite-plugin-csp';
 import {CspDirectives} from 'csp-typed-directives';
 const require=createRequire(import.meta.url);
 const deps=createRequire(require.resolve('vite-plugin-csp'));
 assert.equal(deps.resolve('csp-typed-directives'),require.resolve('csp-typed-directives'));
 assert.equal(JSON.parse(readFileSync('node_modules/csp-typed-directives/package.json')).version,${JSON.stringify(version)});
 assert.equal(csp,ViteCspPlugin);
 const policy=${JSON.stringify(policy)};
 const headers=new CspDirectives(policy).getHeaders();
 assert.deepEqual(new (require('csp-typed-directives').CspDirectives)(policy).getHeaders(),headers);
 const output=await csp().transformIndexHtml(${JSON.stringify(html)},{path:'/',filename:'index.html'});
 const modern=new CspDirectives({'script-src':['inline-speculation-rules','wasm-unsafe-eval']},[],{'script-src':'none'}).getHeaders();
 console.log(JSON.stringify({headers,modern,content:output[0].attrs.content}));
 `,
				],
				{ cwd, encoding: 'utf8' },
			),
		);
		assert.deepEqual(result.headers, new CspDirectives(policy).getHeaders());
		if (version === '1.2.0')
			assert.deepEqual(
				result.modern,
				new CspDirectives(
					{ 'script-src': ['inline-speculation-rules', 'wasm-unsafe-eval'] },
					[],
					{ 'script-src': 'none' },
				).getHeaders(),
			);
		for (const key of ['script-src-attr', 'style-src-attr']) {
			assert(result.content.includes(key));
			assert(!current.headers['Content-Security-Policy'].includes(key));
		}
		console.log(
			'Verified',
			version,
			'and Vite 1.1.2. Attribute hash difference requires manual migration.',
		);
	} finally {
		await rm(cwd, { force: true, recursive: true });
	}
}
