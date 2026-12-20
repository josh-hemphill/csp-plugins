import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkSession, draft, rc, rewrite, walk } from './bootstrap.mjs';
import { packages, preflight, version } from './release.mjs';

const plan = {
	sha: 'reviewed',
	packages: packages().map((name) => ({ name, version: rc, integrity: name })),
};
function fixture() {
	const states = new Map(),
		calls = [];
	const hooks = {
		read: (name) => states.get(name),
		write: (p) => {
			calls.push('write ' + p.name);
			states.set(p.name, {
				'dist-tags': { bootstrap: rc, latest: rc },
				versions: { [rc]: { dist: { integrity: p.integrity } } },
			});
		},
		receipt: (p) => calls.push('install ' + p.name),
		trust: (p) => calls.push('trust ' + p.name),
		pause: () => {},
	};
	return { states, calls, hooks };
}
test('rewrite keeps external pins and rejects unknown names or versions', () => {
	const [a, b] = packages();
	const m = { name: b, version, dependencies: { [a]: version, external: version } };
	assert.deepEqual(rewrite(m).dependencies, { [a]: rc, external: version });
	assert.throws(() => rewrite(m));
	assert.throws(() => rewrite({ name: 'vite-plugin-csp', version }));
	assert.throws(() =>
		rewrite({ name: a, version, dependencies: { '@csp-plugins/bad': version } }),
	);
});
test('guided bootstrap resumes from verified prefix after trust interruption', async () => {
	const { hooks, calls } = fixture();
	await assert.rejects(
		walk(plan, {
			...hooks,
			trust: () => {
				throw new Error('pause');
			},
		}),
		/pause/,
	);
	await walk(plan, hooks);
	assert.deepEqual(calls.slice(0, 4), [
		'write ' + packages()[0],
		'install ' + packages()[0],
		'install ' + packages()[0],
		'trust ' + packages()[0],
	]);
	assert.deepEqual(
		calls.filter((v) => v.startsWith('write')),
		packages().map((n) => 'write ' + n),
	);
});
test('abort on conflicts, missing latest, partial readback or failed install', async () => {
	for (const fault of ['gap', 'digest', 'tag', 'timeout', 'install', 'denied']) {
		const { hooks, calls, states } = fixture();
		if (fault === 'gap') {
			hooks.write(plan.packages[6]);
			calls.length = 0;
		}
		await assert.rejects(
			walk(plan, {
				...hooks,
				write: (p) => {
					if (fault === 'denied') throw new Error('denied');
					hooks.write(p);
					const state = states.get(p.name);
					if (fault === 'digest') state.versions[rc].dist.integrity = 'wrong';
					if (fault === 'tag') delete state['dist-tags'].latest;
					if (fault === 'timeout') states.clear();
				},
				receipt: (p) => {
					hooks.receipt(p);
					if (fault === 'install') throw new Error('install');
				},
			}),
			{
				gap: /Noncontiguous bootstrap/,
				digest: /Unexpected archive/,
				tag: /Reconcile bootstrap/,
				timeout: /visibility timeout/,
				install: /install/,
				denied: /denied/,
			}[fault],
		);
		const expected = ['gap', 'denied'].includes(fault) ? [] : ['write ' + packages()[0]];
		if (fault === 'install') expected.push('install ' + packages()[0]);
		assert.deepEqual(calls, expected);
	}
});
test('approval drafts capture current tags but cannot authorize writes', async () => {
	const { hooks } = fixture();
	hooks.write(plan.packages[0]);
	const record = await draft(plan, hooks.read, 'next', '12', '1', packages()[0]);
	assert.equal(record.packages[packages()[0]].previousLatest, rc);
	assert.equal(record.packages[packages()[1]].previousLatest, null);
	assert.throws(() => preflight(plan, record, 'next'));
});

test('stop before writes if a package appears or disappears between reads', async () => {
	for (const exists of [true, false]) {
		const { hooks, calls } = fixture();
		const first = plan.packages[0];
		hooks.write(first);
		calls.length = 0;
		let initial = true;
		await assert.rejects(
			walk(plan, {
				...hooks,
				read: (name) => {
					if (name !== first.name) return null;
					const present = initial ? exists : !exists;
					initial = false;
					return present ? hooks.read(name) : null;
				},
			}),
			/Registry existence changed/,
		);
		assert.deepEqual(calls, []);
	}
});

test('interactive publication requires reviewed inputs and local login', () => {
	const check = (env, tty = true, npm = '11.21.0', approved = 'a') =>
		checkSession(env, tty, npm, 'a', approved);
	check({});
	for (const key of [
		'CI',
		'GITHUB_ACTIONS',
		'NPM_TOKEN',
		'NODE_AUTH_TOKEN',
		'APPROVE_TYPED_BRIDGE',
	])
		assert.throws(
			() => check({ [key]: 'yes' }),
			/Interactive local|interactive login|Scoped names/,
		);
	assert.throws(() => check({}, false), /Interactive local/);
	assert.throws(() => check({}, true, '11.20.0'), /reviewed npm/);
	assert.throws(() => check({}, true, undefined, 'b'), /manifest digest/);
});
test('invalid draft run identities stop before registry access', async () => {
	for (const ids of [
		['', '1'],
		['1', '0'],
		['1', 'x'],
	])
		await assert.rejects(
			draft(plan, assert.fail, 'next', ...ids, packages()[0]),
			/Invalid run identity/,
		);
});
test('wait for partial tags without repeating publication', async () => {
	const { hooks, calls } = fixture();
	let pauses = 0;
	await walk(plan, {
		...hooks,
		read: (name) => {
			const state = hooks.read(name);
			return state && pauses < 60 ? { ...state, 'dist-tags': { bootstrap: rc } } : state;
		},
		pause: (ms) => {
			assert.equal(ms, 5000);
			pauses++;
		},
	});
	assert.equal(pauses, 60);
	assert.deepEqual(
		calls,
		packages().flatMap((n) => ['write ' + n, 'install ' + n, 'trust ' + n]),
	);
});

test('explicit batch drafts list only the ordered remaining names and grant nothing', async () => {
	const { hooks } = fixture();
	const make = (names, action = 'next') =>
		draft(plan, hooks.read, action, '12', '1', '--batch', ...names);
	const record = await make(packages().slice(2));
	assert.deepEqual(record.targets, packages().slice(2));
	assert(!Object.hasOwn(record, 'target'));
	for (const g of Object.values(record.packages))
		assert(!g.directPublish && !g.distTag && !g.receiptVerified && !g.smokePassed);
	await assert.rejects(make([]));
	await assert.rejects(make(packages().toReversed()));
	await assert.rejects(make(packages(), 'recover'));
});

test('bridge drafts include both version lines and require the complete pending suffix', async () => {
	const names = packages('yes');
	const candidate = {
		sha: plan.sha,
		packages: names.map((name) => ({
			name,
			version: name === 'csp-typed-directives' ? '2.0.0' : '2.1.0',
			integrity: name,
		})),
	};
	const make = (...targets) =>
		draft(candidate, async () => null, 'next', '12', '1', '--batch', ...targets);
	await assert.rejects(make(...packages()));
	const record = await make(...names);
	assert.deepEqual(record.targets, names);
	assert.equal(record.packages['csp-typed-directives'].directPublish, false);
	assert.equal(record.packages['csp-typed-directives'].distTag, false);
	assert.deepEqual((await make(names.at(-1))).targets, ['csp-typed-directives']);
});
