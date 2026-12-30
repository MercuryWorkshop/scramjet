import {
	BareCompatibleClient,
	ProxyTransport,
	RawHeaders,
} from "@mercuryworkshop/proxy-transports";
import { SCRAMJETCLIENT } from "@/symbols";
import { generatedFrameName } from "@client/helpers";
import { createLocationProxy } from "@client/location";
import { createWrapFn } from "@client/shared/wrap";
import { LifecycleHooks } from "@client/events";
import {
	frozenBaseUrl,
	rewriteUrl,
	RewriteUrlOptions,
	unrewriteUrl,
	type URLMeta,
} from "@rewriters/url";
import {
	flagEnabled,
	BooleanFlag,
	HtmlRewriterHooks,
	ScramjetContext,
	ScramjetHeaders,
} from "@/shared";
import { iswindow } from "./entry";
import { SingletonBox } from "./singletonbox";
import { AttributeLayer } from "./attributes";
import { rewriteJs } from "@rewriters/js";
import { TextLayer } from "./text";
import { Patcher, type Proxy, type Trap } from "./patching";
import { ScramjetConfig } from "@/types";
import { Tap } from "@/Tap";
import { type CookieSyncEntry, type CookieSyncOptions } from "@/fetch";
import { AnyFunction } from "@/types";
import {
	_URL,
	Error,
	String,
	Reflect_apply,
	Reflect_get,
	Reflect_set,
	Reflect_construct,
	Object_getOwnPropertyDescriptor,
	Object_hasOwn,
	Object_defineProperty,
	Math_random,
	_Map,
	_Set,
	Object_create,
	Object_getOwnPropertyDescriptors,
	Object_getOwnPropertyNames,
	Object_getPrototypeOf,
	Object_setPrototypeOf,
	Object_assign,
	Promise_then,
	drain,
	String_startsWith,
	String_split,
	Array_includes,
} from "@/shared/snapshot";
import { createIndirectEval } from "./shared/eval";
import { NativeErrors, type NativeErrorSite } from "./nativeerror";
import { serializeOriginKey } from "./shared/postmessage";
import { policySandboxesOrigin } from "./csp";
import { sandboxesOrigin } from "@/shared/sandbox";

export { GlobalScope } from "./patching";
export type { ProxyCtx, Proxy, TrapCtx, Trap, Trampoline } from "./patching";

export type ScramjetClientInit = {
	context: ScramjetContext;
	transport: ProxyTransport;
	sendSetCookie: (
		cookies: CookieSyncEntry[],
		options?: CookieSyncOptions
	) => Promise<void>;
	shouldBlockMessageEvent?: (ev: MessageEvent) => boolean;
	hookSubcontext: (self: Self, frame?: HTMLIFrameElement) => ScramjetClient;
	initHeaders: RawHeaders;
	/** document.referrer, for a document the proxy served. */
	referrer?: string;
	/** The encoding of a document the proxy served, see `URLMeta.encoding`. */
	encoding?: string;
};

export type ScramjetModule = {
	enabled: (client: ScramjetClient, self: GlobalThis) => boolean | undefined;
	disabled: (client: ScramjetClient, self: GlobalThis) => void | undefined;
	order: number | undefined;
	default: (client: ScramjetClient, self: GlobalThis) => void;
};

function findBox(global: Window, seen: Window[]): SingletonBox | null {
	if (Array_includes(seen, global)) return null;
	seen[seen.length] = global;

	try {
		if ((SCRAMJETCLIENT in global) as any) {
			return global[SCRAMJETCLIENT].box;
		}
	} catch {}

	try {
		const b = findBox(global.parent, seen);
		if (b) return b;
	} catch {}

	try {
		const b = findBox(global.top, seen);
		if (b) return b;
	} catch {}

	try {
		if (global.opener) {
			const b = findBox(global.opener, seen);
			if (b) return b;
		}
	} catch {}

	for (let i = 0; i < global.length; i++) {
		try {
			const b = findBox(global[i], seen);
			if (b) return b;
		} catch {}
	}

	return null;
}

/** the longest URL {@link ScramjetClient.unrewriteUrl} remembers */
const UNREWRITTEN_URL_MAX = 2048;
/** how much, in characters, one remembered evaluated string may take up */
const EVALUATED_ENTRY_MAX = 256 * 1024;
/** and all of a client's, before it starts over */
const EVALUATED_TOTAL_MAX = 2 * 1024 * 1024;

/** what a `client.native` view wraps */
// eslint-disable-next-line scramjet-core/no-globals -- evaluated at load
const VIEW_TARGET = Symbol("native view target");

/**
 * The class behind `client.native[name]`: `new View(object).member` reads,
 * writes or calls `name`'s native member on `object`.
 *
 * A view is a plain object, and its members live on one prototype per class,
 * each defined the first time anything asks for it - by the proxy at the
 * bottom of the chain, which is only ever reached for a member not defined
 * yet, and throws for one the interface does not have. A method is handed
 * out bound to the view's object, so it can be taken off and called later.
 */
function nativeView(
	prototype: string,
	descriptors: Record<string | symbol, PropertyDescriptor>
) {
	const members = Object_create(null);
	const define = (key: string | symbol): boolean => {
		const desc = descriptors[key as string];
		if (!desc) return false;
		// only the fields it has: one it lacks would be read off
		// `Object.prototype`, where a page's getter is called with the
		// descriptor - and the raw native in it - as its receiver
		const fn = Object_hasOwn(desc, "value") ? desc.value : undefined;
		const get = Object_hasOwn(desc, "get") ? desc.get : undefined;
		const set = Object_hasOwn(desc, "set") ? desc.set : undefined;
		Object_defineProperty(members, key, {
			// defining reads the fields left out off the prototype too
			__proto__: null,
			get:
				typeof fn === "function"
					? function (this: any) {
							const object = this[VIEW_TARGET];
							// constructible as well: `new global.EvalError(...)` builds
							// the native one
							return function (...args: any[]) {
								return new.target
									? Reflect_construct(fn, args)
									: Reflect_apply(fn, object, args);
							};
						}
					: get
						? function (this: any) {
								return Reflect_apply(get, this[VIEW_TARGET], []);
							}
						: () => undefined,
			set: set
				? function (this: any, value: any) {
						Reflect_apply(set, this[VIEW_TARGET], [value]);
					}
				: () => {
						throw new Error(
							`No native setter ${String(key)} found for ${prototype}`
						);
					},
		} as PropertyDescriptor);
		return true;
	};
	Object_setPrototypeOf(
		members,
		new Proxy(Object_create(null), {
			get(_target, key, receiver) {
				if (!define(key)) {
					throw new Error(
						`No native method|getter ${String(key)} found for ${prototype}`
					);
				}
				return Reflect_get(members, key, receiver);
			},
			set(_target, key, value, receiver) {
				if (!define(key)) {
					throw new Error(
						`No native setter ${String(key)} found for ${prototype}`
					);
				}
				return Reflect_set(members, key, value, receiver);
			},
		})
	);
	// a writable slot for the target, so the assignment below makes an own
	// property on the view without reaching the proxy
	Object_defineProperty(members, VIEW_TARGET, {
		__proto__: null,
		value: null,
		writable: true,
	} as PropertyDescriptor);
	const View = function (this: any, object: any) {
		this[VIEW_TARGET] = object;
	} as unknown as new (object: any) => any;
	View.prototype = members;
	return View;
}

/**
 * https://html.spec.whatwg.org/multipage/urls-and-fetching.html#matches-about:blank -
 * a fragment is allowed on either, and a query on about:blank but not on
 * about:srcdoc.
 */
function isAboutBlankOrSrcdoc(url: _URL): boolean {
	const href = String_split(url.href, "#")[0];

	return (
		href === "about:blank" ||
		String_startsWith(href, "about:blank?") ||
		href === "about:srcdoc"
	);
}

export class ScramjetClient {
	locationProxy: any;
	indirectEval: any;
	/** the creator's {@link originKey}, for a document that inherits it */
	private readonly creatorOriginKey: string | null;
	/** whether scramjet does not know the origin such a document inherits */
	private readonly creatorOriginUnknown: boolean;
	/**
	 * The document that created this one - see {@link captureCreator} - for
	 * its base URL, which an about:blank or srcdoc document resolves against
	 * in place of its own URL.
	 */
	private readonly creator: ScramjetClient | null;
	/** whether a sandbox forces this document into an opaque origin */
	private sandboxedOrigin: boolean;
	serviceWorker: ServiceWorkerContainer;
	bare: BareCompatibleClient;
	/** builds errors a page cannot tell from the browser's own */
	errors: NativeErrors;

	wrapfn: (i: any, ...args: any) => any;

	meta: URLMeta;

	box: SingletonBox;

	/** The attribute layer: every attribute read and write goes through it. */
	attributes: AttributeLayer;
	/** The text layer: a script's and a style's source, and the text around them. */
	text: TextLayer;
	/** Every member patched in this realm, and how: see {@link Patcher}. */
	private readonly patcher: Patcher;

	context: ScramjetContext;

	initHeaders: ScramjetHeaders;

	/**
	 * document.referrer as the proxy worked it out when it served the
	 * document. Unset for one it never served (an initial about:blank, a
	 * srcdoc, a worker), whose referrer the browser keeps.
	 */
	documentReferrer?: string;

	/** Assigned by {@link SingletonBox.registerClient}. */
	id: string;

	/** Set once `hook` has installed every module. */
	private hooked = false;

	hooks = {
		rewriter: {
			html: Tap.create<HtmlRewriterHooks>(),
		},
		lifecycle: Tap.create<LifecycleHooks>(),
	};

	native = new Proxy(
		{},
		{
			get: (_target: any, prototype: string) => {
				// Each class closes over this client's fixed native descriptor table.
				const cached = this.nativeClasses.get(prototype);
				if (cached) return cached;
				const descriptors = this.natives(prototype);
				if (!descriptors) {
					throw new Error(`No native descriptors found for ${prototype}`);
				}
				const nativeClass = nativeView(prototype, descriptors);
				this.nativeClasses.set(prototype, nativeClass);
				return nativeClass;
			},
		}
	);
	private nativeClasses = new _Map<string, any>();
	/** the tables {@link natives} has put together, by interface name */
	nativeStore: Map<string, Record<string, PropertyDescriptor>> = new _Map();
	private nativeProtos = new _Map<string, object>();
	private nativeSnapshot = new _Map<
		object,
		[Record<string, PropertyDescriptor>, object | null]
	>();
	private nativeTables = new _Map<object, Record<string, PropertyDescriptor>>();

	/**
	 * The tables below chain to a null prototype, and not for tidiness. Each
	 * chain ends at `Object.prototype`, whose descriptor map carries an enumerable
	 * `__proto__` entry, and `Object_assign` copies with [[Set]] - so on an
	 * ordinary object that last step ran `Object.prototype.__proto__`'s
	 * *setter* and reparented the table to the descriptor object instead of
	 * storing a key on it. Two things followed: every entry silently lost its
	 * `__proto__` descriptor, and the table then inherited `get`, `set`,
	 * `enumerable` and `configurable` from that descriptor object - so a
	 * `client.native.X(o).get` for an interface with no own `get` answered
	 * `undefined` where it owes a "No native method" throw. With no prototype
	 * there is no setter to find and the key is defined outright.
	 */
	saveNatives() {
		// what each prototype holds, and what it inherits from, now - before
		// the page can change either. The tables are put together from this
		// when something asks for one, which is a hundred-odd interfaces of
		// the seven hundred a realm has
		const capture = (proto: any) => {
			while (proto && !this.nativeSnapshot.has(proto)) {
				const parent = Object_getPrototypeOf(proto);
				this.nativeSnapshot.set(proto, [
					Object_getOwnPropertyDescriptors(proto),
					parent,
				]);
				proto = parent;
			}
		};

		// handle both globals bound to the scope's prototype, and globals bound to the scope itself (e.g. window)
		this.nativeProtos.set("window", this.global);
		capture(this.global);

		// from the descriptors, since a getter can have effects: `window.fence`
		// makes a deprecation report. An interface object is a data property
		const globals = this.nativeSnapshot.get(this.global)![0];
		for (const key of drain(Object_getOwnPropertyNames(globals))) {
			const value = globals[key].value;
			if (typeof value === "function" && "prototype" in value) {
				this.nativeProtos.set(key, value.prototype);
				capture(value.prototype);
			}
		}
	}

	/**
	 * The native descriptors of interface `name` (or "window", the global's),
	 * own and inherited, as {@link saveNatives} found them.
	 */
	natives(name: string): Record<string, PropertyDescriptor> | undefined {
		let table = this.nativeStore.get(name);
		if (table) return table;
		const proto = this.nativeProtos.get(name);
		if (!proto) return undefined;
		table = this.nativeTable(proto);
		this.nativeStore.set(name, table);
		return table;
	}

	// one table per prototype, holding its own descriptors and inheriting its
	// parent's, so a prototype shared by many interfaces (Node, Element,
	// HTMLElement, ...) is copied once rather than once per interface below it
	private nativeTable(proto: object): Record<string, PropertyDescriptor> {
		let table = this.nativeTables.get(proto);
		if (table) return table;
		// read by index: destructuring would ask the page's array iterator
		const entry = this.nativeSnapshot.get(proto)!;
		const descriptors = entry[0];
		const parent = entry[1];
		table = Object_create(parent ? this.nativeTable(parent) : null);
		Object_assign(table, descriptors);
		this.nativeTables.set(proto, table!);
		return table!;
	}

	constructor(
		public global: GlobalThis,
		public init: ScramjetClientInit
	) {
		if (SCRAMJETCLIENT in global) {
			dbg.error(
				"attempted to initialize a scramjet client, but one is already loaded - this is very bad"
			);
			throw new Error();
		}

		if (iswindow) {
			const b = findBox(global as unknown as Window, []);
			if (b) {
				this.box = b;
			}
		}

		if (!this.box) {
			this.box = new SingletonBox(this);
		}

		this.saveNatives();
		this.errors = new NativeErrors(global as Self);
		this.attributes = new AttributeLayer(this);
		this.text = new TextLayer(this);
		this.patcher = new Patcher(this);

		this.box.registerClient(this, global as Self);

		this.context = init.context;
		if (init.initHeaders)
			this.initHeaders = ScramjetHeaders.fromRawHeaders(init.initHeaders);
		// the content security policy is this document's response's, not the
		// one a client hooked early started out with
		this.box.cspStates.delete(this);
		this.documentReferrer = init.referrer;
		this.context.hooks = {
			rewriter: this.hooks.rewriter,
		};

		// after `registerClient` and `context`, both of which it reads through,
		// and before anything that could hand this window back to a page
		const creator = this.captureCreator();
		this.creatorOriginKey = creator ? creator.originKey : null;
		this.creatorOriginUnknown = creator ? creator.originUnknown : true;
		this.creator = creator;
		this.sandboxedOrigin = this.captureSandboxedOrigin();

		this.bare = new BareCompatibleClient(init.transport);

		this.serviceWorker = this.global.navigator.serviceWorker;

		if (iswindow) {
			global.document[SCRAMJETCLIENT] = this;
		}

		this.indirectEval = createIndirectEval(this);
		this.wrapfn = createWrapFn(this, global);
		// eslint-disable-next-line @typescript-eslint/no-this-alias
		const client = this;
		this.meta = {
			encoding: init.encoding,
			get origin() {
				return client.url;
			},
			/**
			 * https://html.spec.whatwg.org/multipage/urls-and-fetching.html#document-base-url -
			 * the frozen base URL of the first base element with an href: that
			 * href parsed against the fallback base URL. One the browser ignores
			 * leaves the fallback in place (see `frozenBaseUrl`).
			 */
			get base() {
				const fallback = client.fallbackBaseUrl();
				if (iswindow) {
					const base = client.baseElement(client.global.document);
					const href = base ? client.attributes.get(base, "href") : null;
					const frozen = href === null ? null : frozenBaseUrl(href, fallback);
					if (frozen) return frozen;
				}

				return fallback;
			},
			get rawUrl() {
				return iswindow ? client.global.location.href : undefined;
			},
			/**
			 * What `_top` has to say to reach this tree's top-level: the real
			 * name of the emulated top-level, whose real parent is the embedder,
			 * so the keyword itself would leave the proxy. In a real top-level
			 * tree, a popup's, the keyword already means the right one, and in
			 * that top-level itself it is the document.
			 */
			get topFrameName() {
				if (!iswindow)
					throw new Error("topFrameName was called from a worker?");
				const top = client.topmostClient();
				if (top.isEmulatedTop) return top.frameName();

				return top === client ? null : "_top";
			},
			/**
			 * What `_parent` has to say: the emulated top-level's own name in
			 * the emulated top-level, which is its own parent as far as the page
			 * knows, and the keyword itself anywhere below it.
			 */
			get parentFrameName() {
				if (!iswindow)
					throw new Error("parentFrameName was called from a worker?");

				return client.isEmulatedTop ? client.frameName() : "_parent";
			},
		};
		this.locationProxy = createLocationProxy(this, global);

		global[SCRAMJETCLIENT] = this;
	}

	/** Apply document injection init when a client was already installed (e.g. early contentWindow). */
	syncDocumentInit(init: {
		initHeaders: RawHeaders;
		referrer?: string;
		encoding?: string;
		cookies?: string;
	}) {
		this.initHeaders = ScramjetHeaders.fromRawHeaders(init.initHeaders);
		// the content security policy is this document's response's, not the
		// one a client hooked early started out with
		this.box.cspStates.delete(this);
		// and that policy can sandbox it
		this.sandboxedOrigin = this.captureSandboxedOrigin();
		this.documentReferrer = init.referrer;
		this.meta.encoding = init.encoding;
		if (init.cookies !== undefined) {
			this.context.cookieJar.load(init.cookies);
		}
	}

	hook() {
		// every module's `Proxy` and `Trap` handlers are fresh closures on each
		// run, so a second hook would stack a second copy of all of them
		if (this.hooked) throw new Error("client.hook() called twice");

		const context = import.meta.webpackContext(".", {
			recursive: true,
		});

		const modules: ScramjetModule[] = [];

		for (const key of drain(context.keys())) {
			if (!key.endsWith(".ts")) continue;
			if (
				(key.startsWith("./dom/") && "window" in this.global) ||
				(key.startsWith("./worker/") && "WorkerGlobalScope" in this.global) ||
				key.startsWith("./shared/")
			) {
				modules.push(context(key) as ScramjetModule);
			}
		}

		modules.sort((a, b) => {
			const aorder = a.order || 0;
			const border = b.order || 0;

			return aorder - border;
		});

		for (const module of drain(modules)) {
			// one module throwing used to abort the loop, so a single interface
			// missing from this realm silently left every module after it
			// uninstalled. a hooked-but-incomplete realm is bad; an unhooked one
			// is a hole, so keep going and be loud about it
			try {
				if (!module.enabled || module.enabled(this, this.global))
					module.default(this, this.global);
				else if (module.disabled) module.disabled(this, this.global);
			} catch (err) {
				dbg.error("failed to install scramjet module", err);
			}
		}

		// read once every module has installed and before any page script has
		// run, so these are our interceptors rather than the page's
		const EventTarget_prototype = this.global.EventTarget.prototype;
		this.listenerMethods = {
			add: Object_getOwnPropertyDescriptor(
				EventTarget_prototype,
				"addEventListener"
			).value,
			remove: Object_getOwnPropertyDescriptor(
				EventTarget_prototype,
				"removeEventListener"
			).value,
		};

		this.hooked = true;
		this.patcher.closeIntercept();
	}

	/**
	 * `addEventListener` / `removeEventListener` as the page sees them *after*
	 * hooking - `shared/event.ts`'s interceptors, not the natives.
	 *
	 * For a listener scramjet registers on the page's behalf, like the one
	 * behind a faked `on*` handler (see `EventHandlerSlot`). Going through the
	 * interceptor is the point: that is what hands it the same stand-in event
	 * the page's own listeners get. Captured once in `hook`, because reading it
	 * off `EventTarget.prototype` at the time would find whatever the page has
	 * put there since.
	 */
	listenerMethods: { add: AnyFunction; remove: AnyFunction } | null = null;

	/**
	 * Dispatch `event` at `target` on the platform's behalf.
	 *
	 * For an event the browser would have fired but cannot, because scramjet
	 * fakes the object that fires it - a WebSocket's `open`, `message`,
	 * `close` and `error`. Anything dispatched from script reads back
	 * `isTrusted === false`, and `isTrusted` is [LegacyUnforgeable], so the
	 * event is marked in `box.trustedEvents` instead and `shared/event.ts`
	 * answers `true` for it on the stand-in its listeners get.
	 *
	 * Through the saved native rather than `target.dispatchEvent`: that is a
	 * prototype lookup the page can redirect, and it would then be handed every
	 * event scramjet fires.
	 */
	dispatchEvent(target: EventTarget, event: Event): boolean {
		this.box.trustedEvents.add(event);

		return Reflect_apply(
			this.natives("EventTarget").dispatchEvent.value,
			target,
			[event]
		);
	}

	get url(): _URL {
		return new _URL(this.unrewriteUrl(this.global.location.href));
	}

	set url(url: _URL | string) {
		url = String(url);

		Tap.dispatch(
			this.hooks.lifecycle.navigate,
			{
				type: "location",
			},
			{
				url,
			}
		);

		this.global.location.href = this.rewriteUrl(url, {
			navigateType: "location",
		});
	}

	/**
	 * https://html.spec.whatwg.org/multipage/urls-and-fetching.html#document-base-url -
	 * the first base element with an href, in tree order, that sets
	 * `document`'s base URL.
	 */
	baseElement(document: Document): Element | null {
		return new this.native.Document(document).querySelector("base[href]");
	}

	/**
	 * https://html.spec.whatwg.org/multipage/urls-and-fetching.html#fallback-base-url
	 *
	 * The document's URL - except for an about:blank or srcdoc document, which
	 * has no URL worth resolving against and takes its creator's base URL
	 * instead. So `#x` in a frame the page made with `createElement` is the
	 * *parent's* URL with that fragment, as it is natively.
	 *
	 * The spec keeps a copy of an about:blank document's creator's base URL
	 * from when it was created; this reads it now, which only differs once the
	 * creator has changed its own base since.
	 */
	fallbackBaseUrl(): _URL {
		const url = this.url;
		if (this.creator && isAboutBlankOrSrcdoc(url))
			return this.creator.meta.base;

		return url;
	}

	/**
	 * {@link originKey} for a comparison with a site's origin: the origin, or
	 * null for an opaque one.
	 *
	 * That null is a definite answer, not a missing one. The document has an
	 * origin; it is just not equal to any site's. A security comparison must
	 * therefore *reject* on it rather than fall through. Two documents are
	 * compared by their {@link originKey}s, since they can share an opaque one.
	 */
	get siteOrigin(): string | null {
		const origin = serializeOriginKey(this.originKey);

		return origin === "null" ? null : origin;
	}

	/**
	 * {@link originKey} as what per-site state is keyed on: storage areas,
	 * database and cache names, channel names.
	 *
	 * An opaque origin's is unique to it, not a shared "null", which would join
	 * namespaces that have nothing to do with each other. It does not survive a
	 * reload, and neither does the origin.
	 */
	get scopeOrigin(): string {
		return this.originKey;
	}

	/** The {@link originKey} of an opaque origin that is this document's own. */
	private readonly opaqueScope = `about-opaque://${Math_random()}`;

	get scopeUrl(): _URL {
		return new _URL(this.scopeOrigin);
	}

	/**
	 * The origin of the document that created this one, or null if there is
	 * none to ask.
	 *
	 * Read once, in the constructor, and never again. A document's origin is
	 * fixed when the document is created; the references that lead back to its
	 * creator are not. `opener` is a settable attribute, so a page that can
	 * reach a window could otherwise hand it another site's origin, and either
	 * relationship can be navigated out from under us afterwards. Deriving the
	 * answer at read time would therefore be both forgeable and
	 * time-dependent.
	 *
	 * Here it is neither: every path that installs a client - `hookSubcontext`
	 * from the window-open steps, or from the `contentWindow` trap - runs
	 * before the new window's reference has been handed back to the page and
	 * before a single script in the new document has run.
	 *
	 * https://html.spec.whatwg.org/multipage/document-sequences.html#creating-a-new-browsing-context
	 */
	private captureCreator(): ScramjetClient | null {
		// a worker has neither relationship, and its URL is never about:blank
		if (!iswindow) return null;

		try {
			const global = this.global as unknown as Window;
			// a child frame's creator is its parent's document, a popup's is
			// its opener's - and a top-level document being its own parent is
			// exactly what tells the two apart
			const creator =
				global.parent !== global ? global.parent : (global.opener as Window);
			if (!creator || creator === global) return null;

			const creatorClient = this.box.globals.get(creator as Self);
			if (!creatorClient || creatorClient === this) return null;

			// the creator's own creator origin was captured when *it* was
			// constructed, so a chain of about:blank documents resolves in one
			// step rather than a walk
			return creatorClient;
		} catch {
			// reading `parent` or `opener` threw, so the creator is cross-origin
			// to the *proxy* itself and is outside the sandbox
			return null;
		}
	}

	/**
	 * Whether the frame this document was loaded into, or the document's own
	 * policy, sandboxes it without `allow-same-origin`, which gives the document
	 * an opaque origin whatever its URL says.
	 *
	 * The rewrite rule strips the real attribute - a sandboxed frame cannot run
	 * the proxy - so the browser never gives the document the origin it is
	 * owed, and the page's value has to be read back off the mirror. Read once,
	 * like the creator: the flags are fixed when the document is created.
	 *
	 * https://html.spec.whatwg.org/multipage/browsers.html#sandboxed-origin-browsing-context-flag
	 */
	private captureSandboxedOrigin(): boolean {
		if (!iswindow) return false;

		// https://html.spec.whatwg.org/multipage/browsers.html#determining-the-creation-sandboxing-flags
		// the parent document's active flags are inherited whatever the frame's
		// own attribute says, and an `allow-same-origin` on it cannot lift them
		const parent = this.parentFrame();
		if (typeof parent === "object" && parent.sandboxedOrigin) return true;
		if (policySandboxesOrigin(this.initHeaders?.get("content-security-policy")))
			return true;

		try {
			const frame = new this.native.window(this.global).frameElement;
			if (!frame) return false;

			const sandbox = this.attributes.get(frame, "sandbox");

			return sandbox !== null && sandboxesOrigin(sandbox);
		} catch {
			return false;
		}
	}

	/**
	 * This document's origin: the serialized origin for a tuple origin, or for
	 * an opaque one a key unique to it - shared only with the documents that
	 * inherit it. {@link siteOrigin} and {@link scopeOrigin} are derived from
	 * this; the URL rewriters go by the document's URL instead.
	 *
	 * Compare these for equality, and never show one to a page;
	 * {@link serializeOriginKey} is what `self.origin` says.
	 *
	 * A sandboxed frame, a `data:` document, and an about:blank with no creator
	 * scramjet knows each get an origin equal to nothing but itself, not a
	 * shared "null" that would match every other opaque document.
	 *
	 * https://html.spec.whatwg.org/multipage/browsers.html#concept-origin
	 */
	get originKey(): string {
		return this.sandboxedOrigin ? this.opaqueScope : this.unsandboxedOriginKey;
	}

	/** {@link originKey} as it would be without the document's own sandbox. */
	get unsandboxedOriginKey(): string {
		const url = this.url;
		// `url.origin` is "null" for these; fragments preserve the inherited one
		if (isAboutBlankOrSrcdoc(url)) {
			return this.creatorOriginKey ?? this.opaqueScope;
		}

		const origin = url.origin;

		return origin === "null" ? this.opaqueScope : origin;
	}

	/** Whether the origin is opaque only because the creator's is not known. */
	private get originUnknown(): boolean {
		return (
			!this.sandboxedOrigin &&
			this.creatorOriginUnknown &&
			isAboutBlankOrSrcdoc(this.url)
		);
	}

	/**
	 * Throw the SecurityError a browser does for an API that a document with an
	 * opaque origin may not use.
	 *
	 * Not for one with an unknown creator - the embedder's own page, or another
	 * proxy's frame. In a browser that document has its creator's origin and
	 * working storage, so state of its own is closer than an exception.
	 */
	refuseOpaqueOrigin(site: NativeErrorSite, detail: string): void {
		if (this.siteOrigin !== null || this.originUnknown) return;

		throw this.errors.domException("SecurityError", { ...site, detail });
	}

	// how an interceptor replaces a page's member. These run when one is
	// installed; a call to the member goes straight to the `Patcher`

	/** Wrap a method or constructor, named from this client's global. */
	Proxy<T extends string>(name: T | readonly T[], handler: Proxy<T>): void {
		this.patcher.Proxy(name, handler);
	}

	/** Wrap the method or constructor `prop` reached from `target`. */
	RawProxy(target: any, prop: string, handler: Proxy<any>, debugname?: string) {
		this.patcher.RawProxy(target, prop, handler, debugname);
	}

	/** Wrap an attribute, named from this client's global. */
	Trap<T extends string>(name: T | readonly T[], descriptor: Trap<T>): void {
		this.patcher.Trap(name, descriptor);
	}

	/** Wrap the attribute `prop` reached from `target`. */
	RawTrap(
		target: any,
		prop: string,
		descriptor: Trap<any>,
		debugname?: string
	) {
		this.patcher.RawTrap(target, prop, descriptor, debugname);
	}

	/** Install scramjet's own implementation of an interface's members. */
	Intercept(handler: any): void {
		this.patcher.intercept(handler);
	}

	rewriteUrl(url: string | URL, options?: RewriteUrlOptions): string {
		return rewriteUrl(url, this.context, this.meta, options);
	}

	/** what {@link rewriteEvaluated} has rewritten, by all it depends on */
	private evaluated = new _Map<string, string>();
	private evaluatedSize = 0;

	/**
	 * The rewrite of a string this realm is about to evaluate itself: `eval`,
	 * `Function`, a timer's string. Pages evaluate the same few over and over.
	 *
	 * Only for those. A rewritten script carries the ID it registers its realm
	 * under, so one that may run in another realm - a script element's text,
	 * an event handler attribute - needs a rewrite of its own.
	 */
	rewriteEvaluated(js: string, source: string): string {
		const { meta } = this;
		const key =
			source +
			"\0" +
			meta.base.href +
			"\0" +
			(meta.initiatorOrigin ?? meta.origin.origin) +
			"\0" +
			js;
		let rewritten = this.evaluated.get(key);
		if (rewritten === undefined) {
			rewritten = rewriteJs(
				js,
				source,
				this.context,
				meta,
				false,
				this
			) as string;
			const size = key.length + rewritten.length;
			// a failed rewrite can come back as the source itself, and may not
			// fail the next time
			if (rewritten !== js && size <= EVALUATED_ENTRY_MAX) {
				if (this.evaluatedSize + size > EVALUATED_TOTAL_MAX) {
					this.evaluated.clear();
					this.evaluatedSize = 0;
				}
				this.evaluatedSize += size;
				this.evaluated.set(key, rewritten);
			}
		}

		return rewritten;
	}

	/** recent {@link unrewriteUrl} answers: a pure function of the URL */
	private unrewritten = new _Map<string, string>();

	unrewriteUrl(url: string | URL): string {
		url = String(url);
		// not worth holding on to: a data URL can be megabytes
		if (url.length > UNREWRITTEN_URL_MAX)
			return unrewriteUrl(url, this.context);
		let site = this.unrewritten.get(url);
		if (site === undefined) {
			site = unrewriteUrl(url, this.context);
			if (this.unrewritten.size >= 256) this.unrewritten.clear();
			this.unrewritten.set(url, site);
		}

		return site;
	}

	/**
	 * This window's parent, as far as scramjet can see it: `"top"` for a
	 * top-level window, `"unreachable"` for a parent in another origin (an
	 * opaque sandboxed frame's), `"foreign"` for one scramjet does not control
	 * - the embedder - and otherwise the parent's client.
	 */
	parentFrame(): ScramjetClient | "top" | "unreachable" | "foreign" {
		try {
			// `window.parent` is replaceable, so the page's may be anything
			const parent = new this.native.window(this.global).parent.window;
			if (parent === this.global.window) return "top";

			return parent[SCRAMJETCLIENT] ?? "foreign";
		} catch {
			return "unreachable";
		}
	}

	/** The topmost scramjet-controlled window this one is inside, or itself. */
	topmostClient(): ScramjetClient {
		// eslint-disable-next-line @typescript-eslint/no-this-alias
		let current: ScramjetClient = this;
		for (;;) {
			const parent = current.parentFrame();
			if (typeof parent !== "object") return current;
			current = parent;
		}
	}

	/**
	 * Whether this window is the emulated top-level: the site's top document,
	 * really a frame in an embedder scramjet does not control - a
	 * `ScramjetFrame`, or a tab in the browser UI.
	 */
	get isEmulatedTop(): boolean {
		if (!iswindow) return false;
		const parent = this.parentFrame();

		return parent === "foreign" || parent === "unreachable";
	}

	/**
	 * The real name of this window, which a target has to say to reach it -
	 * one scramjet makes up when it has none. The page never sees that one
	 * (see `dom/name.ts`), and the page's own name replaces it when it sets one.
	 */
	frameName(): string {
		const nWin = new this.native.window(this.global);
		if (!nWin.name) nWin.name = generatedFrameName();

		return nWin.name;
	}

	flagEnabled(flag: BooleanFlag): boolean {
		return flagEnabled(flag, this.context);
	}

	get config(): ScramjetConfig {
		return this.context.config;
	}

	// The client whose realm created `obj`.
	// note: this is based on a heuristic that can be fooled, i don't know of a 100% reliable way to do this
	relevantClient(obj: any): ScramjetClient {
		let current = obj;

		// bounded: a page can build an arbitrarily long prototype chain
		for (let i = 0; i < 64; i++) {
			if (current === null || current === undefined) break;

			const next = Object_getPrototypeOf(current);
			if (next === null) return this.box.objectPrototypes.get(current) ?? this;

			current = next;
		}

		return this;
	}

	// generate a promise in the same realm as the relevant object
	relevantPromise<T>(
		relevantObject: any,
		callback: () => Promise<T>
	): Promise<T> {
		const RelevantPromise = this.relevantClient(relevantObject).natives(
			"window"
		)!.Promise.value as PromiseConstructor;

		return new RelevantPromise<T>((resolve, reject) => {
			Promise_then(callback(), resolve, reject);
		});
	}
}
