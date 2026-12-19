export type { ReportingEndpoints, ReportingEndpointName } from './csp.types.ts';
import type {
	ReportingEndpoints,
	Directives,
	ReferrerHeaderOptions,
	ReportTo,
	Source,
} from './csp.types.ts';
import {
	actionSource,
	baseSources,
	httpDelineators,
	directiveMap,
	directiveValuesByCategory,
	referrerHeaderOptions,
	sandboxDirectives,
	sriPolicy,
	validCrypto,
	validHashes,
} from './csp.types.ts';

export type ValidSource = Source;
export type ReportTos = ReportTo | ReportTo[];
function normalizeArrayString<T>(arrS: T[] | T): T[] {
	return Array.isArray(arrS) ? arrS : [arrS];
}
export const ValidHashes: Readonly<['sha256', 'sha384', 'sha512']> = validHashes;
export const ValidCrypto: Readonly<['nonce', 'sha256', 'sha384', 'sha512']> = validCrypto;
export const directiveNamesList = Object.keys(directiveMap) as (keyof typeof directiveMap)[];
export type DirectiveName = keyof typeof directiveMap;
type DirectiveValue = (typeof directiveMap)[DirectiveName];
type DirectiveMapPair = [DirectiveName, DirectiveValue];
type CategoryValue = FlatArray<(typeof directiveValuesByCategory)[DirectiveValue[number]], 1>;
export interface DirectiveResult {
	values: Partial<CategoryValue>[];
	categories: DirectiveValue;
}
export const DirectiveMap: Map<DirectiveName, DirectiveResult> = new Map<
	DirectiveName,
	DirectiveResult
>(
	Object.entries(directiveMap).map((dPair) => {
		const [k, v] = dPair as DirectiveMapPair;
		return [
			k,
			{
				get values(): Partial<CategoryValue>[] {
					return this.categories
						.map((category) => directiveValuesByCategory[category])
						.flat(1);
				},
				categories: v,
			},
		];
	}),
);
export const referrerHeaderOptionsList: typeof referrerHeaderOptions = referrerHeaderOptions;
export type DirectivesObj = Directives;
export type ReportToObj = ReportTo;
export type ReferrerHeaderOptionsList = ReferrerHeaderOptions;
export interface CspDirectiveHeaders {
	'Content-Security-Policy-Report-Only': string;
	'Content-Security-Policy': string;
	'Report-To': string;
	'Reporting-Endpoints'?: string;
	'Referrer-Policy': string;
}

const keywords = new Set<string>([
	...actionSource,
	...baseSources,
	'inline-speculation-rules',
	'wasm-unsafe-eval',
]);
const httpOnly = new Set(['report-uri', 'report-to', 'frame-ancestors', 'sandbox']);
function endpointHeader(endpoints: ReportingEndpoints): string {
	return Object.entries(endpoints)
		.map(([name, url]) => {
			if (
				!/^[a-z*][a-z0-9_.*-]*$/.test(name) ||
				typeof url !== 'string' ||
				!/^https:\/\/[^/]/i.test(url) ||
				/[^\x21-\x7e]|["\\#]/.test(url)
			)
				throw new Error('Invalid Reporting-Endpoints entry');
			const parsed = new URL(url);
			if (parsed.username || parsed.password || !parsed.hostname)
				throw new Error('Invalid reporting URL');
			return name + '="' + parsed.href + '"';
		})
		.join(', ');
}

function token(name: DirectiveName, value: string): string {
	const invalid = () => new TypeError('Invalid value for ' + name);
	if (typeof value !== 'string' || !value || /[^!-~]|[;,"']/.test(value)) {
		if (name === 'require-sri-for' && value === 'script style') return value;
		throw invalid();
	}
	switch (name) {
		case 'sandbox':
			if (!sandboxDirectives.some((item) => item === value)) throw invalid();
			return value;
		case 'require-sri-for':
			if (!sriPolicy.some((item) => item === value)) throw invalid();
			return value;
		case 'require-trusted-types-for':
			if (value !== 'script') throw invalid();
			return "'script'";
		case 'trusted-types':
			if (!/^[a-zA-Z0-9#=_/@.%*-]+$/.test(value)) throw invalid();
			return value === 'allow-duplicates' || value === 'none' ? "'" + value + "'" : value;
		case 'referrer':
			if (!referrerHeaderOptions.some((item) => item === value)) throw invalid();
			return value;
		case 'plugin-types':
			if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(value)) throw invalid();
			return value;
		case 'report-uri':
			if (!httpDelineators.some((prefix) => value.startsWith(prefix))) throw invalid();
			return value;
		case 'report-to':
			return value;
	}
	if (value === 'wasm-unsafe-eval' && !directiveMap[name].includes('wasmKeywords'))
		throw invalid();
	if (value === 'inline-speculation-rules' && !directiveMap[name].includes('scriptKeywords'))
		throw invalid();
	const crypto = validCrypto.some(
		(prefix) =>
			value.startsWith(prefix + '-') &&
			/^[a-z0-9+/_-]+={0,2}$/i.test(value.slice(prefix.length + 1)),
	);
	const categories = directiveMap[name];
	if (crypto && !categories.includes('cryptoSource')) throw invalid();
	if (actionSource.some((item) => item === value) && !categories.includes('actionSource'))
		throw invalid();
	if (
		categories.includes('navigationSource') &&
		keywords.has(value) &&
		!['self', 'none'].includes(value)
	)
		throw invalid();
	if (
		name === 'fenced-frame-src' &&
		!['self', 'none', '*'].includes(value) &&
		(crypto ||
			keywords.has(value) ||
			!/^(?:[a-z][a-z0-9+.-]*:|(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*\.)?[a-z0-9.-]+(?::(?:\d+|\*))?(?:\/.*)?)$/i.test(
				value,
			))
	)
		throw invalid();
	return crypto || keywords.has(value) ? "'" + value + "'" : value;
}

function serialize(policy: Directives, meta = false): string {
	for (const name of Object.keys(policy))
		if (!Object.hasOwn(directiveMap, name)) throw new Error('Unknown CSP directive ' + name);
	const result: string[] = [];
	for (const name of directiveNamesList) {
		if (meta && httpOnly.has(name)) continue;
		const value = policy[name];
		if (value === undefined) continue;
		if (value === null) throw new TypeError('Invalid value for ' + name);
		if (
			typeof value === 'boolean' &&
			name !== 'sandbox' &&
			!directiveMap[name].includes('primitiveSourceBool')
		)
			throw new Error('Invalid boolean for ' + name);
		if (directiveMap[name].includes('primitiveSourceBool') && typeof value !== 'boolean')
			throw new TypeError('Expected boolean for ' + name);
		if (value === false) continue;
		if (value === true) {
			result.push(name + ';');
			continue;
		}
		if (name === 'report-uri' && typeof value !== 'string')
			throw new TypeError('Invalid value for report-uri');
		const values = Array.isArray(value) ? value : [value];
		if (!values.length) {
			throw new Error('Empty directive list for ' + name + ' requires explicit policy');
		}
		if (values.length > 1 && values.some((v) => v === 'none'))
			throw new Error('none must stand alone in ' + name);
		result.push(
			name +
				' ' +
				values
					.map((v) => {
						if (
							name === 'trusted-types' &&
							v &&
							typeof v === 'object' &&
							'policyName' in v &&
							Object.keys(v).length === 1 &&
							(v.policyName === 'none' || v.policyName === 'allow-duplicates')
						)
							return v.policyName;
						return token(name, v as string);
					})
					.join(' ') +
				';',
		);
	}
	return result.join(' ');
}
export class CspDirectives {
	public ReportingEndpoints: ReportingEndpoints;
	public CSP: Directives;
	public ReportOnly: Directives | false;
	public ReportTo: ReportTos;
	public ReferrerHeader: ReferrerHeaderOptions;
	constructor(
		csp?: Directives,
		sendReportsTo?: ReportTos,
		reportSubset?: Directives,
		referrerHeaderOverride?: ReferrerHeaderOptions,
		endpoints: ReportingEndpoints = {},
	) {
		this.ReportingEndpoints = endpoints;
		this.CSP = csp || {};
		this.ReportOnly = reportSubset || false;
		this.ReportTo = sendReportsTo || [];
		this.ReferrerHeader = referrerHeaderOverride || 'strict-origin-when-cross-origin';
		function inReferrerOptions(r: string): r is ReferrerHeaderOptions {
			return (referrerHeaderOptions as readonly string[]).includes(r);
		}
		if (!referrerHeaderOverride && csp?.referrer && inReferrerOptions(csp.referrer)) {
			this.ReferrerHeader = csp.referrer;
		}
	}

	checkReportTo(): void {
		const names = new Set(Object.keys(this.ReportingEndpoints));
		for (const legacy of normalizeArrayString(this.ReportTo)) {
			if (
				typeof legacy.group !== 'string' ||
				!/^[a-zA-Z0-9._*-]+$/.test(legacy.group) ||
				names.has(legacy.group)
			)
				throw new Error('Invalid or conflicting Report-To group');
			names.add(legacy.group);
		}
		for (const policy of [this.CSP, this.ReportOnly]) {
			if (!policy) continue;
			const name = policy['report-to'];
			if (name !== undefined && !names.has(name))
				throw new Error('Undefined ReportTo group specified in policy "report-to"');
		}
	}
	getMetaPolicy(): string {
		return serialize(this.CSP, true);
	}
	getHeaders(): CspDirectiveHeaders {
		this.checkReportTo();
		const endpoints = endpointHeader(this.ReportingEndpoints);
		if (!referrerHeaderOptions.some((item) => item === this.ReferrerHeader))
			throw new Error('Invalid Referrer-Policy');
		return {
			'Content-Security-Policy': serialize(this.CSP),
			'Content-Security-Policy-Report-Only': this.ReportOnly ? serialize(this.ReportOnly) : '',
			'Report-To': normalizeArrayString(this.ReportTo).length
				? JSON.stringify(this.ReportTo)
				: '',
			...(endpoints ? { 'Reporting-Endpoints': endpoints } : {}),
			'Referrer-Policy': this.ReferrerHeader,
		};
	}
}
