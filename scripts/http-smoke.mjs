import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const root = process.cwd();
const { CSPProcessor } = await import(root + '/packages/core/dist/index.mjs');
const { default: puppeteer } = await import(
	createRequire(root + '/packages/e2e-tests/package.json').resolve('puppeteer')
);
const p = new CSPProcessor({
	enableNonces: false,
	baseDirectives: {
		CSP: { 'frame-ancestors': 'none', 'report-to': 'csp' },
		ReportingEndpoints: { csp: 'https://example.org/reports' },
		ReportOnly: { 'default-src': 'self' },
	},
});
const html = '<html><head><script>window.allowed=1</script></head><body></body></html>';
const result = await p.processHTML(html);
const server = createServer((req, res) => {
	res.setHeader('Content-Type', 'text/html');
	if (req.url === '/outer')
		return res.end('<iframe src="/inner"></iframe><iframe src="/control"></iframe>');
	if (req.url === '/control') return res.end(html);
	for (const [k, v] of Object.entries(result.headers)) if (v) res.setHeader(k, v);
	res.end(result.html.replace('</body>', '<script>window.blocked=1</script></body>'));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await puppeteer.launch({
	headless: true,
	args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [],
});
try {
	const page = await browser.newPage();
	await page.setRequestInterception(true);
	page.on('request', (r) => (r.url().startsWith('http://127.0.0.1:') ? r.continue() : r.abort()));
	const url = 'http://127.0.0.1:' + server.address().port;
	const response = await page.goto(url);
	assert.equal(response.headers()['reporting-endpoints'], 'csp="https://example.org/reports"');
	assert.equal(response.headers()['content-security-policy-report-only'], "default-src 'self';");
	const data = await page.evaluate(() => [
		window.allowed,
		!!window.blocked,
		document.querySelector('meta').content,
	]);
	assert.deepEqual(data.slice(0, 2), [1, false]);
	assert.doesNotMatch(data[2], /frame-ancestors|report-to/);
	await page.goto(url + '/outer');
	assert(!page.frames().some((f) => f.url() === url + '/inner'));
	assert.equal(
		await page
			.frames()
			.find((f) => f.url() === url + '/control')
			.evaluate(() => window.allowed),
		1,
	);
	console.log(
		await browser.version(),
		'passed served header, meta, allowed/blocked script and frame checks',
	);
} finally {
	await browser.close();
	server.close();
}
