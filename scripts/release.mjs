// Build artifacts in a job without registry credentials. Only the protected
// release job can make registry writes, using the exact reviewed archives.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const run = (cmd, args, cwd) =>
	execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
const registry = 'https://registry.npmjs.org';
export const version = '2.0.0';
export function packages(bridge = 'no') {
	assert(['yes', 'no'].includes(bridge), 'Invalid typed bridge flag');
	const names = [
		'typed-directives',
		'core',
		'adapters',
		'basic-fscache',
		'shared',
		'unplugin',
		'cli',
	].map((n) => '@csp-plugins/' + n);
	if (bridge === 'yes') names.push('csp-typed-directives');
	return names;
}
const integrity = (file) =>
	'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');

export function audit(dir, names) {
	const files = readdirSync(dir).filter((f) => f.endsWith('.tgz'));
	assert.equal(files.length, names.length, 'Archive count');
	const seen = new Map();
	for (const file of files) {
		const path = join(dir, file);
		const entries = run('tar', ['-tzf', path]).split('\n');
		for (const entry of entries)
			assert(
				/^package\/(dist\/[\w./-]+\.(?:mjs|mts)|package\.json|README\.md|LICENSE|CHANGELOG\.md)$/.test(
					entry,
				) && !entry.includes('..'),
				entry,
			);
		const json = run('tar', ['-xOzf', path, 'package/package.json']);
		assert(!/(workspace:|catalog:|file:|link:)/.test(json), 'Unresolved dependency');
		const m = JSON.parse(json);
		assert(
			names.includes(m.name) &&
				!seen.has(m.name) &&
				!m.private &&
				m.version === version &&
				m.publishConfig?.access === 'public',
			'Unexpected package ' + m.name,
		);
		assert.equal(m.repository.url, 'git+https://github.com/josh-hemphill/csp-plugins.git');
		for (const [name, range] of Object.entries(m.dependencies ?? {})) {
			if (name.startsWith('@csp-plugins/'))
				assert(
					names.includes(name) &&
						names.indexOf(name) < names.indexOf(m.name) &&
						range === version,
					'Broken dependency ' + name,
				);
		}
		for (const item of [
			'LICENSE',
			'README.md',
			m.main,
			m.types,
			...Object.values(m.exports).flatMap((v) => [v.types, v.import]),
			...Object.values(m.bin ?? {}),
		]) {
			assert(entries.includes('package/' + item.replace(/^\.\//, '')), item);
		}
		for (const entry of entries.filter((e) => e.startsWith('package/dist/'))) {
			const source = run('tar', ['-xOzf', path, entry]);
			assert(
				!/(?:from\s*|import\s*\()['"][^'"]*(?:\/src\/[^'"]*|\.ts)['"]/.test(source),
				'Source import ' + entry,
			);
			if (entry === 'package/dist/cli.mjs') assert(source.startsWith('#!/usr/bin/env node'));
		}
		seen.set(m.name, { name: m.name, version, file, integrity: integrity(path) });
	}
	return names.map((n) => seen.get(n));
}

export function preflight(plan, approval, action, now = Date.now()) {
	assert(['next', 'promote'].includes(action));
	assert.equal(approval.action, action);
	assert.equal(approval.sha, plan.sha);
	assert.equal(approval.environment, 'npm-release');
	assert.equal(approval.repository, 'josh-hemphill/csp-plugins');
	assert.equal(approval.workflow, 'release.yml');
	assert(approval.reviewer && approval.owner && approval.owner !== approval.reviewer);
	const issued = Date.parse(approval.checkedAt);
	assert(issued <= now && now - issued < 3600000, 'Refresh permission evidence');
	assert.deepEqual(
		Object.keys(approval.packages).toSorted(),
		plan.packages.map((p) => p.name).toSorted(),
	);
	for (const p of plan.packages) {
		const grant = approval.packages[p.name];
		assert(
			grant.integrity === p.integrity &&
				grant.evidence &&
				grant.directPublish === true &&
				grant.distTag === true,
			'Missing direct publish or tag permission for ' + p.name,
		);
		assert(
			grant.validated === true ||
				(Date.parse(grant.createdAt) <= now &&
					now - Date.parse(grant.createdAt) < 48 * 3600000),
			'Expired publisher ' + p.name,
		);
		assert(
			typeof grant.previousLatest === 'string' && grant.previousLatest,
			'Bootstrap required ' + p.name,
		);
		assert.equal(grant.previousTags.latest, grant.previousLatest);
		if (action === 'promote') {
			assert.equal(grant.smokePassed, true);
			assert.equal(grant.provenanceSha, plan.sha);
			assert.equal(grant.provenanceRepository, approval.repository);
		}
	}
}
async function metadata(name) {
	const response = await fetch(registry + '/' + encodeURIComponent(name), {
		cache: 'no-store',
		signal: AbortSignal.timeout(15000),
	});
	assert(response.ok, 'Missing registry baseline ' + name);
	return response.json();
}
export async function release(plan, approval, action, read, write, pause = delay) {
	preflight(plan, approval, action);
	function verify(p, data, complete) {
		const tags = data['dist-tags'];
		const old = approval.packages[p.name].previousLatest;
		const current = data.versions[p.version];
		const expected = { ...approval.packages[p.name].previousTags };
		if (tags.next === p.version) expected.next = p.version;
		if (action === 'promote' && tags.latest === p.version) expected.latest = p.version;
		assert.deepEqual(tags, expected, 'Unexpected tag drift ' + p.name);
		assert(
			tags.latest === old || (action === 'promote' && tags.latest === p.version),
			'Unexpected latest ' + p.name,
		);
		if (current) {
			assert.equal(current.dist.integrity, p.integrity);
			assert(current.dist.attestations?.provenance, 'Missing provenance ' + p.name);
		}
		if (action === 'promote' || complete)
			assert(current && tags.next === p.version, 'Missing verified next ' + p.name);
		if (complete && action === 'promote') assert.equal(tags.latest, p.version);
		return current && tags[action === 'next' ? 'next' : 'latest'] === p.version;
	}
	for (const p of plan.packages) verify(p, await read(p.name), false);
	for (const p of plan.packages) {
		const data = await read(p.name);
		if (verify(p, data, false)) continue;
		assert(
			action !== 'next' || !data.versions[p.version],
			'Existing immutable version needs reconciliation',
		);
		preflight(plan, approval, action);
		await write(p, action);
		const until = Date.now() + 300000;
		for (;;) {
			const state = await read(p.name);
			if (verify(p, state, false)) {
				verify(p, state, true);
				break;
			}
			assert(Date.now() < until, 'Readback timeout ' + p.name);
			await pause(5000);
		}
	}
}

async function main() {
	const [action, folder] = process.argv.slice(2);
	const dir = resolve(folder);
	const names = packages(process.env.APPROVE_TYPED_BRIDGE);
	const sha = run('git', ['rev-parse', 'HEAD']);
	assert(!run('git', ['status', '--porcelain']), 'Dirty checkout');
	if (action === 'pack') {
		mkdirSync(dir, { recursive: true });
		assert(!readdirSync(dir).length, 'Use an empty artifact directory');
		for (const name of names)
			run('pnpm', ['pack', '--pack-destination', dir], 'packages/' + name.split('/').pop());
	}
	const plan = { sha, packages: audit(dir, names) };
	const manifest = join(dir, 'release.json');
	const npm = (args) =>
		execFileSync('npm', [...args, '--registry', registry], { cwd: dir, stdio: 'inherit' });
	if (action === 'pack') {
		for (const p of plan.packages)
			npm([
				'publish',
				join(dir, p.file),
				'--ignore-scripts',
				'--dry-run',
				'--access',
				'public',
				'--tag',
				'next',
			]);
		writeFileSync(manifest, JSON.stringify(plan, null, 2));
		console.log(plan);
		return;
	}
	assert.deepEqual(plan, JSON.parse(readFileSync(manifest, 'utf8')));
	assert(
		process.env.GITHUB_ACTIONS === 'true' &&
			process.env.GITHUB_REF === 'refs/heads/main' &&
			process.env.GITHUB_SHA === sha &&
			process.env.GITHUB_REPOSITORY === 'josh-hemphill/csp-plugins' &&
			process.env.GITHUB_WORKFLOW_REF ===
				'josh-hemphill/csp-plugins/.github/workflows/release.yml@refs/heads/main',
	);
	assert(
		process.env.ACTIONS_ID_TOKEN_REQUEST_URL &&
			!process.env.NODE_AUTH_TOKEN &&
			!process.env.NPM_TOKEN,
	);
	const approval = JSON.parse(process.env.RELEASE_APPROVAL);
	assert(process.env.GITHUB_RUN_ID && process.env.GITHUB_RUN_ATTEMPT);
	assert.equal(approval.runId, process.env.GITHUB_RUN_ID);
	assert.equal(approval.runAttempt, process.env.GITHUB_RUN_ATTEMPT);
	await release(plan, approval, action, metadata, (p, mode) => {
		const file = join(dir, p.file);
		assert.equal(integrity(file), p.integrity);
		npm(
			mode === 'next'
				? [
						'publish',
						file,
						'--ignore-scripts',
						'--provenance',
						'--access',
						'public',
						'--tag',
						'next',
					]
				: ['dist-tag', 'add', p.name + '@' + p.version, 'latest'],
		);
	});
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
