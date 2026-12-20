import { CspDirectives } from '@csp-plugins/typed-directives';
// Print a reviewable migration without executing or overwriting a Vite config.
import ts from 'typescript';

function manual(reason) {
	throw new Error(
		reason +
			'. Keep v1 until reviewed. See https://github.com/josh-hemphill/csp-plugins/blob/main/docs/migration.md',
	);
}
function literal(node) {
	if (ts.isStringLiteral(node)) return node.text;
	if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
	if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
	if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
	if (!ts.isObjectLiteralExpression(node)) manual('Dynamic policy or option');
	const result = Object.create(null);
	for (const field of node.properties) {
		if (
			!ts.isPropertyAssignment(field) ||
			!(ts.isIdentifier(field.name) || ts.isStringLiteral(field.name))
		)
			manual('Use explicit literal properties');
		const key = field.name.text;
		if (key === '__proto__' || Object.hasOwn(result, key)) manual('Ambiguous property ' + key);
		result[key] = literal(field.initializer);
	}
	return result;
}

function translate(args) {
	if (args.length < 1 || args.length > 2) manual('V1 defaults and attribute hashes differ');
	const options = args.at(-1);
	if (!options || Array.isArray(options) || typeof options !== 'object')
		manual('Expected options');
	if (args.length === 2 && Object.hasOwn(options, 'policy')) manual('Conflicting policies');
	for (const key of Object.keys(options))
		if (!['policy', 'inject', 'hashingMethod', 'onDev', 'hashEnabled'].includes(key))
			manual('Unsupported option ' + key);
	const policy = args.length === 2 ? args[0] : options.policy;
	if (!policy || Array.isArray(policy) || typeof policy !== 'object')
		manual('Supply an explicit policy object and review tuples manually');
	if (!policy['script-src'] || !policy['style-src'])
		manual('Review implicit script and style defaults');
	if (options.onDev !== 'skip') manual('Review onDev before switching to build-only mode');
	const flags = options.hashEnabled;
	if (
		!flags ||
		flags['script-src-attr'] !== false ||
		flags['style-src-attr'] !== false ||
		Object.keys(flags).some(
			(k) => !['script-src', 'style-src', 'script-src-attr', 'style-src-attr'].includes(k),
		) ||
		![flags['script-src'], flags['style-src']].every((v) => v === undefined || v === true)
	)
		manual('Review hashEnabled, including attribute hashes');
	const algorithm = options.hashingMethod ?? 'sha384';
	if (
		!['sha256', 'sha384', 'sha512'].includes(algorithm) ||
		typeof (options.inject ?? true) !== 'boolean'
	)
		manual('Invalid hashingMethod or inject');
	new CspDirectives(policy).getHeaders();
	return {
		devServer: false,
		cspProcessorOptions: {
			baseDirectives: { CSP: policy },
			hashAlgorithm: algorithm,
			injectMetaTag: options.inject ?? true,
		},
	};
}
export function migrate(source) {
	const file = ts.createSourceFile('vite.config.ts', source, ts.ScriptTarget.Latest, true);
	if (file.parseDiagnostics.length) manual('Cannot parse Vite config');
	const matches = file.statements.filter(
		(s) => ts.isImportDeclaration(s) && s.moduleSpecifier.text === 'vite-plugin-csp',
	);
	if (matches.length !== 1) manual('Expected one static import');
	const decl = matches[0];
	const clause = decl.importClause;
	const named = clause?.namedBindings;
	const id =
		named &&
		ts.isNamedImports(named) &&
		named.elements.length === 1 &&
		(named.elements[0].propertyName ?? named.elements[0].name).text === 'ViteCspPlugin'
			? named.elements[0].name
			: clause?.name;
	if (
		!id ||
		(named && ts.isNamedImports(named) && named.elements[0]?.isTypeOnly) ||
		clause.isTypeOnly ||
		(named && clause.name)
	)
		manual('Expected a single ViteCspPlugin import');
	const edits = [
		[decl.getStart(file), decl.end, 'import ' + id.text + " from '@csp-plugins/unplugin/vite';"],
	];
	function visit(node) {
		// Refuse additional legacy specifiers, including re-exports, require and import().
		if (ts.isStringLiteralLike(node) && /^vite-plugin-csp(?:\/|$)/.test(node.text))
			manual('Additional vite-plugin-csp reference');
		if (
			ts.isCallExpression(node) &&
			(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
				(ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
			(!node.arguments.length || !ts.isStringLiteralLike(node.arguments[0]))
		)
			manual('Computed module specifier');
		if (ts.isIdentifier(node) && node.text === id.text) {
			const call = node.parent;
			if (!ts.isCallExpression(call) || call.expression !== node || call.questionDotToken)
				manual('Dynamic or shadowed plugin reference');
			const converted = translate(call.arguments.map(literal));
			edits.push([
				call.getStart(file),
				call.end,
				id.text + '(' + JSON.stringify(converted, null, 2) + ')',
			]);
		}
		ts.forEachChild(node, visit);
	}
	for (const statement of file.statements) if (statement !== decl) visit(statement);
	if (edits.length === 1) manual('No direct plugin calls');
	for (const [start, end, replacement] of edits.toSorted(([a], [b]) => b - a))
		source = source.slice(0, start) + replacement + source.slice(end);
	return source;
}
