import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
// Compare published v1 entry points in isolated dependency trees with current builds.
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { CSPProcessor } from '../packages/core/dist/index.mjs';
import { CspDirectives } from '../packages/typed-directives/dist/index.mjs';
import { migrate } from './migrate-vite.mjs';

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
		const fixture = '<html><head><script>window.ready=true</script></head><body></body></html>';
		const source = `import csp from 'vite-plugin-csp';
export default {plugins:[csp({'img-src':'*','script-src':'self','style-src':'self'},{onDev:'skip',hashEnabled:{'style-src-attr':false,'script-src-attr':false}})]}`;
		await writeFile(join(cwd, 'index.html'), fixture);
		await writeFile(join(cwd, 'vite.config.mjs'), source);
		execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { cwd });
		const legacy = await readFile(join(cwd, 'dist/index.html'), 'utf8');
		const load = createRequire(new URL('../packages/unplugin/package.json', import.meta.url));
		const { build } = await import(pathToFileURL(load.resolve('vite')).href);
		const config = migrate(source).replace(
			'@csp-plugins/unplugin/vite',
			new URL('../packages/unplugin/dist/vite.mjs', import.meta.url).href,
		);
		await writeFile(join(cwd, 'converted.mjs'), config);
		const migrated = (await import(pathToFileURL(join(cwd, 'converted.mjs')).href)).default;
		await build({ ...migrated, root: cwd, configFile: false, build: { outDir: 'converted' } });
		const after = await readFile(join(cwd, 'converted/index.html'), 'utf8');
		const digest = createHash('sha384').update('window.ready=true').digest('base64');
		for (const markup of [legacy, after]) {
			for (const fragment of [
				'img-src *;',
				"script-src 'self' 'sha384-" + digest + "';",
				"style-src 'self';",
			])
				assert(markup.includes(fragment), markup);
		}
		const { default: puppeteer } = await import(
			pathToFileURL(
				createRequire(new URL('../packages/e2e-tests/package.json', import.meta.url)).resolve(
					'puppeteer',
				),
			).href
		);
		const browser = await puppeteer.launch({
			headless: true,
			args: process.env.CI ? ['--no-sandbox'] : [],
		});
		console.log(await browser.version());
		try {
			for (const markup of [legacy, after]) {
				const page = await browser.newPage();
				await page.setContent(
					markup.replace('</head>', '<script>window.blocked=true</script></head>'),
				);
				assert.deepEqual(await page.evaluate(() => [window.ready, !!window.blocked]), [
					true,
					false,
				]);
				await page.close();
			}
		} finally {
			await browser.close();
		}
		if (version === '1.2.0') {
			for (const ext of ['mts', 'cts'])
				await writeFile(
					join(cwd, 'check.' + ext),
					`import {CspDirectives} from 'csp-typed-directives';new CspDirectives({'script-src':'self'}).getHeaders();`,
				);
			execFileSync(
				process.execPath,
				[
					resolve('node_modules/typescript/bin/tsc'),
					'--noEmit',
					'--strict',
					'--target',
					'esnext',
					'--module',
					'nodenext',
					'check.mts',
					'check.cts',
				],
				{ cwd, stdio: 'inherit' },
			);
		}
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
 assert.equal(typeof require('vite-plugin-csp').ViteCspPlugin,'function');
 const policy=${JSON.stringify(policy)};
 const headers=new CspDirectives(policy).getHeaders();
 assert.match(new CspDirectives({'default-src':'*','img-src':[]}).getHeaders()['Content-Security-Policy'],/img-src;/);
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
		if (version === '1.2.0') {
			assert.equal(result.modern['Content-Security-Policy-Report-Only'], "script-src 'none';");
			assert.doesNotMatch(result.modern['Content-Security-Policy'], /'none'/);
		}
		if (version === '1.2.0')
			assert.deepEqual(
				result.modern,
				new CspDirectives(
					{ 'script-src': ['inline-speculation-rules', 'wasm-unsafe-eval'] },
					[],
					{ 'script-src': 'none' },
				).getHeaders(),
			);
		else {
			const unquoted = 'script-src inline-speculation-rules wasm-unsafe-eval;';
			assert.equal(result.modern['Content-Security-Policy'], unquoted);
			assert.equal(result.modern['Content-Security-Policy-Report-Only'], unquoted);
		}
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
