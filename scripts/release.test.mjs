import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { alreadyPublished, confirmRegistry, release, packages, version } from './release.mjs';

const originalSha = '8a2f9f9fcb91fd4142debcd8a3ef86c7f2935e23';
const originalDigest =
	'sha512-O5n6Zmtj9cRdv0Pqm0Kiu0G7j6zU2JoOpR77kplsnMfaaQS39Mu3gkw0Is7bIYSr2s+SXMEReNfLLdLFJnzHqg==';

function fixture() {
	const plan = {
		sha: 'candidate',
		packages: packages('yes').map((name, i) => ({
			name,
			version,
			integrity: i === 0 ? originalDigest : name,
		})),
	};
	const state = {};
	const calls = [];
	const grants = {};
	const approval = {
		action: 'next',
		sha: plan.sha,
		workflow: 'release.yml',
		repository: 'josh-hemphill/csp-plugins',
		environment: 'npm-release',
		owner: 'josh-hemphill',
		reviewer: 'josh-hemphill',
		checkedAt: new Date().toISOString(),
		packages: grants,
	};
	for (const { name, integrity } of plan.packages) {
		grants[name] = {
			directPublish: true,
			distTag: true,
			integrity,
			validated: true,
			previousLatest: '1.0.0',
			previousTags: { latest: '1.0.0' },
			provenanceSha: name === '@csp-plugins/typed-directives' ? originalSha : plan.sha,
			provenanceRepository: approval.repository,
			evidence: 'reviewed',
		};
		state[name] = { 'dist-tags': { latest: '1.0.0' }, versions: {} };
	}
	const read = (name) => state[name];
	const write = (p, action) => {
		calls.push(p.name);
		state[p.name].versions[version] = {
			dist: { integrity: p.integrity, attestations: { provenance: true } },
		};
		state[p.name]['dist-tags'][action === 'next' ? 'next' : 'latest'] = version;
	};
	const run = (writer = write) => release(plan, approval, approval.action, read, writer);
	return { plan, grants, state, calls, approval, write, run };
}

test('invalid evidence stops the entire batch before writes', async () => {
	for (const name of packages('yes')) {
		for (const change of [
			{ directPublish: false },
			{ distTag: false },
			{ directPublish: false, distTag: false },
			{ directPublish: null },
			{ validated: false, createdAt: '2000-01-01' },
			{ integrity: 'other' },
			{ previousLatest: null },
			{ evidence: '' },
		]) {
			const f = fixture();
			Object.assign(f.grants[name], change);
			await assert.rejects(f.run());
			assert.deepEqual(f.calls, []);
		}
	}
	for (const change of [
		{ workflow: 'other.yml' },
		{ environment: 'other' },
		{ sha: 'changed' },
		{ checkedAt: '2000-01-01' },
		{ owner: '' },
		{ reviewer: '' },
		{ owner: 'someone-else', reviewer: 'someone-else' },
		{ reviewer: 'someone-else' },
	]) {
		const f = fixture();
		Object.assign(f.approval, change);
		await assert.rejects(f.run());
		assert.deepEqual(f.calls, []);
	}
	assert.throws(() => packages('typo'));
});
test('stop after denial, reconcile receipts, resume and promote separately', async () => {
	const f = fixture();
	await assert.rejects(
		f.run((p, a) => {
			if (f.calls.length === 2) throw new Error('denied');
			f.write(p, a);
		}),
		/denied/,
	);
	assert.deepEqual(f.calls, packages('yes').slice(0, 2));
	await f.run();
	assert.deepEqual(f.calls, packages('yes'));
	for (const data of Object.values(f.state)) assert.equal(data['dist-tags'].latest, '1.0.0');
	f.approval.action = 'promote';
	await assert.rejects(f.run());
	for (const grant of Object.values(f.grants)) grant.smokePassed = true;
	await f.run();
	assert.deepEqual(f.calls, [...packages('yes'), ...packages('yes')]);
});
test('stop on unexpected latest or digest and on revoked permissions', async () => {
	for (const fault of ['tag', 'integrity', 'permission']) {
		const f = fixture();
		await assert.rejects(
			f.run((p, a) => {
				f.write(p, a);
				if (fault === 'tag') f.state[p.name]['dist-tags'].latest = version;
				if (fault === 'integrity') f.state[p.name].versions[version].dist.integrity = 'changed';
				if (fault === 'permission') f.grants[p.name].directPublish = false;
			}),
		);
		assert.equal(f.calls.length, 1);
	}
});

test('wait for delayed reads and reject drift on any other tag', async () => {
	const f = fixture();
	let stale,
		pauses = 0;
	await release(
		f.plan,
		f.approval,
		'next',
		(name) => stale ?? f.state[name],
		(p, a) => {
			stale = structuredClone(f.state[p.name]);
			f.write(p, a);
		},
		async () => {
			stale = undefined;
			pauses++;
		},
	);
	assert.equal(pauses, f.plan.packages.length);
	f.state[f.plan.packages.at(-1).name]['dist-tags'].beta = 'other';
	await assert.rejects(f.run(), /tag drift/);
});
test('promotion requires independent provenance identity checks', async () => {
	const f = fixture();
	await f.run();
	f.approval.action = 'promote';
	for (const grant of Object.values(f.grants)) grant.smokePassed = true;
	for (const key of ['provenanceSha', 'provenanceRepository']) {
		const last = Object.values(f.grants).at(-1);
		const original = last[key];
		last[key] = 'wrong';
		await assert.rejects(f.run());
		last[key] = original;
		assert.equal(f.calls.length, f.plan.packages.length);
	}
});
test('rehearse both bootstrap outcomes and owner-directed recovery in memory', async () => {
	for (const forced of [false, true]) {
		const f = fixture();
		for (const p of f.plan.packages) {
			const tags = { bootstrap: '2.0.0-rc.1' };
			if (forced) tags.latest = tags.bootstrap;
			f.state[p.name]['dist-tags'] = tags;
			f.grants[p.name].previousTags = structuredClone(tags);
			f.grants[p.name].previousLatest = tags.latest;
		}
		if (!forced) {
			await assert.rejects(f.run(), /Bootstrap required/);
			assert.deepEqual(f.calls, []);
			continue;
		}
		await f.run();
		f.approval.action = 'promote';
		for (const grant of Object.values(f.grants)) grant.smokePassed = true;
		await assert.rejects(
			f.run((p, a) => {
				if (f.calls.length === f.plan.packages.length + 1) throw new Error('revoked');
				f.write(p, a);
			}),
			/revoked/,
		);
		const first = f.plan.packages[0].name;
		assert.equal(f.state[first]['dist-tags'].latest, version);
		f.approval.action = 'recover';
		f.approval.target = first;
		const grant = f.grants[first];
		grant.previousTags.next = version;
		grant.restoreIntegrity = 'prior-digest';
		f.state[first].versions[grant.previousLatest] = { dist: { integrity: 'prior-digest' } };
		const restores = [];
		let stale;
		let pauses = 0;
		const recover = () =>
			release(
				f.plan,
				f.approval,
				'recover',
				(name) => stale ?? f.state[name],
				(p, mode, to) => {
					assert.equal(mode, 'recover');
					restores.push([p.name, to]);
					stale = structuredClone(f.state[p.name]);
					f.state[p.name]['dist-tags'].latest = to;
				},
				async () => {
					pauses++;
					stale = undefined;
				},
				(p, data) => assert.equal(data['dist-tags'].latest, p.version),
			);
		await assert.rejects(recover(), /Unapproved restoration/);
		grant.restoreApproved = true;
		grant.distTag = false;
		await assert.rejects(recover(), /permission/);
		grant.distTag = true;
		grant.restoreIntegrity = 'wrong';
		await assert.rejects(recover());
		assert.deepEqual(restores, []);
		grant.restoreIntegrity = 'prior-digest';
		f.state[first]['dist-tags'].beta = 'unexpected';
		await assert.rejects(recover());
		assert.deepEqual(restores, []);
		delete f.state[first]['dist-tags'].beta;
		await recover();
		assert.equal(pauses, 1);
		await recover();
		assert.deepEqual(restores, [[first, '2.0.0-rc.1']]);
		for (const data of Object.values(f.state))
			assert.equal(data['dist-tags'].latest, '2.0.0-rc.1');
	}
});

test('protected dispatch checks receipts and advances only its approved target', async () => {
	const f = fixture();
	const [first, second] = f.plan.packages;
	const run = (check) =>
		release(f.plan, f.approval, 'next', (name) => f.state[name], f.write, undefined, check);
	f.approval.target = second.name;
	await assert.rejects(
		run(() => {}),
		/next pending/,
	);
	assert.deepEqual(f.calls, []);
	f.approval.target = first.name;
	await assert.rejects(
		run(() => {
			throw new Error('install mismatch');
		}),
		/install mismatch/,
	);
	await run(() => {});
	assert.deepEqual(f.calls, [first.name]);
	f.approval.target = second.name;
	await assert.rejects(
		run(() => {}),
		/preceding receipt/,
	);
	f.grants[first.name].receiptVerified = true;
	await run(() => {});
	assert.deepEqual(f.calls, [first.name, second.name]);
});

test('independent npm views and isolated installs must match registry receipts', () => {
	const p = { name: '@csp-plugins/core', version };
	const state = {
		'dist-tags': { latest: '1.0.0', next: version },
		versions: {
			[version]: { dist: { integrity: 'new' } },
			'1.0.0': { dist: { integrity: 'old' } },
		},
	};
	for (const fault of ['view', 'install', 'none']) {
		const installed = [];
		const execute = (cmd, args, { cwd, env }) => {
			assert.equal(cmd, 'npm');
			assert(args.includes('--ignore-scripts'));
			assert.deepEqual(Object.keys(env).toSorted(), ['HOME', 'PATH']);
			if (args[0] === 'view') {
				const v = args[1].split('@').at(-1);
				return JSON.stringify({
					version: v,
					'dist-tags': state['dist-tags'],
					'dist.integrity': fault === 'view' ? 'wrong' : state.versions[v].dist.integrity,
				});
			}
			const v = installed.length ? '1.0.0' : version;
			installed.push(args[4]);
			writeFileSync(
				join(cwd, 'package-lock.json'),
				JSON.stringify({
					packages: {
						['node_modules/' + p.name]: {
							version: v,
							integrity: fault === 'install' ? 'wrong' : state.versions[v].dist.integrity,
						},
					},
				}),
			);
		};
		if (fault === 'none') {
			confirmRegistry(p, state, execute);
			assert.deepEqual(installed, [p.name + '@' + version, p.name]);
		} else assert.throws(() => confirmRegistry(p, state, execute), /wrong/);
	}
});

test('pack reuses only a matching registry version and requires stable provenance', async () => {
	const p = fixture().plan.packages[0];
	const other = '2.0.0-rc.1';
	const read = (dist) => async () => ({
		versions: { [version]: { dist }, [other]: { dist: { integrity: 'rc' } } },
	});
	assert.equal(await alreadyPublished(p, async () => null), false);
	assert.equal(await alreadyPublished(p, async () => ({ versions: { [other]: {} } })), false);
	await assert.rejects(
		alreadyPublished(p, async () => {
			throw new Error('offline');
		}),
		/offline/,
	);
	await assert.rejects(
		alreadyPublished(p, async () => ({})),
		/Invalid registry/,
	);
	await assert.rejects(alreadyPublished(p, read({ integrity: 'bad' })), /archive mismatch/);
	await assert.rejects(
		alreadyPublished(p, read({ integrity: p.integrity })),
		/Missing provenance/,
	);
	assert.equal(
		await alreadyPublished(
			p,
			read({ integrity: p.integrity, attestations: { provenance: true } }),
		),
		true,
	);
	assert.equal(await alreadyPublished({ ...p, version: other, integrity: 'rc' }, read({})), true);
});
test('promotion binds the first immutable archive to its original workflow commit', async () => {
	for (const change of ['sha', 'digest', 'other package']) {
		const f = fixture();
		await f.run();
		f.approval.action = 'promote';
		for (const grant of Object.values(f.grants)) grant.smokePassed = true;
		const [first, second] = f.plan.packages;
		if (change === 'sha') f.grants[first.name].provenanceSha = f.plan.sha;
		if (change === 'digest') first.integrity = f.grants[first.name].integrity = 'changed';
		if (change === 'other package') f.grants[second.name].provenanceSha = originalSha;
		await assert.rejects(f.run(), { code: 'ERR_ASSERTION' });
		assert.equal(f.calls.length, f.plan.packages.length);
	}
});
