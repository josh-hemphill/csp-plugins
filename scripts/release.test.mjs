import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
	verifyStatement,
	alreadyPublished,
	confirmRegistry,
	release,
	packages,
	packageVersion,
	version,
} from './release.mjs';

function fixture() {
	const plan = {
		sha: 'candidate',
		packages: packages('yes').map((name, i) => ({
			name,
			version: packageVersion(name),
			integrity: 'sha512-' + Buffer.alloc(64, i + 1).toString('base64'),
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
			provenanceSha: plan.sha,
			provenanceRepository: approval.repository,
			evidence: 'reviewed',
		};
		state[name] = { 'dist-tags': { latest: '1.0.0' }, versions: {} };
	}
	const read = (name) => state[name];
	const write = (p, action) => {
		calls.push(p.name);
		state[p.name].versions[p.version] = {
			dist: { integrity: p.integrity, attestations: { provenance: true } },
		};
		state[p.name]['dist-tags'][action === 'next' ? 'next' : 'latest'] = p.version;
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
				if (fault === 'integrity')
					f.state[p.name].versions[p.version].dist.integrity = 'changed';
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
	await assert.rejects(
		alreadyPublished({ ...p, version: other, integrity: 'rc' }, read({})),
		/Missing provenance/,
	);
});

function batchFixture() {
	const f = fixture();
	delete f.grants[f.plan.packages.pop().name];
	for (const p of f.plan.packages.slice(0, 2)) {
		f.write(p, 'next');
		f.grants[p.name].receiptVerified = true;
		f.grants[p.name].previousTags.next = version;
	}
	f.calls.length = 0;
	f.approval.targets = packages().slice(2);
	const receipts = [];
	const batch = (check = () => {}) =>
		release(
			f.plan,
			f.approval,
			f.approval.action,
			(n) => f.state[n],
			f.write,
			undefined,
			(p, s) => {
				receipts.push(p.name);
				check(p, s);
			},
		);
	return { ...f, batch, receipts };
}

test('batch publishes five then promotes seven with separate approval and per-package checks', async () => {
	const f = batchFixture();
	await f.batch();
	assert.deepEqual(f.calls, packages().slice(2));
	assert.deepEqual(f.receipts, packages());
	for (const name of packages()) assert.equal(f.state[name]['dist-tags'].latest, '1.0.0');
	f.approval.action = 'promote';
	f.approval.targets = packages();
	for (const grant of Object.values(f.grants)) grant.previousTags.next = version;
	await assert.rejects(f.batch());
	for (const grant of Object.values(f.grants)) grant.smokePassed = true;
	f.calls.length = 0;
	f.receipts.length = 0;
	await assert.rejects(
		f.batch((p) => {
			if (p.name === packages().at(-1)) throw new Error('bad signature');
		}),
		/bad signature/,
	);
	assert.deepEqual(f.calls, []);
	f.receipts.length = 0;
	await f.batch();
	assert.deepEqual(f.calls, packages());
	assert.deepEqual(f.receipts, [...packages(), ...packages()]);
	for (const name of packages()) assert.equal(f.state[name]['dist-tags'].latest, version);
});
test('batch refuses incomplete, reordered, stale or mixed approvals before writing', async () => {
	const names = packages();
	for (const targets of [
		[],
		names,
		names.slice(3),
		names.slice(2, 5),
		names.slice(2).toReversed(),
		[names[2], names[2]],
		['other'],
	]) {
		const f = batchFixture();
		f.approval.targets = targets;
		await assert.rejects(f.batch(), /batch|Batch|ordered/);
		assert.deepEqual(f.calls, []);
	}
	for (const change of [
		(f) => (f.approval.target = names[2]),
		(f) => (f.approval.action = 'recover'),
		(f) => (f.grants[names[1]].receiptVerified = false),
		(f) => (f.state[names.at(-1)]['dist-tags'].beta = 'other'),
		(f) =>
			(f.state[names.at(-1)].versions[version] = {
				dist: {
					integrity: f.grants[names.at(-1)].integrity,
					attestations: { provenance: true },
				},
			}),
	]) {
		const f = batchFixture();
		change(f);
		await assert.rejects(f.batch());
		assert.deepEqual(f.calls, []);
	}
});
test('batch stops on a failed receipt and resumes only after reviewing the completed prefix', async () => {
	const f = batchFixture(),
		names = packages();
	await assert.rejects(
		f.batch((p) => {
			if (p.name === names[3]) throw new Error('install failed');
		}),
		/install failed/,
	);
	assert.deepEqual(f.calls, names.slice(2, 4));
	await assert.rejects(f.batch(), /baseline changed/);
	f.approval.targets = names.slice(4);
	for (const n of names.slice(2, 4)) f.grants[n].previousTags.next = version;
	await assert.rejects(f.batch(), /preceding receipt/);
	for (const n of names.slice(2, 4)) f.grants[n].receiptVerified = true;
	await f.batch();
	assert.deepEqual(f.calls, names.slice(2));
});
for (const [index, subjectName] of [
	[1, '%40csp-plugins/core'],
	[-1, 'csp-typed-directives'],
]) {
	test('bind verified npm statement to digest, workflow and commit for ' + subjectName, () => {
		const p = fixture().plan.packages.at(index);
		const repo = 'https://github.com/josh-hemphill/csp-plugins';
		const check = (change) => {
			const subject = {
				name: 'pkg:npm/' + subjectName + '@' + p.version,
				digest: { sha512: Buffer.from(p.integrity.slice(7), 'base64').toString('hex') },
			};
			const workflow = {
				repository: repo,
				path: '.github/workflows/release.yml',
				ref: 'refs/heads/main',
			};
			const dep = {
				uri: 'git+' + repo + '@refs/heads/main',
				digest: { gitCommit: 'candidate' },
			};
			change(subject, workflow, dep);
			const statement = {
				subject: [subject],
				predicate: {
					buildDefinition: { externalParameters: { workflow }, resolvedDependencies: [dep] },
				},
			};
			const payload = Buffer.from(JSON.stringify(statement)).toString('base64');
			const bundle = {
				predicateType: 'https://slsa.dev/provenance/v1',
				bundle: { dsseEnvelope: { payload } },
			};
			verifyStatement(p, 'candidate', {
				verified: [
					{
						name: p.name,
						version: p.version,
						registry: 'https://registry.npmjs.org/',
						attestationBundles: [bundle],
					},
				],
			});
		};
		check(() => {});
		assert.throws(() => verifyStatement(p, 'candidate', { verified: [] }), /Missing verified/);
		for (const mutate of [
			(s) => (s.name = 'wrong'),
			(s) => (s.digest.sha512 = '00'),
			(_, w) => (w.path = 'other'),
			(_, w) => (w.repository = 'other'),
			(_, w) => (w.ref = 'other'),
			(_, w, d) => (d.digest.gitCommit = 'wrong'),
		])
			assert.throws(() => check(mutate), { code: 'ERR_ASSERTION' });
	});
}
test('batch rechecks approval age and registry state between writes', async () => {
	for (const fault of ['expired', 'concurrent']) {
		const f = batchFixture();
		const names = packages();
		await assert.rejects(
			f.batch((p) => {
				if (p.name !== names[2]) return;
				if (fault === 'expired') f.approval.checkedAt = '2000-01-01';
				else {
					const next = f.plan.packages[3];
					f.state[next.name].versions[version] = {
						dist: { integrity: next.integrity, attestations: { provenance: true } },
					};
					f.state[next.name]['dist-tags'].next = version;
				}
			}),
			fault === 'expired' ? /Refresh permission/ : /Batch state changed/,
		);
		assert.deepEqual(f.calls, [names[2]]);
	}
});

for (const bridge of ['no', 'yes']) {
	test('release both stages with typed bridge flag ' + bridge, async () => {
		const f = fixture();
		const names = packages(bridge);
		if (bridge === 'no') delete f.grants[f.plan.packages.pop().name];
		for (const { name } of f.plan.packages) {
			const old = name === 'csp-typed-directives' ? '1.2.0' : '2.0.0';
			const tags = { latest: old, next: old };
			f.state[name]['dist-tags'] = { ...tags };
			Object.assign(f.grants[name], { previousLatest: old, previousTags: tags });
		}
		const receipts = [];
		const run = () =>
			release(
				f.plan,
				f.approval,
				f.approval.action,
				(n) => f.state[n],
				f.write,
				undefined,
				(p) => receipts.push(p.name),
				bridge,
			);
		f.approval.targets = names.toReversed();
		await assert.rejects(run(), /ordered/);
		f.approval.targets = packages(bridge === 'yes' ? 'no' : 'yes');
		await assert.rejects(run(), /ordered/);
		assert.deepEqual(f.calls, []);
		f.approval.targets = names;
		await run();
		assert.deepEqual(f.calls, names);
		assert.deepEqual(receipts, names);
		f.calls.length = 0;
		f.approval.action = 'promote';
		for (const name of names) {
			const expected = name === 'csp-typed-directives' ? '2.0.0' : '2.1.0';
			assert.equal(f.state[name]['dist-tags'].next, expected);
			assert.equal(f.state[name]['dist-tags'].latest, f.grants[name].previousLatest);
			f.grants[name].previousTags.next = expected;
		}
		await assert.rejects(run(), /Missing smoke evidence/);
		assert.deepEqual(f.calls, []);
		for (const g of Object.values(f.grants)) g.smokePassed = true;
		const last = f.state[names.at(-1)].versions[packageVersion(names.at(-1))].dist;
		delete last.attestations;
		await assert.rejects(run(), /Missing provenance/);
		assert.deepEqual(f.calls, []);
		last.attestations = { provenance: true };
		await run();
		assert.deepEqual(f.calls, names);
		for (const name of names)
			assert.equal(f.state[name]['dist-tags'].latest, packageVersion(name));
	});
}

test('resume only the bridge after reviewing all seven scoped receipts', async () => {
	const f = fixture();
	f.approval.targets = packages('yes');
	const run = (bridge, checkpoint) =>
		release(
			f.plan,
			f.approval,
			'next',
			(name) => f.state[name],
			f.write,
			undefined,
			checkpoint,
			bridge,
		);
	const checked = [];
	const receipt = (p) => checked.push(p.name);
	await assert.rejects(run('no', receipt), /Unexpected batch plan/);
	assert.deepEqual(f.calls, []);
	await assert.rejects(
		run('yes', (p) => {
			if (p.name === '@csp-plugins/cli') throw new Error('interrupted');
		}),
		/interrupted/,
	);
	assert.deepEqual(f.calls, packages());
	f.approval.targets = ['csp-typed-directives'];
	for (const name of packages()) f.grants[name].previousTags.next = version;
	await assert.rejects(run('yes', receipt), /preceding receipt/);
	assert.deepEqual(f.calls, packages());
	for (const name of packages()) f.grants[name].receiptVerified = true;
	await run('yes', receipt);
	assert.deepEqual(checked, packages('yes'));
	assert.deepEqual(f.calls, packages('yes'));
	assert.equal(f.state['csp-typed-directives']['dist-tags'].next, '2.0.0');
});
