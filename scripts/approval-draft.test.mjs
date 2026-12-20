import assert from 'node:assert/strict';
import { test } from 'node:test';

import { draft } from './approval-draft.mjs';
import { packages, preflight, version } from './release.mjs';

const plan = {
	sha: 'reviewed',
	packages: packages().map((name) => ({ name, version, integrity: name })),
};
const read = async (name) => (name === packages()[0] ? { 'dist-tags': { latest: '2.0.0' } } : null);

test('approval drafts capture current tags but cannot authorize writes', async () => {
	const record = await draft(plan, read, 'no', 'next', '12', '1', packages()[0]);
	assert.equal(record.packages[packages()[0]].previousLatest, '2.0.0');
	assert.equal(record.packages[packages()[1]].previousLatest, null);
	assert.throws(() => preflight(plan, record, 'next'));
});

test('invalid draft run identities stop before registry access', async () => {
	for (const ids of [
		['', '1'],
		['1', '0'],
		['1', 'x'],
	])
		await assert.rejects(
			draft(plan, assert.fail, 'no', 'next', ...ids, packages()[0]),
			/Invalid run identity/,
		);
});
test('explicit batch drafts list only the ordered remaining names and grant nothing', async () => {
	const make = (names, action = 'next') =>
		draft(plan, read, 'no', action, '12', '1', '--batch', ...names);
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
		draft(candidate, async () => null, 'yes', 'next', '12', '1', '--batch', ...targets);
	await assert.rejects(
		draft(candidate, assert.fail, 'no', 'next', '12', '1', '--batch', ...names),
		/Unexpected batch plan/,
	);
	await assert.rejects(make(...packages()));
	const record = await make(...names);
	assert.deepEqual(record.targets, names);
	assert.equal(record.packages['csp-typed-directives'].directPublish, false);
	assert.equal(record.packages['csp-typed-directives'].distTag, false);
	assert.deepEqual((await make(names.at(-1))).targets, ['csp-typed-directives']);
});
