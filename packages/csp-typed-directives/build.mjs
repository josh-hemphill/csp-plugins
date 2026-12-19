import { mkdir, writeFile } from 'node:fs/promises';
await mkdir('dist', { recursive: true });
for (const entry of ['index', 'csp.types']) {
	const specifier = '@csp-plugins/typed-directives' + (entry === 'index' ? '' : '/csp.types');
	for (const ext of ['mjs', 'd.mts'])
		await writeFile(
			'dist/' + entry + '.' + ext,
			'export * from ' + JSON.stringify(specifier) + ';\n',
		);
}
