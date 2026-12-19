import assert from 'node:assert/strict';
import { test } from 'node:test';

import { migrate } from './migrate-vite.mjs';
const config = "import csp from 'vite-plugin-csp'; const plugins=[csp(";
const options = "{onDev:'skip',hashEnabled:{'style-src-attr':false,'script-src-attr':false}}";
test('preserve explicit policies, arity and hash defaults', () => {
	const result = migrate(config + "{'script-src':'self'}," + options + ')]');
	assert.match(result, /@csp-plugins\/unplugin\/vite/);
	assert.match(result, /"hashAlgorithm": "sha384"/);
	assert.match(result, /"script-src": "self"/);
	assert.match(
		migrate(config + options.slice(0, -1) + ',policy:{},inject:false})]'),
		/"injectMetaTag": false/,
	);
});
test('never silently convert ambiguous legacy calls', () => {
	for (const args of [
		'',
		'{}',
		'{},{}',
		'policy,{}',
		'[],{}',
		'{processFn:"nginx"}',
		'{enabled:false}',
		'{mapHtmlFiles:{}}',
		'{}, {policy:{}}',
		'{bad:true}',
		'{policy:{},onDev:"skip"}',
	]) {
		assert.throws(() => migrate(config + args + ')]'), /Keep v1/);
	}
});
