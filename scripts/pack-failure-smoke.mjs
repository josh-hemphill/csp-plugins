import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { packages as packageNames } from './release.mjs';
const src = process.argv[2];
assert(src?.startsWith('/'));
const packages = JSON.parse(readFileSync(join(src, 'release.json'))).packages;
const expected = packageNames(process.env.APPROVE_TYPED_BRIDGE);
assert.deepEqual(
	packages.map((p) => p.name),
	expected,
);
for (const item of packages) {
	assert(/^[a-z0-9.-]+\.tgz$/.test(item.file));
}
const d = mkdtempSync(join(tmpdir(), 'fault-'));
try {
	for (const [cmd, body] of Object.entries({
		pnpm:
			packages
				.map(
					(p) =>
						'if [[ $PWD = */' +
						p.name.split('/').pop() +
						' ]];then cp "$SRC/' +
						p.file +
						'" "$3"; exit $?;fi',
				)
				.join('\n') + '\nexit 3',
		tar: 'exec /usr/bin/tar "$@"',
		npm: '[[ " $* " == *" --dry-run "* ]] || exit 4',
	})) {
		writeFileSync(
			join(d, cmd),
			'#!/bin/bash\necho ' +
				cmd +
				' >> "$LOG"\nif [[ $(wc -l < "$LOG") == "$FAIL" ]];then exit 23;fi\n' +
				body,
			{ mode: 0o755 },
		);
	}
	// Exercise every dry run even when some versions already exist on npm.
	const emptyRegistry = join(d, 'empty-registry.mjs');
	writeFileSync(
		emptyRegistry,
		'globalThis.fetch = async () => new Response(null, {status: 404});',
	);
	let max = 1;
	for (let fail = 0; fail <= max; fail++) {
		const out = join(d, 'out' + fail);
		const log = join(d, 'log' + fail);
		let error;
		try {
			execFileSync(
				process.execPath,
				['--import', emptyRegistry, 'scripts/release.mjs', 'pack', out],
				{
					env: {
						...process.env,
						PATH: d + ':' + process.env.PATH,
						FAIL: String(fail),
						LOG: log,
						SRC: src,
					},
					stdio: 'pipe',
				},
			);
		} catch (e) {
			error = e;
		}
		const calls = readFileSync(log, 'utf8').trim().split('\n');
		if (!fail) {
			assert(!error, error?.stderr.toString());
			max = calls.length;
			assert.equal(calls.filter((x) => x === 'npm').length, expected.length);
			assert(existsSync(join(out, 'release.json')));
		} else {
			assert(error?.stderr.toString().includes('status: 23'));
			assert.equal(calls.length, fail);
			assert(!existsSync(join(out, 'release.json')));
		}
	}
	console.log(
		'Passed control and',
		max,
		'sequential exit 23 injections across every pack, tar list/extract and npm dry run.',
	);
} finally {
	rmSync(d, { recursive: true, force: true });
}
