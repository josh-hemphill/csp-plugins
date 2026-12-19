import assert from 'node:assert/strict';
import { test } from 'node:test';

import { release, packages, version } from './release.mjs';

function fixture() {
	const plan = {
		sha: 'candidate',
		packages: packages('yes').map((name) => ({ name, version, integrity: name })),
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
		owner: 'owner',
		reviewer: 'reviewer',
		checkedAt: new Date().toISOString(),
		packages: grants,
	};
	for (const { name } of plan.packages) {
		grants[name] = {
			directPublish: true,
			distTag: true,
			integrity: name,
			validated: true,
			previousLatest: '1.0.0',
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
		{ owner: 'reviewer' },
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
