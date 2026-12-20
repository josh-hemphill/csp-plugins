import assert from 'node:assert/strict';
import { test } from 'node:test';

import { migrate } from './migrate-vite.mjs';
const config = "import csp from 'vite-plugin-csp'; const plugins=[csp(";
const options = "{onDev:'skip',hashEnabled:{'style-src-attr':false,'script-src-attr':false}}";
test('preserve explicit policies, arity and hash defaults', () => {
	const result = migrate(config + "{'script-src':'self','style-src':'self'}," + options + ')]');
	assert.match(result, /@csp-plugins\/unplugin\/vite/);
	assert.match(result, /"hashAlgorithm": "sha384"/);
	assert.match(result, /"script-src": "self"/);
	assert.match(
		migrate(
			config +
				options.slice(0, -1) +
				",policy:{'script-src':'self','style-src':'self'},inject:false})]",
		),
		/"injectMetaTag": false/,
	);
});
test('never silently convert ambiguous legacy calls', () => {
	assert.throws(() => migrate("const csp=require('vite-plugin-csp');csp()"), /Keep v1/);
	for (const args of [
		'',
		'{}',
		'{},{}',
		'policy,{}',
		'{},' + options,
		'[],{}',
		'{processFn:"nginx"}',
		'{enabled:false}',
		'{injectReporting:true}',
		'{sendReportsTo:[]}',
		'{mapHtmlFiles:{}}',
		'{}, {policy:{}}',
		'{bad:true}',
		'{policy:{},onDev:"skip"}',
	]) {
		assert.throws(() => migrate(config + args + ')]'), /Keep v1/);
	}
});

test('never drops an explicit empty list during migration', () => {
	assert.throws(
		() =>
			migrate(
				config +
					"{'script-src':'self','style-src':'self','default-src':'*','img-src':[]}," +
					options +
					')]',
			),
		/Empty directive/,
	);
});

test('rejects type-only bindings, ambiguous keys and dynamic references', () => {
	const call = "csp({'script-src':'self','style-src':'self'}," + options + ')';
	for (const source of [
		"import {type ViteCspPlugin as csp} from 'vite-plugin-csp';" + call,
		"import csp from 'vite-plugin-csp';" + call.replace('onDev:', "onDev:'skip',onDev:"),
		"import csp from 'vite-plugin-csp';" + call.replace('onDev:', '__proto__:{},onDev:'),
		"import csp from 'vite-plugin-csp';" + call.replace("'skip'", 'mode'),
		"import csp from 'vite-plugin-csp';const alias=csp;" + call,
	])
		assert.throws(() => migrate(source), /Keep v1/);
});

test('apply edits by source position even with calls before and after the import', () => {
	const call = "csp({'script-src':'self','style-src':'self'}," + options + ')';
	const output = migrate(
		'const first = ' +
			call +
			"; import csp from 'vite-plugin-csp'; export default [first," +
			call +
			'];',
	);
	const expected = JSON.stringify(
		{
			devServer: false,
			cspProcessorOptions: {
				baseDirectives: { CSP: { 'script-src': 'self', 'style-src': 'self' } },
				hashAlgorithm: 'sha384',
				injectMetaTag: true,
			},
		},
		null,
		2,
	);
	assert.equal(
		output,
		`const first = csp(${expected}); import csp from '@csp-plugins/unplugin/vite'; export default [first,csp(${expected})];`,
	);
});

test('refuse mixed legacy references and computed imports', () => {
	const source = config + "{'script-src':'self','style-src':'self'}," + options + ')];';
	for (const extra of [
		"const second = require('vite-plugin-csp')",
		"export * from 'vite-plugin-csp'",
		'void import(`vite-plugin-csp`)',
		"void import('vite-plugin-' + 'csp')",
		'require(name)',
	])
		assert.throws(() => migrate(source + extra), /Keep v1/);
	assert.match(migrate(source + "void import('other')"), /import\('other'\)/);
});

test('refuse disabled script hashes, invalid algorithms and nonboolean injection', () => {
	for (const bad of [
		options.replace('hashEnabled:{', "hashEnabled:{'script-src':false,"),
		options.replace('{', "{hashingMethod:'md5',"),
		options.replace('{', "{inject:'false',"),
	])
		assert.throws(
			() => migrate(config + "{'script-src':'self','style-src':'self'}," + bad + ')]'),
			/Keep v1/,
		);
});
