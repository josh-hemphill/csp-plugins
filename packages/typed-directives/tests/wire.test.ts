import { expect, it } from 'vitest';

import { CspDirectives, DirectiveMap, type DirectivesObj } from '../src/index.ts';

it('quotes by directive and keeps report-only policy independent', () => {
	const policy = new CspDirectives(
		{
			'fenced-frame-src': ['self', 'https:'],
			'img-src': '*',
			sandbox: ['allow-scripts', 'allow-forms'],
			'script-src': ['wasm-unsafe-eval', 'inline-speculation-rules'],
			'script-src-elem': 'inline-speculation-rules',
			'report-to': 'self',
			'require-sri-for': 'script style',
			'require-trusted-types-for': 'script',
			'trusted-types': ['self', 'script', 'allow-duplicates'],
		},
		[],
		{ 'img-src': 'none', 'report-to': 'self' },
		undefined,
		{ self: 'https://example.org/reports' },
	);
	const h = policy.getHeaders();
	expect(h['Reporting-Endpoints']).toBe('self="https://example.org/reports"');
	expect(h['Content-Security-Policy']).toBe(
		"fenced-frame-src 'self' https:; img-src *; script-src 'wasm-unsafe-eval' 'inline-speculation-rules'; script-src-elem 'inline-speculation-rules'; sandbox allow-scripts allow-forms; report-to self; require-sri-for script style; require-trusted-types-for 'script'; trusted-types self script 'allow-duplicates';",
	);
	expect(h['Content-Security-Policy-Report-Only']).toBe("img-src 'none'; report-to self;");
	expect(policy.getMetaPolicy()).not.toMatch(/sandbox|report-to/);
	expect(
		new CspDirectives({ sandbox: true, 'trusted-types': '*' }).getHeaders()[
			'Content-Security-Policy'
		],
	).toBe('sandbox; trusted-types *;');
	expect(DirectiveMap.get('script-src')?.values).toContain('inline-speculation-rules');
	expect(DirectiveMap.get('base-uri')?.values).not.toContain('inline-speculation-rules');
});
it.each([
	{ 'style-src': 'wasm-unsafe-eval' },
	{ 'script-src-attr': 'inline-speculation-rules' },
	{ 'fenced-frame-src': 'nonce-abc' },
	{ 'fenced-frame-src': ['none', 'self'] },
	{ sandbox: 'bad' },
	{ 'default-src': '\u0027self\u0027' },
	{ 'img-src': 'example.org;script-src' },
	{ 'report-to': 'bad' },
])('rejects invalid policy %j', (policy) => {
	expect(() => new CspDirectives(policy as DirectivesObj).getHeaders()).toThrow();
});
it('validates endpoints and both policy references', () => {
	for (const endpoints of [
		{ Bad: 'https://example.org' },
		{ test: 'http://example.org' },
		{ test: 'https://example.org/\r\n' },
		{ test: 'https://user@example.org/' },
	]) {
		expect(() =>
			new CspDirectives(
				{},
				[],
				{},
				undefined,
				endpoints as unknown as Record<string, string>,
			).getHeaders(),
		).toThrow();
	}
	expect(() => new CspDirectives({}, [], { 'report-to': 'missing' }).getHeaders()).toThrow();
	expect(() =>
		new CspDirectives({}, { group: 'a;b', max_age: 1, endpoints: [] }).getHeaders(),
	).toThrow();
	expect(() =>
		new CspDirectives({}, { group: 'x', max_age: 1, endpoints: [] }, {}, undefined, {
			x: 'https://example.org',
		}).getHeaders(),
	).toThrow();
});

it('keeps script-only tokens out of unrelated typed directives', () => {
	// @ts-expect-error Script element permission cannot authorize script attributes.
	const attr: DirectivesObj = { 'script-src-attr': 'inline-speculation-rules' };
	// @ts-expect-error The WebAssembly permission is restricted to script and default sources.
	const style: DirectivesObj = { 'style-src': 'wasm-unsafe-eval' };
	// @ts-expect-error Fenced frames exclude nonce sources.
	const frame: DirectivesObj = { 'fenced-frame-src': 'nonce-test' };
	for (const policy of [attr, style, frame])
		expect(() => new CspDirectives(policy).getHeaders()).toThrow();
});

it('distinguishes full crypto tokens from similarly named hosts', () => {
	expect(
		new CspDirectives({
			'script-src': ['nonce-cdn.example.org', 'sha256-images.example.org', 'nonce-abc=='],
		}).getHeaders()['Content-Security-Policy'],
	).toBe("script-src nonce-cdn.example.org sha256-images.example.org 'nonce-abc==';");
});

it.each([
	{ 'form-action': 'nonce-abc' },
	{ 'img-src': 'strict-dynamic' },
	{ 'frame-ancestors': 'unsafe-inline' },
	{ 'style-src': 'strict-dynamic' },
])('rejects tokens outside their categories %o', (input) => {
	expect(() => new CspDirectives(input as DirectivesObj).getHeaders()).toThrow(/Invalid value/);
});

it('never drops an explicit empty restriction or accepts string flags', () => {
	const policy = { 'default-src': '*', 'img-src': [] } as const;
	for (const invalid of [
		policy,
		{ 'upgrade-insecure-requests': 'false' },
		{ 'block-all-mixed-content': ['true'] },
	]) {
		const bad = invalid as unknown as DirectivesObj;
		expect(() => new CspDirectives(bad).getHeaders()).toThrow();
		expect(() => new CspDirectives({}, [], bad).getHeaders()).toThrow();
	}
});
it('represents literal Trusted Types names separately from keywords', () => {
	expect(
		new CspDirectives({
			'trusted-types': [
				{ policyName: 'none' },
				{ policyName: 'allow-duplicates' },
				'allow-duplicates',
			],
		}).getHeaders()['Content-Security-Policy'],
	).toBe("trusted-types none allow-duplicates 'allow-duplicates';");
});

it('rejects malformed deprecated directive values', () => {
	for (const bad of [{ referrer: 'invalid' }, { 'plugin-types': 'not-a-media-type' }]) {
		expect(() => new CspDirectives(bad as DirectivesObj).getHeaders()).toThrow(/Invalid value/);
	}
});

it('documents only MIME types for plugin-types', () => {
	expect(DirectiveMap.get('plugin-types')?.values).not.toContain('none');
	expect(
		new CspDirectives({ 'plugin-types': 'application/pdf' }).getHeaders()[
			'Content-Security-Policy'
		],
	).toBe('plugin-types application/pdf;');
	// @ts-expect-error Plugin types require a MIME type
	expect(() => new CspDirectives({ 'plugin-types': 'none' }).getHeaders()).toThrow();
});

it('validates report-uri paths in both policies and excludes them from meta', () => {
	for (const path of ['/reports', '?report=1', '#reports', '\\reports'] as const) {
		const policy = { 'report-uri': path };
		const builder = new CspDirectives(policy, [], policy);
		expect(builder.getMetaPolicy()).toBe('');
		expect(builder.getHeaders()).toMatchObject({
			'Content-Security-Policy': 'report-uri ' + path + ';',
			'Content-Security-Policy-Report-Only': 'report-uri ' + path + ';',
		});
	}
	for (const value of ['reports', 'self', '/a b', '/a;', '/a\r\n', ['/reports']]) {
		const policy = { 'report-uri': value } as DirectivesObj;
		expect(() => new CspDirectives(policy).getHeaders()).toThrow(/report-uri/);
		expect(() => new CspDirectives({}, [], policy).getHeaders()).toThrow(/report-uri/);
	}
});
