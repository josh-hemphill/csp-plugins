// First-name preparation and guided local publication. Never publish from CI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import {
	alreadyPublished,
	audit,
	confirmRegistry,
	metadata,
	packages,
	version,
} from './release.mjs';

export const rc = version + '-rc.1';
const names = packages();
const registry = 'https://registry.npmjs.org';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const npm = (cwd, args) =>
	execFileSync('npm', [...args, '--registry', registry, '--ignore-scripts'], {
		cwd,
		stdio: 'inherit',
	});

export function rewrite(m) {
	assert(names.includes(m.name) && m.version === version);
	m.version = rc;
	for (const section of [
		'dependencies',
		'devDependencies',
		'peerDependencies',
		'optionalDependencies',
	]) {
		for (const key of Object.keys(m[section] ?? {})) {
			if (!key.startsWith('@csp-plugins/')) continue;
			assert(
				names.includes(key) && m[section][key] === version,
				'Unexpected internal dependency ' + key,
			);
			m[section][key] = rc;
		}
	}
	return m;
}

async function prepare(stable, out, sha) {
	const source = audit(stable, names);
	assert.deepEqual(json(join(stable, 'release.json')), { sha, packages: source });
	mkdirSync(out, { recursive: true });
	assert.equal(readdirSync(out).length, 0, 'Choose an empty output directory');
	for (const p of source) {
		const cwd = mkdtempSync(join(tmpdir(), 'csp-rc-'));
		try {
			const tar = (args) => execFileSync('tar', args, { cwd, encoding: 'utf8' });
			const archive = join(stable, p.file);
			const entries = tar(['-tzf', archive]).trim().split('\n');
			assert.equal(new Set(entries).size, entries.length);
			assert(
				tar(['-tvzf', archive])
					.trim()
					.split('\n')
					.every((line) => line.startsWith('-')),
				'Only regular files',
			);
			tar(['--same-permissions', '-xzf', archive]);
			const path = join(cwd, 'package/package.json');
			writeFileSync(path, JSON.stringify(rewrite(json(path)), null, 2) + '\n');
			tar([
				'--mtime=@0',
				'--owner=0',
				'--group=0',
				'--numeric-owner',
				'-czf',
				join(out, p.file.replace(version, rc)),
				...entries,
			]);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	}
	const plan = { sha, packages: audit(out, names, rc) };
	for (const p of plan.packages) {
		if (await alreadyPublished(p)) continue;
		npm(out, [
			'publish',
			join(out, p.file),
			'--dry-run',
			'--access',
			'public',
			'--tag',
			'bootstrap',
		]);
	}
	execFileSync(process.execPath, ['scripts/consumer-smoke.mjs', out, rc], { stdio: 'inherit' });
	const file = join(out, 'bootstrap.json');
	writeFileSync(file, JSON.stringify(plan, null, 2) + '\n');
	console.log('Review bootstrap.json and record SHA-256', digest(file));
}

function verify(p, state, allowPartial = false) {
	assert.deepEqual(
		Object.keys(state.versions),
		[rc],
		'Unexpected existing versions for ' + p.name,
	);
	assert.equal(state.versions[rc].dist.integrity, p.integrity, 'Unexpected archive for ' + p.name);
	const tags = state['dist-tags'] ?? {};
	if (
		allowPartial &&
		(!tags.latest || !tags.bootstrap) &&
		Object.entries(tags).every(
			([key, value]) => ['bootstrap', 'latest'].includes(key) && value === rc,
		)
	)
		return false;
	assert.deepEqual(
		state['dist-tags'],
		{ bootstrap: rc, latest: rc },
		'Reconcile bootstrap and latest tags for ' + p.name,
	);
	return true;
}

export async function walk(plan, { read, write, receipt, trust, pause = delay }) {
	// Reject collisions anywhere before the first write. Only a verified prefix can resume.
	const existing = new Set();
	let gap = false;
	for (const p of plan.packages) {
		const state = await read(p.name);
		if (!state) gap = true;
		else {
			assert(!gap, 'Noncontiguous bootstrap');
			existing.add(p.name);
			verify(p, state);
		}
	}
	for (const p of plan.packages) {
		let state = await read(p.name);
		assert.equal(
			Boolean(state),
			existing.has(p.name),
			'Registry existence changed for ' + p.name,
		);
		if (!state) {
			await write(p);
			for (let attempt = 0; attempt <= 60; attempt++) {
				state = await read(p.name);
				if (attempt === 60 || (state && verify(p, state, true))) break;
				await pause(5000);
			}
			assert(state, 'Registry visibility timeout. Inspect before resuming.');
		}
		verify(p, state);
		await receipt(p, state);
		await trust(p);
	}
}

export function checkSession(env, tty, npmVersion, actual, approved) {
	assert(!env.CI && !env.GITHUB_ACTIONS && tty, 'Interactive local use only');
	assert(!env.NODE_AUTH_TOKEN && !env.NPM_TOKEN, 'Use interactive login');
	assert.equal(env.APPROVE_TYPED_BRIDGE ?? 'no', 'no', 'Scoped names only');
	assert.equal(npmVersion, '11.21.0', 'Use reviewed npm version');
	assert.equal(actual, approved, 'Supply the reviewed manifest digest');
}

async function publish(dir, sha, approved) {
	const file = join(dir, 'bootstrap.json');
	checkSession(
		process.env,
		process.stdin.isTTY && process.stdout.isTTY,
		execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
		digest(file),
		approved,
	);
	const plan = json(file);
	assert.deepEqual(plan, { sha, packages: audit(dir, names, rc) });
	const ask = async (message) => {
		const prompt = createInterface({ input: process.stdin, output: process.stdout });
		try {
			assert.equal(await prompt.question(message + ' Type yes to continue: '), 'yes', 'Stopped');
		} finally {
			prompt.close();
		}
	};
	const checkMain = () =>
		assert.equal(
			git(
				'ls-remote',
				'https://github.com/josh-hemphill/csp-plugins.git',
				'refs/heads/main',
			).split(/\s/)[0],
			sha,
			'Use the reviewed main commit',
		);
	checkMain();
	npm(dir, ['whoami']);
	await ask(
		'Owner approved all seven public RCs, possible default installs, recovery owner, 2FA and bootstrap provenance exception?',
	);
	await walk(plan, {
		read: (name) => metadata(name, true),
		write: async (p) => {
			await ask('Publish public ' + p.name + '@' + rc + ' ' + p.integrity + '?');
			checkMain();
			assert.deepEqual(audit(dir, names, rc), plan.packages);
			assert.equal(await metadata(p.name, true), null, 'Name now exists');
			npm(dir, ['publish', join(dir, p.file), '--access', 'public', '--tag', 'bootstrap']);
		},
		receipt: confirmRegistry,
		trust: (p) =>
			ask(
				'Verified ' +
					p.name +
					' installs. Configure npm trust for josh-hemphill/csp-plugins release.yml npm-release with publish and dist-tag rights. Done?',
			),
	});
}

export async function draft(plan, read, action, runId, runAttempt, target, ...more) {
	assert(['next', 'promote', 'recover'].includes(action));
	for (const id of [runId, runAttempt]) assert.match(id, /^[1-9]\d*$/, 'Invalid run identity');
	const batch = target === '--batch';
	if (batch) {
		assert(action !== 'recover' && more.length > 0, 'Invalid batch');
		assert.deepEqual(
			plan.packages.map((p) => p.name),
			names,
		);
		assert.deepEqual(more, names.slice(-more.length));
	} else assert(!more.length && plan.packages.some((p) => p.name === target));
	const grants = {};
	for (const p of plan.packages) {
		const state = await read(p.name);
		const tags = state?.['dist-tags'] ?? {};
		grants[p.name] = {
			integrity: p.integrity,
			previousTags: tags,
			previousLatest: tags.latest ?? null,
			evidence: '',
			directPublish: false,
			distTag: false,
			validated: false,
			createdAt: null,
			receiptVerified: false,
			smokePassed: false,
			provenanceRepository: null,
			provenanceSha: null,
			restoreApproved: false,
			restoreIntegrity: null,
		};
	}
	return {
		sha: plan.sha,
		repository: 'josh-hemphill/csp-plugins',
		workflow: 'release.yml',
		environment: 'npm-release',
		owner: '',
		reviewer: '',
		checkedAt: null,
		action,
		runId,
		runAttempt,
		...(batch ? { targets: more } : { target }),
		packages: grants,
	};
}

async function main() {
	const [action, folder, ...args] = process.argv.slice(2);
	const dir = resolve(folder);
	assert(!git('status', '--porcelain'), 'Dirty checkout');
	const sha = git('rev-parse', 'HEAD');
	if (action === 'draft') {
		const plan = json(join(dir, 'release.json'));
		assert.deepEqual(plan, {
			sha,
			packages: audit(dir, packages(process.env.APPROVE_TYPED_BRIDGE)),
		});
		console.log(
			JSON.stringify(await draft(plan, (name) => metadata(name, true), ...args), null, 2),
		);
		return;
	}
	assert.equal(process.env.APPROVE_TYPED_BRIDGE ?? 'no', 'no');
	if (action === 'prepare') return prepare(dir, resolve(args[0]), sha);
	assert.equal(action, 'publish');
	await publish(dir, sha, args[0]);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
