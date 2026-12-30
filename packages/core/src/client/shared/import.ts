import { ScramjetClient } from "@client/index";
import {
	type ImportMapState,
	type ModuleResolution,
	parseImportMaps,
	prefixImportURL,
	resolveModuleSpecifier,
} from "@rewriters/importmap";
import {
	Object_defineProperty,
	Object_entries,
	Promise_reject,
} from "@/shared/snapshot";
import { globals } from "@/shared/globals";

const isObject = (value: unknown): value is object =>
	(typeof value === "object" && value !== null) || typeof value === "function";

/**
 * The options of an `import()`, read once and in the order the language reads
 * them, as a plain copy. What is not valid is copied as it is, for the native
 * to refuse in its own words; `refused` says that it will, before it so much
 * as resolves the specifier. (A `type` it does not know is refused after.)
 */
function readImportOptions(options: any): { init: any; refused: boolean } {
	if (options === undefined) return { init: options, refused: false };
	if (!isObject(options)) return { init: options, refused: true };

	const attributes = (options as any).with;
	if (!isObject(attributes)) {
		return { init: { with: attributes }, refused: attributes !== undefined };
	}

	const copy: any = { __proto__: null };
	let refused = false;
	const entries = Object_entries(attributes);
	for (let i = 0; i < entries.length; i++) {
		const key = entries[i][0];
		copy[key] = entries[i][1];
		if (key !== "type" || typeof copy[key] !== "string") refused = true;
	}

	return { init: { with: copy }, refused };
}

export default function (client: ScramjetClient, self: Self) {
	const NativeFunction = new client.native.window(self).Function;
	let boundimport: (url: string, options?: any) => Promise<any>;
	try {
		boundimport = new NativeFunction(
			"url",
			"options",
			"return import(url, options)"
		) as typeof boundimport;
	} catch {
		// an engine without import attributes, where a second argument is a
		// syntax error
		boundimport = new NativeFunction(
			"url",
			"return import(url)"
		) as typeof boundimport;
	}

	/**
	 * The import maps the document has registered, as the page wrote them.
	 *
	 * Resolved here rather than left to the browser, because the browser
	 * resolves an `import()` against the *calling script's* URL - and every
	 * dynamic import is called from `boundimport`, a function of scramjet's own,
	 * whose URL no scope the page wrote will ever match.
	 *
	 * Null in a worker, which has no import maps, and in a document with none.
	 */
	// parsed once per set of maps (and base): normalizing a map is linear in
	// its entries, and every `import()` asks
	let parsedKey: string | null = null;
	let parsed: ImportMapState | null = null;

	const importMaps = (): ImportMapState | null => {
		const document = client.global.document as Document | undefined;
		if (!document) return null;

		const sources = client.text.registeredImportMaps(document);
		if (sources.length === 0) return null;

		const base = client.meta.base;
		const key = base.href + "\u0000" + sources.join("\u0000");
		if (key !== parsedKey) {
			parsed = parseImportMaps(sources, base);
			parsedKey = key;
		}

		return parsed;
	};

	/** What `specifier` resolves to for the script or module at `base`. */
	const resolve = (specifier: string, base: string): ModuleResolution =>
		resolveModuleSpecifier(importMaps(), specifier, base);

	Object_defineProperty(self, globals.importfn, {
		/**
		 * https://tc39.es/ecma262/#sec-evaluate-import-call - the specifier is
		 * converted to a string, then the options are read, then the specifier
		 * is resolved, and whatever any of that throws rejects the promise
		 * instead of being thrown at the caller.
		 */
		value: function (base: string, specifier: unknown, options?: unknown) {
			let url: string;
			let init: any;
			let optionsRefused: boolean;
			try {
				// a template and not `String()`, which accepts a symbol
				url = `${specifier as string}`;
				({ init, refused: optionsRefused } = readImportOptions(options));
			} catch (error) {
				return Promise_reject(error);
			}

			const resolved = resolve(url, base);
			if ("refused" in resolved) {
				// a specifier nothing resolves, so that only the options can be
				// what the native complains about
				if (optionsRefused) return boundimport("", init);

				return Promise_reject(
					client.errors.typeError({
						detail: `Failed to resolve module specifier '${url}'`,
					})
				);
			}

			// through a prefix entry: the URL a static import of the same
			// specifier gets, or the module would be loaded and run twice
			if (resolved.viaPrefix) {
				return boundimport(
					prefixImportURL(
						resolved.viaPrefix.address,
						resolved.viaPrefix.rest,
						client.context,
						client.meta
					),
					init
				);
			}

			// the map's `integrity` is not enforced - see `rewriters/importmap`
			return boundimport(
				client.rewriteUrl(resolved.url.href, { isModule: true }),
				init
			);
		},
		writable: false,
		configurable: false,
		enumerable: false,
	});
	Object_defineProperty(self, globals.metafn, {
		value: function (metaobj: any, base: string) {
			metaobj.url = base;
			// https://html.spec.whatwg.org/multipage/webappapis.html#hostgetimportmetaproperties
			// a method, which like the native has a name and is no constructor
			metaobj.resolve = {
				resolve(specifier: unknown): string {
					const url = `${specifier as string}`;
					const resolved = resolve(url, base);
					if ("refused" in resolved) {
						throw client.errors.typeError({
							detail: `Failed to resolve module specifier ${url}: ${resolved.refused}`,
						});
					}

					return resolved.url.href;
				},
			}.resolve;

			return metaobj;
		},
		writable: false,
		configurable: false,
		enumerable: false,
	});
}
