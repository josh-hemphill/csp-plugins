// Read registry baselines and emit a disabled approval record. No write operations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { audit, checkBatch, metadata, packages } from './release.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

export async function draft(plan, read, bridge, action, runId, runAttempt, target, ...more) {
	assert(['next', 'promote', 'recover'].includes(action));
	for (const id of [runId, runAttempt]) assert.match(id, /^[1-9]\d*$/, 'Invalid run identity');
	const batch = target === '--batch';
	if (batch) {
		assert(action !== 'recover' && more.length > 0, 'Invalid batch');
		checkBatch(plan, more, bridge);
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
	const [folder, ...args] = process.argv.slice(2);
	assert(
		folder && args.length >= 4,
		'Expected artifact directory, operation, run ID, attempt and target',
	);
	const dir = resolve(folder);
	assert(!git('status', '--porcelain'), 'Dirty checkout');
	const bridge = process.env.APPROVE_TYPED_BRIDGE;
	const plan = json(join(dir, 'release.json'));
	assert.deepEqual(plan, {
		sha: git('rev-parse', 'HEAD'),
		packages: audit(dir, packages(bridge)),
	});
	console.log(
		JSON.stringify(await draft(plan, (name) => metadata(name, true), bridge, ...args), null, 2),
	);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
