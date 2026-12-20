import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('Vite preview never executes or writes config and refuses unsupported calls atomically', (t) => {
	const cli =
		process.env.CSP_TEST_CLI ??
		fileURLToPath(new URL('../packages/cli/dist/cli.mjs', import.meta.url));
	const cwd = mkdtempSync(join(tmpdir(), 'migration-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
	const help = run('--help');
	assert.equal(help.status, 0);
	assert.match(help.stdout, /migrate vite/);
	const input = join(cwd, 'vite.config.ts');
	const sibling = join(cwd, 'preview.ts');
	writeFileSync(sibling, 'untouched');
	const source = `import { ViteCspPlugin as plugin } from 'vite-plugin-csp';
throw new Error('sentinel');
export default {plugins:[plugin({policy:{'script-src':'self','style-src':'self'},inject:false,hashingMethod:'sha512',onDev:'skip',hashEnabled:{'script-src-attr':false,'style-src-attr':false}})]}`;
	writeFileSync(input, source);
	const result = run('migrate', 'vite', input);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /import plugin from '@csp-plugins\/unplugin\/vite'/);
	assert.match(result.stdout, /throw new Error\('sentinel'\)/);
	const json = result.stdout.split('plugin(')[1].split(')]')[0];
	assert.deepEqual(JSON.parse(json), {
		devServer: false,
		cspProcessorOptions: {
			baseDirectives: { CSP: { 'script-src': 'self', 'style-src': 'self' } },
			hashAlgorithm: 'sha512',
			injectMetaTag: false,
		},
	});
	assert.equal(readFileSync(input, 'utf8'), source);
	const [declaration, ...body] = source.split('\n');
	writeFileSync(input, [...body, declaration].join('\n'));
	const late = run('migrate', 'vite', input);
	assert.equal(late.status, 0, late.stderr);
	const [convertedImport, ...convertedBody] = result.stdout.trimEnd().split('\n');
	assert.equal(late.stdout.trimEnd(), [...convertedBody, convertedImport].join('\n'));
	for (const extra of ["require('vite-plugin-csp')", "import('vite-plugin-csp')"]) {
		writeFileSync(input, source + ';' + extra);
		const mixed = run('migrate', 'vite', input);
		assert.equal(mixed.status, 1);
		assert.match(mixed.stderr, /Additional vite-plugin-csp reference/);
		assert.equal(mixed.stdout, '');
	}
	const invalid = source + '; plugin({debugPlugin:true})';
	writeFileSync(input, invalid);
	for (const args of [['vite', input], ['vite', input, sibling], ['vite'], ['other', input]]) {
		const failure = run('migrate', ...args);
		assert.equal(failure.status, 1);
		assert.match(
			failure.stderr,
			args.length === 2 && args[0] === 'vite'
				? /Unsupported option debugPlugin/
				: /Usage: csp-cli migrate/,
		);
		assert.equal(failure.stdout, '');
	}
	assert.equal(readFileSync(input, 'utf8'), invalid);
	assert.equal(readFileSync(sibling, 'utf8'), 'untouched');
	assert.deepEqual(readdirSync(cwd).toSorted(), ['preview.ts', 'vite.config.ts']);
});
