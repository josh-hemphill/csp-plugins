// Read-only loopback registry for the exact tarballs. No npm writes, links or overrides.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { promisify } from 'node:util';

import { audit, packages, version } from './release.mjs';

const dir = resolve(process.argv[2]);
const bridge = process.env.APPROVE_TYPED_BRIDGE;
assert.equal(process.argv.length, 3, 'Expected only the artifact directory');
const artifacts = audit(dir, packages(bridge));
const exec = promisify(execFile);
const manifests = new Map();
const tarballs = new Map();
const server = createServer((req, res) => {
	if (req.method !== 'GET') {
		res.writeHead(405).end();
		return;
	}
	const key = decodeURIComponent(req.url.slice(1));
	if (tarballs.has(key)) {
		res.end(tarballs.get(key));
		return;
	}
	if (manifests.has(key)) {
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify(manifests.get(key)));
		return;
	}
	if (key.startsWith('@csp-plugins/') || key === 'csp-typed-directives') {
		res.writeHead(404).end();
		return;
	}
	res.writeHead(302, { location: 'https://registry.npmjs.org' + req.url }).end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port + '/';
try {
	for (const { name, file, integrity, version } of artifacts) {
		const path = join(dir, file);
		const m = JSON.parse((await exec('tar', ['-xOzf', path, 'package/package.json'])).stdout);
		m.dist = { integrity, tarball: url + file };
		tarballs.set(file, await readFile(path));
		manifests.set(name, { name, 'dist-tags': { latest: version }, versions: { [version]: m } });
	}
	for (const [host, range] of Object.entries({
		webpack: '5.110.3',
		rollup: '4.63.1',
		esbuild: '0.28.2',
	})) {
		const cwd = await mkdtemp(join(tmpdir(), 'csp-host-'));
		try {
			await writeFile(
				join(cwd, 'package.json'),
				JSON.stringify({
					private: true,
					dependencies: {
						'@csp-plugins/unplugin': version,
						[host]: range,
						'@types/node': '24.13.4',
					},
				}),
			);
			await exec(
				'npm',
				['install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=' + url],
				{ cwd, timeout: 180000 },
			);
			const spec = '@csp-plugins/unplugin/' + host;
			await writeFile(join(cwd, 'host.mts'), "import plugin from '" + spec + "'; plugin();");
			await exec(
				process.execPath,
				[
					resolve('node_modules/typescript/bin/tsc'),
					'--strict',
					'--noEmit',
					'--target',
					'esnext',
					'--module',
					'nodenext',
					'--types',
					'node',
					'host.mts',
				],
				{ cwd },
			).catch((error) => {
				console.error(error.stdout);
				throw error;
			});
			await exec(
				process.execPath,
				['--input-type=module', '-e', "import plugin from '" + spec + "'; plugin();"],
				{ cwd },
			);
			console.log(host, range, 'standalone host passed');
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	}
	for (const client of ['npm', 'pnpm']) {
		const cwd = await mkdtemp(join(tmpdir(), 'csp-consumer-'));
		try {
			const run = async (cmd, ...args) =>
				exec(cmd, args, {
					cwd,
					env: {
						...process.env,
						npm_config_registry: url,
						npm_config_audit: 'false',
						npm_config_fund: 'false',
					},
					timeout: 180000,
				});
			const dependencies = Object.fromEntries(artifacts.map((p) => [p.name, p.version]));
			await writeFile(
				join(cwd, 'package.json'),
				JSON.stringify({
					name: 'smoke',
					private: true,
					type: 'module',
					dependencies: {
						...dependencies,
						vite: '8.3.7',
						typescript: '6.0.3',
						'@types/node': '24.13.4',
					},
				}),
			);
			await run(client, 'install', '--ignore-scripts', '--registry=' + url);
			const imports = [];
			for (const [name, m] of manifests) {
				for (const path of Object.keys(m.versions[dependencies[name]].exports)) {
					const spec = name + path.slice(1);
					await run(
						process.execPath,
						'--input-type=module',
						'-e',
						'await import(' + JSON.stringify(spec) + ')',
					);
					if (!['/webpack', '/esbuild', '/rollup'].some((p) => spec.endsWith(p)))
						imports.push(
							'import * as pkg' + imports.length + ' from ' + JSON.stringify(spec) + ';',
						);
				}
			}
			await writeFile(join(cwd, 'consumer.mts'), imports.join('\n'));
			for (const mode of ['nodenext', 'bundler']) {
				await run(
					process.execPath,
					resolve('node_modules/typescript/bin/tsc'),
					'--noEmit',
					'--strict',
					'--target',
					'esnext',
					'--module',
					mode === 'bundler' ? 'esnext' : 'nodenext',
					'--moduleResolution',
					mode,
					'consumer.mts',
				);
			}
			if (bridge === 'yes') {
				await run(
					process.execPath,
					'--input-type=module',
					'-e',
					`
 import assert from 'node:assert/strict';
 import {createRequire} from 'node:module';
 import {CspDirectives as A} from 'csp-typed-directives';
 import {CspDirectives as B} from '@csp-plugins/typed-directives';
 assert.equal(A,B);
 assert.throws(()=>createRequire(import.meta.url)('csp-typed-directives'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'});
 `,
				);
			}
			const cli = join(cwd, 'node_modules/.bin/csp-cli');
			await run(cli, '--help');
			await exec(process.execPath, ['--test', resolve('scripts/migration-cli.test.mjs')], {
				cwd,
				env: {
					...process.env,
					CSP_TEST_CLI: join(cwd, 'node_modules/@csp-plugins/cli/dist/cli.mjs'),
				},
			});
			await writeFile(
				join(cwd, 'index.html'),
				'<html><head><script>window.ready=true</script></head></html>',
			);
			await run(
				process.execPath,
				'--input-type=module',
				'-e',
				`
 import {build} from 'vite';
 import csp from '@csp-plugins/unplugin/vite';
 await build({plugins:[csp()]});
 `,
			);
			assert.match(await readFile(join(cwd, 'dist/index.html'), 'utf8'), /sha256-/);
			await writeFile(
				join(cwd, 'dist/other.html'),
				'<html><head><style>body{color:red}</style></head></html>',
			);
			await run(cli, 'dist', '--replace-existing');
			const result = JSON.parse(await readFile(join(cwd, 'dist/csp-headers.json'), 'utf8'));
			assert.equal(Object.keys(result.routes).length, 2);
			console.log(client, process.version, artifacts.length, 'packages passed');
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	}
} finally {
	server.close();
}
