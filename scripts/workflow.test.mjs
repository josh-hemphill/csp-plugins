import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { audit } from './release.mjs';

test('quality commands stop on the first failure and gate both dependent jobs', () => {
	const yaml = readFileSync('.github/workflows/release.yml', 'utf8');
	assert.match(yaml, /pack:\n    needs: quality/);
	assert.match(yaml, /release:\n    needs: pack/);
	assert.doesNotMatch(yaml, /continue-on-error|always\(\)/);
	const commands = yaml
		.split('  quality:\n')[1]
		.split('  pack:\n')[0]
		.split('\n')
		.filter((line) => line.startsWith('          ') && /^(pnpm |node |test )/.test(line.trim()))
		.map((line) => line.trim());
	assert(commands.length >= 12);
	const script = `
set -e
record(){ echo "$step"; if [[ $step == "$FAIL" ]];then exit 23;fi; step=$((step+1)); }
step=0
pnpm(){ record; }
node(){ record; }
test(){ record; }
git(){ :; }
${commands.join('\n')}
echo pack
`;
	for (let fail = 0; fail <= commands.length; fail++) {
		const run = spawnSync('bash', ['-c', script], {
			encoding: 'utf8',
			env: { FAIL: String(fail) },
		});
		const control = fail === commands.length;
		assert.equal(run.status, control ? 0 : 23, run.stderr);
		const lines = Array.from({ length: Math.min(commands.length, fail + 1) }, (_, i) =>
			String(i),
		);
		if (control) lines.push('pack');
		assert.deepEqual(run.stdout.trim().split('\n'), lines);
	}
});
test('archive audit rejects empty, swapped, duplicate and unresolved packages', () => {
	const dir = mkdtempSync(join(tmpdir(), 'archive-test-'));
	try {
		assert.throws(() => audit(dir, ['a']), /Archive count/);
		const manifest = {
			name: 'a',
			version: '2.1.0',
			publishConfig: { access: 'public' },
			repository: { url: 'git+https://github.com/josh-hemphill/csp-plugins.git' },
			main: 'README.md',
			types: 'README.md',
			exports: {},
		};
		const pack = (file, m) => {
			writeFileSync(join(dir, 'package.json'), JSON.stringify(m));
			for (const f of ['README.md', 'LICENSE']) writeFileSync(join(dir, f), 'test');
			assert.equal(
				spawnSync(
					'tar',
					['-czf', file, '--transform=s,^,package/,', 'package.json', 'README.md', 'LICENSE'],
					{ cwd: dir },
				).status,
				0,
			);
		};
		pack('a.tgz', manifest);
		assert.throws(() => audit(dir, ['b']), /Unexpected package/);
		pack('b.tgz', manifest);
		assert.throws(() => audit(dir, ['a', 'b']), /Unexpected package/);
		pack('b.tgz', { ...manifest, name: 'b', dependencies: { a: 'workspace:*' } });
		assert.throws(() => audit(dir, ['a', 'b']), /Unresolved dependency/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('routine release requires bridge opt-in and never prepares a bootstrap', () => {
	const yaml = readFileSync('.github/workflows/release.yml', 'utf8');
	assert.match(yaml, /typed-bridge:[^]*?type: boolean\s+default: false/);
	assert.match(yaml, /APPROVE_TYPED_BRIDGE: .*inputs.typed-bridge && 'yes' \|\| 'no'/);
	assert.doesNotMatch(yaml, /bootstrap/);
	assert.match(
		yaml,
		/inputs.operation != 'verify' && github.ref == 'refs\/heads\/main' && github.ref_protected/,
	);
});
