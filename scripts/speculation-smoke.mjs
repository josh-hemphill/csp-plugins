import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const root = process.cwd();
const { CSPProcessor } = await import(root + '/packages/core/dist/index.mjs');
const { default: puppeteer } = await import(
	createRequire(root + '/packages/e2e-tests/package.json').resolve('puppeteer')
);
const pages = [];
for (const allow of [false, true]) {
	const p = new CSPProcessor({
		enableNonces: false,
		enableHashes: false,
		baseDirectives: {
			CSP: { 'script-src': allow ? ['self', 'inline-speculation-rules'] : ['self'] },
		},
	});
	const r = await p.processHTML(
		'<html><head><script type="speculationrules">{"prefetch":[]}</script></head><body></body></html>',
	);
	pages.push(r);
}
const server = createServer((req, res) => {
	const result = pages[req.url === '/allow' ? 1 : 0];
	res.setHeader('Content-Type', 'text/html');
	for (const [k, v] of Object.entries(result.headers)) if (v) res.setHeader(k, v);
	res.end(result.html);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await puppeteer.launch({
	headless: true,
	args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [],
});
try {
	for (const key of ['deny', 'allow']) {
		const page = await browser.newPage();
		await page.evaluateOnNewDocument(() => {
			window.violations = [];
			document.addEventListener('securitypolicyviolation', (e) =>
				window.violations.push(e.effectiveDirective),
			);
		});
		await page.goto('http://127.0.0.1:' + server.address().port + '/' + key);
		await new Promise((r) => setTimeout(r, 300));
		const data = await page.evaluate(() => [
			HTMLScriptElement.supports('speculationrules'),
			window.violations,
		]);
		console.log(await browser.version(), key, data);
		assert(data[0]);
		assert.equal(data[1].includes('script-src-elem'), key === 'deny');
	}
} finally {
	await browser.close();
	server.close();
}
