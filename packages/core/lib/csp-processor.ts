import { CspDirectives, type CspDirectiveHeaders } from '@csp-plugins/typed-directives';
import type { ActionSource, Sources, ValidHashes } from '@csp-plugins/typed-directives/csp.types';
import type { DomSerializerOptions } from 'dom-serializer';
import serialize from 'dom-serializer';
import type { ChildNode, Document, Element } from 'domhandler';
import { Element as DomElement, DomHandler } from 'domhandler';
import {
	append,
	appendChild,
	findAll,
	findOne,
	prepend,
	prependChild,
	removeElement,
} from 'domutils';
import { ElementType, Parser } from 'htmlparser2';

import { generateHash, generateNonce, toHashSource, type HashSource } from './crypto.ts';
import type { ExternalResourceOptions } from './external-resource-manager.ts';
import { ExternalResourceManager } from './external-resource-manager.ts';

const serializeOptions: DomSerializerOptions = {
	decodeEntities: false,
	emptyAttrs: true,
	selfClosingTags: true,
	encodeEntities: false,
};

const STRICT_FETCH_DEFAULT = 'self' as const;

/** Flatten an optional CSP source list, dropping empty entries. */
function listSources<T>(base: T | T[] | undefined): T[] {
	if (base === undefined) {
		return [];
	}
	return Array.isArray(base) ? [...base] : [base];
}

/** Append sources without duplicating existing entries. */
function appendSources<T extends string>(base: T | T[] | undefined, extra: T[]): T[] {
	const original = listSources(base);
	if (original.some((item) => item === 'none' || item === "'none'")) {
		return ['none' as T];
	}
	const merged = [...original, ...extra];
	const seen = new Set<string>();
	const result: T[] = [];
	for (const item of merged) {
		if (typeof item !== 'string' || item.length === 0) {
			continue;
		}
		if (seen.has(item)) {
			continue;
		}
		seen.add(item);
		result.push(item);
	}
	return result;
}

export type ExternalSourceType = 'script' | 'style' | 'image' | 'font' | 'other';
export type CryptoGenerator = (src: string, type: ExternalSourceType) => PromiseLike<string>;
export interface ExternalSourceGeneralOptions {
	/**
	 * Enable for external script sources
	 */
	scripts?: boolean;

	/**
	 * Enable for external style sources
	 */
	styles?: boolean;

	/**
	 * Enable for external image sources
	 */
	images?: boolean;

	/**
	 * Enable for external font sources
	 */
	fonts?: boolean;

	/**
	 * Enable for other external sources
	 */
	others?: boolean;

	/**
	 * Pattern matching for which external sources to apply
	 * If provided, only sources matching these patterns will be applied
	 */
	includePatterns?: Array<string | RegExp>;

	/**
	 * Pattern matching for which external sources to exclude from applying
	 * If provided, sources matching these patterns will not be applied
	 */
	excludePatterns?: Array<string | RegExp>;
}

/**
 * Configuration options for CSP processing
 */
export interface CSPProcessorOptions {
	/**
	 * Enable/disable nonce generation for inline scripts and styles
	 */
	enableNonces?: boolean;

	/**
	 * Custom nonce generator function
	 */
	nonceGenerator?: () => PromiseLike<string>;

	/**
	 * Enable/disable hash generation for inline scripts and styles
	 */
	enableHashes?: boolean;

	/**
	 * Hash algorithm to use ('sha256' | 'sha384' | 'sha512')
	 */
	hashAlgorithm?: ValidHashes;

	/**
	 * Custom base CSP directives to extend
	 */
	baseDirectives?: Partial<CspDirectives>;

	/**
	 * Enable automatic meta tag insertion
	 */
	injectMetaTag?: boolean;

	/**
	 * Meta tag injection options
	 */
	metaTagOptions?: {
		/**
		 * Whether to replace existing CSP meta tags
		 */
		replaceExisting?: boolean;

		/**
		 * Custom meta tag attributes
		 */
		attributes?: Record<string, string>;

		/**
		 * Position in head: 'first', 'last', or 'after-title'
		 */
		position?:
			| 'first'
			| 'last'
			| 'after-title'
			| ((head: Element) => ['prepend' | 'append' | 'prepend-child' | 'append-child', Element]);
	};

	/**
	 * Enable automatic header generation
	 */
	generateHeaders?: boolean;

	/**
	 * External source options
	 */
	externalSources?: {
		noncing?: ExternalSourceGeneralOptions & {
			nonceGenerator?: CryptoGenerator;
		};
		hashing?: ExternalSourceGeneralOptions & {
			hashGenerator?: (
				src: string,
				type: ExternalSourceType,
				integrity?: string,
			) => PromiseLike<string | string[] | undefined>;
			/**
			 * Enable adding the Integrity attribute to external sources
			 * @default true
			 */
			integrity?: boolean;
			/**
			 * Enable fetching external resources
			 * @default false
			 */
			fetchExternal?: boolean | ((src: string) => string);
			/**
			 * Enable integrity attributes for local scripts (advanced security feature)
			 * @default false
			 */
			localScriptIntegrity?: boolean;
			/**
			 * Enable integrity attributes for local styles (common security feature)
			 * @default true
			 */
			localStyleIntegrity?: boolean;
		};
		resourceManager?: ExternalResourceOptions;
	};

	/**
	 * Is development mode enabled?
	 */
	developmentMode?: boolean;

	/**
	 * Development mode settings
	 */
	development?: {
		/**
		 * Allow unsafe-eval in development
		 * @default false
		 */
		allowUnsafeEval?: boolean;

		/**
		 * Allow unsafe-inline in development
		 * @default false
		 */
		allowUnsafeInline?: boolean;

		/**
		 * Additional development-only sources
		 * @default ['localhost', '127.0.0.1']
		 * @note '::1' is not included by default because
		 *  the CSP spec does not allow it. Though there is a
		 *  proposal to allow it.
		 */
		additionalSources?: string[];

		/**
		 * Attempt dev server headers
		 * @default true
		 */
		attemptDevServerHeaders?: boolean | ((src: string) => boolean);
	};
}

export type AnalysisNode<Inline> = {
	nonce?: string;
	element: ChildNode;
	hash?: HashSource;
} & (Inline extends true
	? {
			content: string;
		}
	: {
			src: string;
		});

/**
 * Result of HTML analysis
 */
export interface HTMLAnalysisResult {
	/**
	 * Inline scripts found in the HTML
	 */
	inlineScripts: Array<AnalysisNode<true>>;

	/**
	 * Inline styles found in the HTML
	 */
	inlineStyles: Array<AnalysisNode<true>>;

	/**
	 * External script sources
	 */
	scriptSources: Array<AnalysisNode<false>>;

	/**
	 * External style sources
	 */
	styleSources: Array<AnalysisNode<false>>;

	/**
	 * Image sources
	 */
	imageSources: Array<AnalysisNode<false>>;

	/**
	 * Font sources
	 */
	fontSources: Array<AnalysisNode<false>>;

	/**
	 * Other resource sources grouped by type
	 */
	otherSources: Record<string, Array<AnalysisNode<false>>>;

	/**
	 * Document object
	 */
	document: Document | undefined;
	/**
	 * Head element
	 */
	head: Element | undefined;
}

/**
 * CSP generation result
 */
export interface CSPResult {
	/**
	 * CSP builder
	 */
	builder: CspDirectives;

	/**
	 * Generated headers. Empty when `generateHeaders` is false.
	 */
	headers: CspDirectiveHeaders | Record<string, never>;

	/**
	 * Generated nonces for this request
	 */
	nonces: {
		script?: string;
		style?: string;
	};

	/**
	 * Analysis results
	 */
	analysis: HTMLAnalysisResult;

	/**
	 * Modified HTML (if nonces were injected)
	 */
	html?: string;
}

/**
 * Core CSP processor class
 */
export class CSPProcessor {
	private options: Required<CSPProcessorOptions>;
	private externalResourceManager: ExternalResourceManager;

	constructor(options: CSPProcessorOptions = {}) {
		this.options = {
			...options,
			enableNonces: options.enableNonces ?? true,
			enableHashes: options.enableHashes ?? true,
			nonceGenerator: options.nonceGenerator ?? generateNonce,
			hashAlgorithm: options.hashAlgorithm ?? 'sha256',
			baseDirectives: options.baseDirectives ?? {},
			injectMetaTag: options.injectMetaTag ?? true,
			metaTagOptions: {
				replaceExisting: true,
				attributes: {},
				position: 'first',
				...options.metaTagOptions,
			},
			generateHeaders: options.generateHeaders ?? true,
			externalSources: {
				noncing: {
					scripts: false,
					styles: false,
					images: false,
					fonts: false,
					others: false,
					includePatterns: [],
					excludePatterns: [],
					...options.externalSources?.noncing,
				},
				hashing: {
					scripts: false,
					styles: false,
					images: false,
					fonts: false,
					others: false,
					includePatterns: [],
					excludePatterns: [],
					integrity: true,
					fetchExternal: false,
					localScriptIntegrity: false, // Disabled by default (advanced use case)
					localStyleIntegrity: true, // Enabled by default (common use case)
					...options.externalSources?.hashing,
				},
				resourceManager: options.externalSources?.resourceManager ?? {},
			},
			developmentMode: options.developmentMode ?? false,
			development: {
				allowUnsafeEval: false,
				allowUnsafeInline: false,
				// '::1' is not included by default because
				//  the CSP spec does not allow it. Though there is a
				//  proposal to allow it.
				additionalSources: ['localhost', '127.0.0.1'],
				attemptDevServerHeaders: true,
				...options.development,
			},
		};

		const attrs = this.options.metaTagOptions.attributes ?? {};
		for (const [key, value] of Object.entries(attrs)) {
			if (
				!/^[a-z][\w:.-]*$/i.test(key) ||
				/^(?:content|http-equiv)$/i.test(key) ||
				typeof value !== 'string' ||
				/["<>\0]/.test(value)
			)
				throw new Error('Invalid CSP meta attribute ' + key);
		}
		if (
			new Set(Object.keys(attrs).map((k) => k.toLowerCase())).size !== Object.keys(attrs).length
		)
			throw new Error('Duplicate CSP meta attribute');
		const base = this.options.baseDirectives;
		validatePolicyEnvelope(base);
		const builder = this.createPolicyBuilder();
		const headers = builder.getHeaders();
		if (!this.options.generateHeaders) {
			if (
				headers['Content-Security-Policy'] !== builder.getMetaPolicy() ||
				base.ReportOnly ||
				base.ReferrerHeader ||
				base.CSP?.referrer ||
				headers['Report-To'] ||
				headers['Reporting-Endpoints']
			) {
				throw new Error(
					'This policy requires HTTP headers. Enable generateHeaders and configure header output.',
				);
			}
			if (!this.options.injectMetaTag) throw new Error('No CSP output configured');
		}
		this.externalResourceManager = new ExternalResourceManager(
			this.options.externalSources?.resourceManager,
		);
	}

	private createPolicyBuilder(): CspDirectives {
		const { CSP, ReportTo, ReportOnly, ReferrerHeader, ReportingEndpoints } =
			this.options.baseDirectives;
		return new CspDirectives(
			{ ...CSP },
			ReportTo,
			ReportOnly || undefined,
			ReferrerHeader,
			ReportingEndpoints,
		);
	}

	/** Export an existing enforcing policy with the configured auxiliary headers. */
	getPreservedHeaders(policy: string): CSPResult['headers'] {
		return this.options.generateHeaders
			? { ...this.createPolicyBuilder().getHeaders(), 'Content-Security-Policy': policy }
			: {};
	}

	/**
	 * Get cache statistics
	 */
	async getCacheStats(): Promise<{
		size: number;
		entries: Array<{ url: string; timestamp: number; sourceType: string }>;
	}> {
		return this.externalResourceManager.getCacheStats();
	}

	/**
	 * Clear the resource cache (both memory and filesystem)
	 */
	async clearCache(): Promise<void> {
		await this.externalResourceManager.clearCache();
	}

	/**
	 * Parse HTML string into a DOM document
	 */
	parseHTML(html: string): Document {
		const handler = new DomHandler(undefined, {
			withStartIndices: true,
			withEndIndices: true,
		});
		const parser = new Parser(handler);
		parser.write(html);
		parser.end();

		const document = handler.root;

		return document;
	}

	/** Enforced policies already supplied by the HTML author. */
	getMetaPoliciesToPreserve(
		document: Document,
		owner: string,
		replaceGenerated = false,
		beforeBase = false,
	): string[] {
		const head = findOne((element) => element.name === 'head', document.children, true);
		const children = head?.children ?? this.implicitHeadElements(document);
		const baseIndex = beforeBase
			? children.findIndex(
					(child) =>
						child.type === ElementType.Tag &&
						child.name === 'base' &&
						child.attribs.href !== undefined,
				)
			: -1;
		return this.findExistingCSPMetaTags(
			baseIndex === -1 ? children : children.slice(0, baseIndex),
		)
			.filter((meta) => {
				const generator = meta.attribs['data-csp-plugins'];
				return (
					generator !== owner &&
					!(replaceGenerated && (generator === 'vite' || generator === 'cli'))
				);
			})
			.map((meta) => meta.attribs.content?.replace(/[\t\n\r]+/g, ' '))
			.filter((policy): policy is string => Boolean(policy?.trim()));
	}

	/** The first HTML base URL, if present. */
	getDocumentBase(document: Document): string | undefined {
		const head = findOne((element) => element.name === 'head', document.children, true);
		for (const child of head?.children ?? this.implicitHeadElements(document)) {
			if (
				child.type === ElementType.Tag &&
				child.name === 'base' &&
				child.attribs.href !== undefined
			) {
				return child.attribs.href;
			}
		}
		return undefined;
	}

	/**
	 * Get the text content of an element's children
	 */
	private sourceTextFromElementChildren(element: Element): string {
		return serialize(element.children, serializeOptions).replace(/\r\n?/g, '\n');
	}

	/**
	 * Analyze DOM structure and extract CSP-relevant information
	 */
	async analyzeDOM(document: Document): Promise<HTMLAnalysisResult> {
		const result: HTMLAnalysisResult = {
			inlineScripts: [],
			inlineStyles: [],
			scriptSources: [],
			styleSources: [],
			imageSources: [],
			fontSources: [],
			otherSources: {},
			document,
			head: undefined,
		};

		const elements = document.children;

		const elementSubset = findAll(
			(element) =>
				[ElementType.Script, ElementType.Style, ElementType.Tag].includes(element.type) &&
				['script', 'style', 'link', 'img', 'head'].includes(element.name),
			elements,
		);

		// Process all elements
		for (const ele of elementSubset) {
			if (ele.type === ElementType.Script) {
				const element = ele;
				const src = element.attribs.src;
				if (src) {
					result.scriptSources.push({
						src,
						element,
					} as AnalysisNode<false>);
				} else {
					// Inline script
					const content = this.sourceTextFromElementChildren(element) || '';
					if (content.trim()) {
						result.inlineScripts.push({
							content,
							element,
						} as AnalysisNode<true>);
					}
				}
			} else if (ele.type === ElementType.Style) {
				const element = ele;
				const src = element.attribs.src;
				if (src) {
					result.styleSources.push({
						src,
						element,
					} as AnalysisNode<false>);
				} else {
					// Inline style
					const content = this.sourceTextFromElementChildren(element) || '';
					if (content.trim()) {
						result.inlineStyles.push({
							content,
							element,
						} as AnalysisNode<true>);
					}
				}
			} else if (ele.type === ElementType.Tag && ele.name === 'link') {
				const element = ele;
				const rel = element.attribs.rel?.toLowerCase().split(/\s+/) ?? [];
				const href = element.attribs.href;
				if (href) {
					if (rel.includes('stylesheet')) {
						result.styleSources.push({
							src: href,
							element,
						} as AnalysisNode<false>);
					} else if (rel.includes('preload') || rel.includes('prefetch')) {
						const as = element.attribs.as;
						if (as === 'font') {
							result.fontSources.push({
								src: href,
								element,
							} as AnalysisNode<false>);
						} else if (as) {
							if (result.otherSources?.[as] === undefined) {
								result.otherSources[as] = [];
							}
							result.otherSources[as].push({
								src: href,
								element,
							} as AnalysisNode<false>);
						}
					}
				}
			} else if (ele.type === ElementType.Tag && ele.name === 'img') {
				const element = ele;
				const src = element.attribs.src;
				if (src) {
					result.imageSources.push({
						src,
						element,
					} as AnalysisNode<false>);
				}
			} else if (ele.type === ElementType.Tag && ele.name === 'head') {
				result.head = ele;
			}
		}

		return result;
	}

	/**
	 * Analyze HTML string (parses and then analyzes)
	 */
	async analyzeHTML(html: string): Promise<HTMLAnalysisResult> {
		const document = this.parseHTML(html);
		return this.analyzeDOM(document);
	}

	/**
	 * Inject CSP meta tag into document head
	 */
	private injectCSPMetaTag(
		document: Document,
		cspDirectives: CspDirectives,
		headElement?: Element,
	): void {
		const cspValue = cspDirectives.getMetaPolicy();
		if (!cspValue) return;
		const head = headElement ?? this.createHead(document);
		const newMetaTag = this.createCSPMetaTag(cspValue);
		if (this.options.metaTagOptions.replaceExisting)
			this.findExistingCSPMetaTags(head.children).forEach(removeElement);
		this.insertMetaTagAtPosition(head, newMetaTag);
	}

	/**
	 * Find or create head element
	 */
	private createHead(document: Document): Element {
		const head = new DomElement('head', {});
		for (const element of this.implicitHeadElements(document)) appendChild(head, element);

		const html = findOne((element) => element.name === 'html', document.children, false);
		if (html) {
			prependChild(html, head);
		} else {
			// A leading doctype controls standards mode and must remain first.
			const doctype = document.children.find(
				(child) =>
					child.type === ElementType.Directive && child.name.toLowerCase() === '!doctype',
			);
			if (doctype) append(doctype, head);
			else prependChild(document, head);
		}
		return head;
	}

	private implicitHeadElements(document: Document): Element[] {
		const html = findOne((element) => element.name === 'html', document.children, false);
		const headElements = new Set([
			'base',
			'link',
			'meta',
			'title',
			'style',
			'script',
			'noscript',
			'template',
		]);
		const elements: Element[] = [];
		for (const child of html?.children ?? document.children) {
			if (
				child.type === ElementType.Comment ||
				child.type === ElementType.Directive ||
				(child.type === ElementType.Text && !child.data.trim())
			)
				continue;
			if (
				(child.type === ElementType.Tag ||
					child.type === ElementType.Style ||
					child.type === ElementType.Script) &&
				headElements.has(child.name)
			) {
				elements.push(child);
			} else {
				break;
			}
		}
		return elements;
	}

	/**
	 * Find existing CSP meta tags
	 */
	private findExistingCSPMetaTags(children: ChildNode[]): Element[] {
		return children.filter((child): child is Element => {
			if (child.type === ElementType.Tag && child.name === 'meta') {
				const meta = child;
				const httpEquiv = meta.attribs['http-equiv'] || meta.attribs.httpEquiv;
				return httpEquiv?.toLowerCase() === 'content-security-policy';
			}
			return false;
		});
	}

	/**
	 * Create CSP meta tag element
	 */
	private createCSPMetaTag(cspValue: string): Element {
		const metaTag = new DomElement('meta', {
			...this.options.metaTagOptions.attributes,
			'http-equiv': 'Content-Security-Policy',
			content: cspValue,
		});

		return metaTag;
	}

	/**
	 * Insert meta tag at specified position in head
	 */
	private insertMetaTagAtPosition(head: Element, metaTag: Element): void {
		const position = this.options.metaTagOptions.position;

		if (typeof position === 'function') {
			const [resolvedPosition, resolvedElement] = position(head);
			if (resolvedPosition === 'prepend') return prepend(resolvedElement, metaTag);

			if (resolvedPosition === 'append') return append(resolvedElement, metaTag);

			if (resolvedPosition === 'prepend-child') return prependChild(resolvedElement, metaTag);

			if (resolvedPosition === 'append-child') return appendChild(resolvedElement, metaTag);
		} else if (typeof position === 'string') {
			if (position === 'first') return prependChild(head, metaTag);

			if (position === 'last') return appendChild(head, metaTag);

			if (position === 'after-title') {
				const title = findOne(
					(child) => child.type === ElementType.Tag && child.name === 'title',
					head.children,
				);
				if (title) {
					return append(title, metaTag);
				}
			}
		}

		return prependChild(head, metaTag);
	}

	/**
	 * Process DOM and generate CSP
	 */
	async processDOM(
		document: Document,
		requestNonces?: { script?: string; style?: string },
	): Promise<CSPResult> {
		const analysis = await this.analyzeDOM(document);

		// Generate nonces if enabled and not provided
		const nonces = {
			script: this.options.enableNonces
				? (requestNonces?.script ?? (await this.options.nonceGenerator()))
				: undefined,
			style: this.options.enableNonces
				? (requestNonces?.style ?? (await this.options.nonceGenerator()))
				: undefined,
		};

		// Build CSP directives based on analysis
		const cspBuilder = this.createPolicyBuilder();

		// Add script sources. Strict default is `'self'` plus hashes/nonces.
		const scriptSrc: ActionSource[] = [];
		if (this.options.enableHashes) {
			for (const script of analysis.inlineScripts) {
				const hash = await generateHash(script.content, this.options.hashAlgorithm);
				script.hash = hash;
				scriptSrc.push(hash);
			}
		}
		if (this.options.enableNonces && nonces.script !== undefined) {
			scriptSrc.push(`nonce-${nonces.script}`);
		}

		for (const scriptSource of analysis.scriptSources) {
			// Add external script nonces
			if (this.shouldNonceExternalSource(scriptSource.src, 'script')) {
				const externalNonce = await this.generateExternalNonce(scriptSource.src, 'script');
				scriptSource.nonce = externalNonce;
				scriptSrc.push(`nonce-${externalNonce}`);
			}
			// Add external script hashes
			if (this.shouldHashExternalSource(scriptSource.src, 'script')) {
				const result = await this.processExternalSourceForHashing(
					scriptSource.src,
					'script',
					scriptSource.element,
				);
				if (result.hash !== undefined) {
					scriptSource.hash = result.hash;
					scriptSrc.push(...(result.hashes ?? [result.hash]));

					// Add integrity attribute if enabled
					if (this.options.externalSources.hashing?.integrity && result.hash) {
						this.addIntegrityAttribute(scriptSource.element, result.hash);
					}
				}
			}
		}

		// Add style sources. Strict default is `'self'` plus hashes/nonces.
		const styleSrc: Sources = [];
		if (this.options.enableHashes) {
			for (const style of analysis.inlineStyles) {
				const hash = await generateHash(style.content, this.options.hashAlgorithm);
				style.hash = hash;
				styleSrc.push(hash);
			}
		}
		if (this.options.enableNonces && nonces.style !== undefined) {
			styleSrc.push(`nonce-${nonces.style}`);
		}

		for (const styleSource of analysis.styleSources) {
			// Add external style nonces
			if (this.shouldNonceExternalSource(styleSource.src, 'style')) {
				const externalNonce = await this.generateExternalNonce(styleSource.src, 'style');
				styleSource.nonce = externalNonce;
				styleSrc.push(`nonce-${externalNonce}`);
			}
			// Add external style hashes
			if (this.shouldHashExternalSource(styleSource.src, 'style')) {
				const result = await this.processExternalSourceForHashing(
					styleSource.src,
					'style',
					styleSource.element,
				);
				if (result.hash !== undefined) {
					styleSource.hash = result.hash;
					styleSrc.push(...(result.hashes ?? [result.hash]));

					// Add integrity attribute if enabled
					if (this.options.externalSources.hashing?.integrity && result.hash) {
						this.addIntegrityAttribute(styleSource.element, result.hash);
					}
				}
			}
		}

		// Add image sources with potential nonces
		const imgSrc: Sources = [];
		for (const imageSource of analysis.imageSources) {
			if (this.shouldNonceExternalSource(imageSource.src, 'image')) {
				const externalNonce = await this.generateExternalNonce(imageSource.src, 'image');
				imageSource.nonce = externalNonce;
				imgSrc.push(`nonce-${externalNonce}`);
			}
			// Add external image hashes
			if (this.shouldHashExternalSource(imageSource.src, 'image')) {
				const result = await this.processExternalSourceForHashing(imageSource.src, 'image');
				if (result.hash !== undefined) {
					imageSource.hash = result.hash;
					imgSrc.push(result.hash);

					// Add integrity attribute if enabled
					if (this.options.externalSources.hashing?.integrity && result.hash) {
						this.addIntegrityAttribute(imageSource.element, result.hash);
					}
				}
			}
		}

		// Add font sources with potential nonces
		const fontSrc: Sources = [];
		for (const fontSource of analysis.fontSources) {
			if (this.shouldNonceExternalSource(fontSource.src, 'font')) {
				const externalNonce = await this.generateExternalNonce(fontSource.src, 'font');
				fontSource.nonce = externalNonce;
				fontSrc.push(`nonce-${externalNonce}`);
			}
			// Add external font hashes
			if (this.shouldHashExternalSource(fontSource.src, 'font')) {
				const result = await this.processExternalSourceForHashing(fontSource.src, 'font');
				if (result.hash !== undefined) {
					fontSource.hash = result.hash;
					fontSrc.push(result.hash);

					// Add integrity attribute if enabled
					if (this.options.externalSources.hashing?.integrity && result.hash) {
						this.addIntegrityAttribute(fontSource.element, result.hash);
					}
				}
			}
		}
		if (this.options.developmentMode) {
			if (this.options.development?.allowUnsafeInline) {
				styleSrc.push('unsafe-inline');
				scriptSrc.push('unsafe-inline');
			}
			if (this.options.development?.allowUnsafeEval) {
				scriptSrc.push('unsafe-eval');
			}
		}

		// Update CSP directives
		cspBuilder.CSP['script-src'] = appendSources(
			cspBuilder.CSP['script-src'] ?? cspBuilder.CSP['default-src'] ?? [STRICT_FETCH_DEFAULT],
			scriptSrc,
		);
		const stylePolicy = appendSources(
			cspBuilder.CSP['style-src'] ??
				(cspBuilder.CSP['default-src'] === undefined
					? [STRICT_FETCH_DEFAULT]
					: listSources(cspBuilder.CSP['default-src']).filter(
							(v) =>
								v !== 'wasm-unsafe-eval' &&
								v !== 'inline-speculation-rules' &&
								v !== 'strict-dynamic' &&
								v !== 'report-sample',
						)),
			styleSrc,
		);
		// Script-only fallback keywords do not create an authored empty style policy.
		if (stylePolicy.length) cspBuilder.CSP['style-src'] = stylePolicy;
		if (imgSrc.length > 0) {
			cspBuilder.CSP['img-src'] = appendSources(
				cspBuilder.CSP['img-src'] as Sources | undefined,
				imgSrc,
			);
		}
		if (fontSrc.length > 0) {
			cspBuilder.CSP['font-src'] = appendSources(
				cspBuilder.CSP['font-src'] as Sources | undefined,
				fontSrc,
			);
		}

		if (this.options.developmentMode) {
			const additionalSources = this.options.development?.additionalSources ?? [];
			if (additionalSources.length > 0) {
				const defaultSrc = cspBuilder.CSP['default-src'] ?? [];
				cspBuilder.CSP = {
					...cspBuilder.CSP,
					'default-src': appendSources(defaultSrc, additionalSources as ActionSource[]),
				};
			}
		}
		// Inject nonces into DOM if enabled
		if (
			this.options.enableNonces &&
			(nonces.script !== undefined || nonces.style !== undefined)
		) {
			// Add nonces to inline scripts and styles
			if (nonces.script !== undefined) {
				for (const inlineScript of analysis.inlineScripts) {
					inlineScript.nonce = nonces.script;
					// Add nonce attribute to the DOM element
					if (inlineScript.element !== undefined && 'attribs' in inlineScript.element) {
						inlineScript.element.attribs.nonce = nonces.script;
					}
				}
			}

			if (nonces.style !== undefined) {
				for (const inlineStyle of analysis.inlineStyles) {
					inlineStyle.nonce = nonces.style;
					// Add nonce attribute to the DOM element
					if (inlineStyle.element !== undefined && 'attribs' in inlineStyle.element) {
						inlineStyle.element.attribs.nonce = nonces.style;
					}
				}
			}
		}

		// Inject CSP meta tag if enabled
		if (this.options.injectMetaTag) {
			this.injectCSPMetaTag(document, cspBuilder, analysis.head);
		}

		// Serialize modified HTML
		const modifiedHtml = serialize(document.children, serializeOptions);

		return {
			builder: cspBuilder,
			headers: this.options.generateHeaders ? cspBuilder.getHeaders() : {},
			nonces,
			analysis,
			html: modifiedHtml,
		};
	}

	/**
	 * Process HTML string (parses and then processes)
	 */
	async processHTML(
		html: string,
		requestNonces?: { script?: string; style?: string },
	): Promise<CSPResult> {
		const document = this.parseHTML(html);
		return this.processDOM(document, requestNonces);
	}

	/**
	 * Check if a source should be nonced based on external noncing options
	 */
	private shouldNonceExternalSource(
		source: string,
		type: 'script' | 'style' | 'image' | 'font' | 'other',
	): boolean {
		const externalNoncing = this.options.externalSources?.noncing ?? {};

		// Check if noncing is enabled for this type
		const typeEnabled = externalNoncing[`${type}s` as keyof typeof externalNoncing] as boolean;
		if (!typeEnabled) {
			return false;
		}

		// Check exclude patterns first
		const excludePatterns = externalNoncing.excludePatterns || [];
		for (const pattern of excludePatterns) {
			if (typeof pattern === 'string') {
				if (source.includes(pattern)) {
					return false;
				}
			} else {
				if (pattern.test(source)) {
					return false;
				}
			}
		}

		// If include patterns are specified, check them
		const includePatterns = externalNoncing.includePatterns || [];
		if (includePatterns.length > 0) {
			for (const pattern of includePatterns) {
				if (typeof pattern === 'string') {
					if (source.includes(pattern)) {
						return true;
					}
				} else {
					if (pattern.test(source)) {
						return true;
					}
				}
			}
			return false; // No patterns matched
		}

		return true; // No include patterns specified, so nonce all of this type
	}

	/**
	 * Generate nonce for external sources
	 */
	private async generateExternalNonce(
		src: string,
		type: 'script' | 'style' | 'image' | 'font' | 'other',
	): Promise<string> {
		const externalNoncing = this.options.externalSources?.noncing;
		const generator = externalNoncing?.nonceGenerator || this.options.nonceGenerator;
		return generator(src, type);
	}

	/**
	 * Check if a source should be hashed based on external hashing options
	 */
	shouldHashExternalSource(
		source: string,
		type: 'script' | 'style' | 'image' | 'font' | 'other',
	): boolean {
		const externalHashing = this.options.externalSources?.hashing ?? {};

		// Check if hashing is enabled for this type
		const typeEnabled = externalHashing[`${type}s` as keyof typeof externalHashing] as boolean;
		if (!typeEnabled) {
			return false;
		}

		// Check local integrity flags for local resources
		if (type === 'script' && !externalHashing.localScriptIntegrity) {
			// Skip local scripts if localScriptIntegrity is disabled
			if (this.isLocalResource(source)) {
				return false;
			}
		}

		if (type === 'style' && !externalHashing.localStyleIntegrity) {
			// Skip local styles if localStyleIntegrity is disabled
			if (this.isLocalResource(source)) {
				return false;
			}
		}

		// Check exclude patterns first
		const excludePatterns = externalHashing.excludePatterns || [];
		for (const pattern of excludePatterns) {
			if (typeof pattern === 'string') {
				if (source.includes(pattern)) {
					return false;
				}
			} else {
				if (pattern.test(source)) {
					return false;
				}
			}
		}

		// If include patterns are specified, check them
		const includePatterns = externalHashing.includePatterns || [];
		if (includePatterns.length > 0) {
			for (const pattern of includePatterns) {
				if (typeof pattern === 'string') {
					if (source.includes(pattern)) {
						return true;
					}
				} else {
					if (pattern.test(source)) {
						return true;
					}
				}
			}
			return false; // No patterns matched
		}

		return true; // No include patterns specified, so hash all of this type
	}

	/**
	 * Process external source for hashing
	 */
	private async processExternalSourceForHashing(
		src: string,
		type: 'script' | 'style' | 'image' | 'font' | 'other',
		element?: ChildNode,
	): Promise<{ hash?: HashSource; hashes?: HashSource[] }> {
		const externalHashing = this.options.externalSources?.hashing ?? {};

		// Use custom hash generator if provided
		if (externalHashing.hashGenerator) {
			try {
				const integrity =
					element &&
					'attribs' in element &&
					!Object.hasOwn(element.attribs, 'data-csp-plugins-integrity')
						? element.attribs.integrity
						: undefined;
				const result = await externalHashing.hashGenerator(src, type, integrity);
				if (Array.isArray(result)) {
					const hashes = result.map((hash) => toHashSource(hash, this.options.hashAlgorithm));
					return { hash: hashes[0], hashes };
				}
				return result === undefined
					? {}
					: { hash: toHashSource(result, this.options.hashAlgorithm) };
			} catch {
				return {};
			}
		}

		// Use external resource manager for fetching and hashing
		const result = await this.externalResourceManager.processExternalResource(
			src,
			type,
			externalHashing.fetchExternal,
		);

		// If we have content, generate hash from it
		if (result.fetched && result.sourceType !== 'data' && result.content !== undefined) {
			try {
				const hash = await generateHash(result.content, this.options.hashAlgorithm);
				return { hash };
			} catch {
				return {};
			}
		}

		return {};
	}

	/**
	 * Check if a resource is local (not external)
	 */
	private isLocalResource(source: string): boolean {
		// Simple check for local resources
		// This could be enhanced with more sophisticated local resource detection
		return !source.startsWith('//') && !/^[a-z][a-z\d+.-]*:/i.test(source);
	}

	/**
	 * Add integrity attribute to external source
	 */
	private addIntegrityAttribute(element: ChildNode, hash: string): void {
		if (
			(element.type === ElementType.Tag ||
				element.type === ElementType.Script ||
				element.type === ElementType.Style) &&
			'attribs' in element
		) {
			const tagElement = element;
			if (
				tagElement.name === 'script' ||
				tagElement.name === 'style' ||
				tagElement.name === 'img' ||
				tagElement.name === 'link'
			) {
				if (
					!tagElement.attribs.integrity ||
					Object.hasOwn(tagElement.attribs, 'data-csp-plugins-integrity')
				) {
					tagElement.attribs.integrity = toHashSource(hash, this.options.hashAlgorithm);
					tagElement.attribs['data-csp-plugins-integrity'] = '';
				}
			}
		}
	}
}

/** Reject mixed flat directives and header options before destructuring drops unknown fields. */
export function validatePolicyEnvelope(base: object): void {
	const record = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v);
	if (!record(base)) throw new TypeError('Expected a policy object');
	for (const [key, value] of Object.entries(base)) {
		if (!['CSP', 'ReportOnly', 'ReportTo', 'ReferrerHeader', 'ReportingEndpoints'].includes(key))
			throw new TypeError(
				'Unknown policy field ' +
					key +
					'. Put enforcing directives under CSP when using header options.',
			);
		if (value === undefined || (key === 'ReportOnly' && value === false)) continue;
		if (
			key === 'ReferrerHeader'
				? typeof value !== 'string' || !value
				: key === 'ReportTo'
					? !(record(value) || Array.isArray(value))
					: !record(value)
		)
			throw new TypeError('Invalid policy field ' + key);
	}
}
