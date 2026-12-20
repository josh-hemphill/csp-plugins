// Build artifacts in a job without registry credentials. Only the protected
// release job can make registry writes, using the exact reviewed archives.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const run = (cmd, args, cwd) =>
	execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
const registry = 'https://registry.npmjs.org';
export const version = '2.1.0';
export const bridgeName = 'csp-typed-directives';
export function packageVersion(name, scopedVersion = version) {
	return name === bridgeName ? '2.0.0' : scopedVersion;
}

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
	if (bridge === 'yes') names.push(bridgeName);
	return names;
}
// Both entry points first audit the archive set against the explicit workflow flag.
export function checkBatch(plan, targets) {
	const ordered = packages(plan.packages.at(-1)?.name === bridgeName ? 'yes' : 'no');
	assert.deepEqual(
		plan.packages.map((p) => p.name),
		ordered,
		'Unexpected batch plan',
	);
	assert(Array.isArray(targets) && targets.length > 0, 'Empty batch');
	assert.deepEqual(targets, ordered.slice(-targets.length), 'Expected ordered remaining packages');
}
const integrity = (file) =>
	'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');

export function audit(dir, names, expectedVersion = version) {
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
				m.version === packageVersion(m.name, expectedVersion) &&
				m.publishConfig?.access === 'public',
			'Unexpected package ' + m.name,
		);
		assert.equal(m.repository.url, 'git+https://github.com/josh-hemphill/csp-plugins.git');
		if (m.name === bridgeName)
			assert.deepEqual(
				m.dependencies,
				{ '@csp-plugins/typed-directives': expectedVersion },
				'Unexpected bridge dependency',
			);
		for (const [name, range] of Object.entries(m.dependencies ?? {})) {
			if (name.startsWith('@csp-plugins/'))
				assert(
					names.includes(name) &&
						names.indexOf(name) < names.indexOf(m.name) &&
						range === expectedVersion,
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
		seen.set(m.name, {
			name: m.name,
			version: m.version,
			file,
			integrity: integrity(path),
		});
	}
	return names.map((n) => seen.get(n));
}

// This immutable version was published before the release workflow was repaired.
// https://github.com/josh-hemphill/csp-plugins/actions/runs/50595520595
const priorReleases = [
	{
		name: '@csp-plugins/typed-directives',
		version: '2.0.0',
		integrity:
			'sha512-O5n6Zmtj9cRdv0Pqm0Kiu0G7j6zU2JoOpR77kplsnMfaaQS39Mu3gkw0Is7bIYSr2s+SXMEReNfLLdLFJnzHqg==',
		sha: '8a2f9f9fcb91fd4142debcd8a3ef86c7f2935e23',
	},
	{
		// https://github.com/josh-hemphill/csp-plugins/actions/runs/50597532160
		name: '@csp-plugins/core',
		version: '2.0.0',
		integrity:
			'sha512-zd34Zrsg20AXWdfwPk9SwZpwqQNfpvhu7r76ku9T7HXYDqyCiNAoXySuYMsqFoySAyK2I3LsAZRnvaTH6JxTAw==',
		sha: '96366944e17b28ab7914f1eaf9aec8a0eb5d5d96',
	},
];

function sourceSha(p, sha) {
	const prior = priorReleases.find((item) => item.name === p.name && item.version === p.version);
	if (!prior) return sha;
	assert.equal(p.integrity, prior.integrity, 'Unexpected initial release digest');
	return prior.sha;
}

export async function alreadyPublished(p, read = metadata) {
	const state = await read(p.name, true);
	if (state === null) return false;
	assert(
		state.versions && typeof state.versions === 'object' && !Array.isArray(state.versions),
		'Invalid registry metadata',
	);
	if (!Object.hasOwn(state.versions, p.version)) return false;
	const dist = state.versions[p.version]?.dist;
	assert.equal(dist?.integrity, p.integrity, 'Published archive mismatch: ' + p.name);
	if (p.version === packageVersion(p.name))
		assert(dist.attestations?.provenance, 'Missing provenance ' + p.name);
	return true;
}

export function preflight(plan, approval, action, now = Date.now()) {
	assert(['next', 'promote', 'recover'].includes(action));
	assert.equal(approval.action, action);
	assert.equal(approval.sha, plan.sha);
	assert.equal(approval.environment, 'npm-release');
	assert.equal(approval.repository, 'josh-hemphill/csp-plugins');
	assert.equal(approval.workflow, 'release.yml');
	// GitHub enforces manual approval by the sole environment reviewer.
	const [maintainer] = approval.repository.split('/');
	assert.equal(approval.owner, maintainer, 'Expected repository owner');
	assert.equal(approval.reviewer, maintainer, 'Expected npm-release reviewer');
	const issued = Date.parse(approval.checkedAt);
	assert(issued <= now && now - issued < 3600000, 'Refresh permission evidence');
	assert.deepEqual(
		Object.keys(approval.packages).toSorted(),
		plan.packages.map((p) => p.name).toSorted(),
	);
	for (const p of plan.packages) {
		const grant = approval.packages[p.name];
		assert(grant.integrity === p.integrity, 'Digest mismatch ' + p.name);
		assert(
			grant.evidence && grant.directPublish === true && grant.distTag === true,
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
		if (action === 'recover' && p.name === approval.target) {
			assert(grant.restoreIntegrity && grant.restoreApproved === true, 'Unapproved restoration');
			assert(
				grant.previousLatest !== p.version &&
					/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(grant.previousLatest),
			);
		}
		if (action === 'promote') {
			assert.equal(grant.smokePassed, true);
			assert.equal(grant.provenanceSha, sourceSha(p, plan.sha));
			assert.equal(grant.provenanceRepository, approval.repository);
		}
	}
}
export async function metadata(name, allowMissing = false) {
	const response = await fetch(registry + '/' + encodeURIComponent(name), {
		cache: 'no-store',
		signal: AbortSignal.timeout(15000),
	});
	if (allowMissing && response.status === 404) return null;
	assert(response.ok, 'Missing registry baseline ' + name);
	return response.json();
}

// npm audit signatures verifies the signed bundles. Bind the verified statement
// to the exact tarball and workflow before advancing a batch.
export function verifyStatement(p, sha, report) {
	const entry = report.verified.find(
		(x) => x.name === p.name && x.version === p.version && x.registry === registry + '/',
	);
	const provenance = entry?.attestationBundles?.find(
		(a) => a.predicateType === 'https://slsa.dev/provenance/v1',
	);
	assert(provenance, 'Missing verified provenance for ' + p.name);
	const statement = JSON.parse(
		Buffer.from(provenance.bundle.dsseEnvelope.payload, 'base64').toString(),
	);
	const expected = 'pkg:npm/' + p.name.replace('@', '%40') + '@' + p.version;
	assert(
		statement.subject.some(
			(s) =>
				s.name === expected &&
				'sha512-' + Buffer.from(s.digest.sha512, 'hex').toString('base64') === p.integrity,
		),
		'Wrong provenance subject',
	);
	const def = statement.predicate.buildDefinition;
	const repo = 'https://github.com/josh-hemphill/csp-plugins';
	assert.deepEqual(def.externalParameters.workflow, {
		ref: 'refs/heads/main',
		repository: repo,
		path: '.github/workflows/release.yml',
	});
	const commit = sourceSha(p, sha);
	assert(
		def.resolvedDependencies.some(
			(d) => d.uri === 'git+' + repo + '@refs/heads/main' && d.digest.gitCommit === commit,
		),
		'Wrong provenance commit',
	);
}

export function confirmRegistry(p, state, execute = execFileSync, batchSha) {
	for (const [spec, want] of [
		[p.name + '@' + p.version, p.version],
		[p.name, state['dist-tags'].latest],
	]) {
		const cwd = mkdtempSync(join(tmpdir(), 'registry-receipt-'));
		try {
			const npm = (args) =>
				execute(
					'npm',
					[...args, '--registry', registry, '--prefer-online', '--ignore-scripts'],
					{
						cwd,
						encoding: 'utf8',
						timeout: 120000,
						maxBuffer: 64 * 1024 * 1024,
						env: { PATH: process.env.PATH, HOME: cwd },
					},
				);
			const observed = JSON.parse(
				npm(['view', p.name + '@' + want, 'dist-tags', 'dist.integrity', 'version', '--json']),
			);
			assert.deepEqual(observed['dist-tags'], state['dist-tags']);
			assert.equal(observed.version, want);
			const integrity = state.versions[want].dist.integrity;
			assert(integrity);
			assert.equal(observed['dist.integrity'], integrity);
			writeFileSync(join(cwd, 'package.json'), '{"private":true}');
			npm(['install', '--no-audit', '--no-fund', '--package-lock', spec]);
			const entry = JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8')).packages[
				'node_modules/' + p.name
			];
			assert.equal(entry.version, want);
			assert.equal(entry.integrity, integrity);
			if (batchSha && spec !== p.name) {
				const report = JSON.parse(
					npm(['audit', 'signatures', '--json', '--include-attestations']),
				);
				verifyStatement(p, batchSha, report);
			}
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	}
}
export async function release(plan, approval, action, read, write, pause = delay, checkpoint) {
	preflight(plan, approval, action);
	const batch = approval.targets !== undefined;
	if (batch) {
		assert(
			checkpoint && action !== 'recover' && approval.target === undefined,
			'Invalid batch mode',
		);
		checkBatch(plan, approval.targets);
	}
	if (action === 'recover') {
		const p = plan.packages.find((item) => item.name === approval.target);
		assert(p && checkpoint, 'Recovery requires target and readback');
		const grant = approval.packages[p.name];
		const restore = { ...p, version: grant.previousLatest, integrity: grant.restoreIntegrity };
		const check = (data) => {
			const tags = data['dist-tags'];
			assert.deepEqual(tags, { ...grant.previousTags, latest: tags.latest });
			assert.equal(data.versions[restore.version]?.dist.integrity, restore.integrity);
			assert.equal(data.versions[p.version]?.dist.integrity, p.integrity);
			assert([p.version, restore.version].includes(tags.latest), 'Unexpected current default');
			return tags.latest === restore.version;
		};
		const before = await read(p.name);
		if (check(before)) return checkpoint(restore, before);
		preflight(plan, approval, action);
		await write(p, action, restore.version);
		const until = Date.now() + 300000;
		for (;;) {
			const state = await read(p.name);
			if (check(state)) return checkpoint(restore, state);
			assert(Date.now() < until, 'Recovery timeout');
			await pause(5000);
		}
	}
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
	// Freeze the exact unfinished suffix. A retry needs a fresh approval
	// after independently reviewing packages completed by the previous run.
	for (const p of plan.packages) {
		const state = await read(p.name);
		const done = verify(p, state, false);
		if (!batch) continue;
		const grant = approval.packages[p.name];
		assert.deepEqual(state['dist-tags'], grant.previousTags, 'Batch baseline changed');
		assert.equal(Boolean(done), !approval.targets.includes(p.name), 'Batch targets changed');
		if (done)
			assert.equal(grant.receiptVerified, true, 'Review preceding receipt before continuing');
		else if (action === 'next')
			assert(!state.versions[p.version], 'Existing immutable version needs reconciliation');
		if (action === 'promote') await checkpoint(p, state);
	}
	for (const p of plan.packages) {
		const data = await read(p.name);
		const done = verify(p, data, false);
		if (batch)
			assert.equal(Boolean(done), !approval.targets.includes(p.name), 'Batch state changed');
		if (done) {
			if (checkpoint) {
				await checkpoint(p, data);
				if (p.name === approval.target) return;
				assert.equal(
					approval.packages[p.name].receiptVerified,
					true,
					'Review preceding receipt before continuing',
				);
			}
			continue;
		}
		if (checkpoint && !batch)
			assert.equal(p.name, approval.target, 'Approve only the next pending package');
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
				if (checkpoint) {
					await checkpoint(p, state);
					if (!batch) return;
				}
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
		for (const p of plan.packages) {
			if (await alreadyPublished(p)) continue;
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
		}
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
	const batch = process.env.RELEASE_BATCH === 'true';
	assert.equal(approval.targets !== undefined, batch, 'Dispatch and approval mode differ');
	if (!batch) assert(names.includes(approval.target));
	await release(
		plan,
		approval,
		action,
		metadata,
		(p, mode, restoreVersion) => {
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
					: ['dist-tag', 'add', p.name + '@' + (restoreVersion ?? p.version), 'latest'],
			);
		},
		delay,
		(p, state) => confirmRegistry(p, state, execFileSync, batch ? sha : undefined),
	);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
