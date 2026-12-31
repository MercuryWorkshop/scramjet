import { IncrementalHtmlRewriter } from "@/shared";
import { ScramjetClient } from "./client";
import { iswindow } from "./entry";
import {
	decodeRewrites,
	type Rewrite,
	type SourceMap,
} from "./shared/sourcemaps";
import { nullArray, type NullArray } from "@/shared/htmlparser/safe";
import {
	Array_push,
	Object_getOwnPropertyDescriptor,
	Object_getPrototypeOf,
	_WeakMap,
	_Map,
	_Set,
	_WeakRef,
	_WeakSet,
	Object_create,
	Function_hasInstance,
} from "@/shared/snapshot";
import { FakeWebSocketState } from "./shared/requests/WebSocket";
import { FakeWebSocketStreamState } from "./shared/requests/WebSocketStream";
import type { CspState } from "./csp";
import type { AnyFunction } from "@/types";

/** Whether a value is an instance of an interface, from any realm. */
export type BrandCheck = (value: unknown) => boolean;

/** A script that ran in a client, which holds its stack frame. */
type PendingScript = { clientId: string; scriptId: string };

/**
 * What the realms of a page and its frames share. It lives as long as the page,
 * so it holds what belongs to one realm weakly: a frame's client goes when its
 * realm does, which is when the frame is gone and nothing uses an object or a
 * function of it any more.
 *
 * Every object holds the realm it was made in, a `WeakRef` too. So what the box
 * keeps is made in its own methods, which run in the page's realm.
 */
export class SingletonBox {
	/**
	 * Every client by its id, which is how a posted message names its sender -
	 * see `shared/postmessage.ts`.
	 */
	clientIds: _Map<string, _WeakRef<ScramjetClient>> = new _Map();
	/**
	 * Who posted each message a window got, for `MessageEvent.source`. The event
	 * keeps its sender's realm, as in a browser.
	 */
	messageSenders: _WeakMap<Event, ScramjetClient> = new _WeakMap();
	cspStates: _WeakMap<ScramjetClient, CspState> = new _WeakMap();
	globals: _WeakMap<Self, ScramjetClient> = new _WeakMap();
	documents: _WeakMap<Document, ScramjetClient> = new _WeakMap();
	histories: _WeakMap<History, ScramjetClient> = new _WeakMap();
	/**
	 * The proxy URL each site URL has had in a document's history. A link
	 * written on the entry URL (`/catalog#reviews`, parsed while there) is
	 * built on the entry's proxy URL; pushing away and back has to land on
	 * that same proxy URL, or following the link is no longer a fragment
	 * navigation and the document reloads.
	 */
	historyUrls: _WeakMap<ScramjetClient, _Map<string, string>> = new _WeakMap();
	objectPrototypes: _WeakMap<object, ScramjetClient> = new _WeakMap();
	locations: _WeakMap<Location, ScramjetClient> = new _WeakMap();
	functions: _WeakMap<typeof Function, ScramjetClient> = new _WeakMap();
	writeRewriters: _WeakMap<Document, IncrementalHtmlRewriter> = new _WeakMap(
		[]
	);
	taggedHeaders: _WeakSet<Headers> = new _WeakSet();
	taggedResponses: _WeakSet<Response> = new _WeakSet();
	/** Native policy option callbacks, shared across realms like the policies. */
	trustedTypeCallbacks: _WeakMap<object, Record<string, unknown>> =
		new _WeakMap();
	scopedOpfsRoots: _WeakSet<FileSystemHandle> = new _WeakSet();
	/** the origin of each EventSource's stream, which its messages come from */
	streamOrigins: _WeakMap<EventTarget, string> = new _WeakMap();
	styleDeclarations: _WeakMap<CSSStyleDeclaration, CSSStyleDeclaration> =
		new _WeakMap();
	eventcallbacks: _WeakMap<
		EventTarget,
		_Map<string, _WeakMap<object, (...args: any) => any>>
	> = new _WeakMap();

	/**
	 * The wrapper handed back in place of each element's `NamedNodeMap`, and the
	 * element each map belongs to.
	 *
	 * `attributes` is `[SameObject]`, so `el.attributes === el.attributes` has to
	 * hold and a fresh Proxy per read is a one-expression tell. The wrapper is
	 * what hides scramjet's own attributes and surfaces the ones a rewrite rule
	 * removed, which the native map knows nothing about.
	 *
	 * The owner is recorded because a `NamedNodeMap` has no back-reference to its
	 * element, and `setNamedItem` has to reach the element to rewrite what it is
	 * inserting - including on a map that is currently empty, where there is no
	 * attribute to ask.
	 *
	 * Shared rather than per-client for the same reason `styleDeclarations` is:
	 * [SameObject] is a property of the element, not of the realm reading it.
	 */
	attributeMaps: _WeakMap<NamedNodeMap, NamedNodeMap> = new _WeakMap();
	attributeOwners: _WeakMap<NamedNodeMap, Element> = new _WeakMap();
	/** The reverse of `attributeMaps`: the real map behind each wrapper. */
	attributeMapTargets: _WeakMap<NamedNodeMap, NamedNodeMap> = new _WeakMap();

	/**
	 * The page's own `Attr` for a stripped attribute it inserted as a node.
	 *
	 * A rule that strips an attribute leaves only its mirror in the document,
	 * so the node the page handed to `setAttributeNode` can never really be
	 * attached - and the page expects `ownerElement` and `getAttributeNode` to
	 * go on answering with it. It is recorded here instead, and every member
	 * that would answer with the mirror's node answers with it. Keyed by
	 * element, then by name; the reverse map is for `ownerElement`.
	 *
	 * Shared because the node and the element can be from different realms,
	 * and either one's members can be the ones asked.
	 */
	attributeStandIns: _WeakMap<Element, _Map<string, Attr>> = new _WeakMap();
	attributeStandInOwners: _WeakMap<Attr, Element> = new _WeakMap();

	/**
	 * What each `DOMStringList` wrapper scramjet hands out says - see
	 * `dom/stringlist.ts`.
	 *
	 * Shared rather than per-client because a list is reachable from every
	 * frame that can reach its owner, and `DOMStringList.prototype.item` from
	 * any of those realms has to give the same answer.
	 */
	stringListContents: _WeakMap<DOMStringList, string[]> = new _WeakMap();

	/**
	 * The native object behind each Proxy scramjet hands out in its place (an
	 * element's `attributes`, `location.ancestorOrigins`).
	 *
	 * A call `Intercept` gives back to the native - an argument list the
	 * binding rejects, so the native raises its own error - has to reach an
	 * object the native can brand check. Handed the Proxy it would say
	 * "Illegal invocation" instead of naming the bad argument.
	 */
	receiverTargets: _WeakMap<object, object> = new _WeakMap();

	/**
	 * Each element's [[CryptographicNonce]] - what the `nonce` IDL attribute
	 * answers with. Kept apart from the content attribute because the spec
	 * does: writing `el.nonce` changes only the slot, and a page reading
	 * `getAttribute("nonce")` afterwards sees the attribute it last wrote.
	 * An element with no entry has never had either written by script, and
	 * falls back to its (mirrored) content attribute.
	 */
	nonces: _WeakMap<Element, string> = new _WeakMap();

	/**
	 * A detached iframe per live one, carrying the page's `sandbox` value.
	 *
	 * The rewrite rule strips the real attribute - a sandboxed frame cannot
	 * run the proxy - so `iframe.sandbox`, a token list over that attribute,
	 * would read an empty list and write the live frame's sandbox. The
	 * stand-in's own list is handed out instead: a real `DOMTokenList`, with
	 * the engine's own `supports()`, indexing and serialization.
	 */
	sandboxStandIns: _WeakMap<Element, Element> = new _WeakMap();
	/** The iframe each stand-in's token list belongs to. */
	sandboxLists: _WeakMap<DOMTokenList, Element> = new _WeakMap();
	/**
	 * The link each handed-out `relList` belongs to. A write through one changes
	 * `rel` without going through the attribute layer, and `rel` decides
	 * whether the link's integrity is blanked (`shared/htmlRules`).
	 */
	linkRelLists: _WeakMap<DOMTokenList, Element> = new _WeakMap();

	/**
	 * The element each inline style declaration (and typed OM map) belongs to,
	 * so that a write through CSSOM can bring the element's `style` mirror up
	 * to date. Without it `el.style.color = "blue"` changes the attribute the
	 * document holds and leaves `getAttribute("style")` answering with the
	 * value before it.
	 */
	inlineStyleOwners: _WeakMap<object, Element> = new _WeakMap();

	/**
	 * The original text of every script and style element whose source scramjet
	 * rewrote, and of every character data node inside one.
	 *
	 * A script's source also lives in an attribute (the HTML rewriter writes it
	 * there, and it survives cloning and serialization), but a style's has
	 * nowhere to go, and a text node's has to be tracked per node so that the
	 * concatenation of an element's children can be rebuilt from its parts.
	 *
	 * Shared rather than per-client because a node reached from a second frame
	 * has to report the same text it does in the first.
	 */
	elementSources: _WeakMap<Element, string> = new _WeakMap();
	characterDataSources: _WeakMap<CharacterData, string> = new _WeakMap();
	/**
	 * A stylesheet text node's last source and what it was rewritten to, so
	 * that growing a `<style>` (a node per rule, or `appendData` onto one)
	 * rewrites only what was added rather than the whole sheet each time.
	 */
	styleTextRewrites: _WeakMap<CharacterData, [string, string]> = new _WeakMap();

	/**
	 * The element each `SVGAnimatedString` handed out for an `href` belongs to.
	 *
	 * `SVGAnimatedString` carries no back-reference to its element or to the
	 * attribute it reflects, and `svg.href.baseVal` has to answer with the URL
	 * the page wrote rather than the rewritten one in the document. Recorded when
	 * the element's `href` is read, which is the only way to reach the object;
	 * `href` is [SameObject], so one entry answers for every later read.
	 *
	 * Keyed this way round rather than un-rewriting whatever string turns up: an
	 * `SVGAnimatedString` is also `className` and `target`, and running a class
	 * list through the URL un-rewriter is both wrong and loud.
	 */
	svgHrefs: _WeakMap<SVGAnimatedString, Element> = new _WeakMap();

	// real events that we're wrapping in event.ts
	wrappedEvents: _WeakMap<Event, Event> = new _WeakMap();
	// the reverse: the real event behind each stand-in event.ts hands out
	standIns: _WeakMap<Event, Event> = new _WeakMap();
	// the members each stand-in answers differently from its real event, as
	// getters run on the real one. Box-wide: a stand-in one realm made reaches
	// another realm's `Event.prototype` as easily as its own
	standInViews: _WeakMap<Event, Record<string | symbol, () => any>> =
		new _WeakMap();
	// fake events that scramjet synthesized
	trustedEvents: _WeakSet<Event> = new _WeakSet();
	// the page's function behind each wrapper event.ts puts in an `on*` slot
	eventhandlers: _WeakMap<object, (...args: any) => any> = new _WeakMap();

	unproxy: _WeakMap<object, any> = new _WeakMap();

	socketmap: _WeakMap<WebSocket, FakeWebSocketState> = new _WeakMap();
	socketstreammap: _WeakMap<WebSocketStream, FakeWebSocketStreamState> =
		new _WeakMap();

	/** The prototypes {@link brand} looks for, by interface: one of each realm. */
	private brands: _Map<string, _WeakSet<object>> = new _Map();
	/**
	 * The interfaces without an `on…` handler that `shared/event.ts` wraps.
	 * Looking makes the browser build the interface, and it has seven hundred,
	 * so later realms skip these.
	 */
	withoutHandlers: _Set<string> = new _Set();

	/** By scramtag. The clients whose scripts brought a map hold it. */
	private sourcemaps: Record<string, _WeakRef<SourceMap>> = {};

	/**
	 * The ids of the clients a rewritten script ran in, latest last, by the private
	 * ID the script registers itself under. A page and its frame can run the same
	 * copy: the browser hands a cacheable script on without asking the proxy again.
	 */
	private scriptrealms: Record<string, NullArray<string>> = {};

	/** `pst` mode's index into {@link scriptrealms}: script source hash -> registration ID */
	// prototype-less: a deferred hash is written after the page has run, and
	// must not reach a setter it put on `Object.prototype`
	scripthashes: Record<string, string> = Object_create(null);

	/**
	 * `pst` registrations not in {@link scripthashes} yet, by script name. A
	 * script's hash is a digest of its whole source, so it is only taken when a
	 * lookup meets a frame from a script of the same name.
	 */
	scriptpending: Record<string, NullArray<PendingScript>> = Object_create(null);

	/**
	 * `stamp` and `lazystamp` mode's incumbent: the realm of the innermost
	 * rewritten call site on the stack.
	 *
	 * One slot for the whole client tree rather than one per realm, because a
	 * call crosses realms and the question it answers - "whose script is
	 * running" - is about the stack, not about any one global. Only the
	 * innermost call can be the answer, so `callfn` overwrites this and never
	 * puts it back: between calls it holds the realm that was last running,
	 * which is the answer for a callback the host invoked with no script of
	 * the page's on the stack. So it keeps at most one realm that is gone, until
	 * the next call.
	 */
	incumbent: Self | null = null;

	/**
	 * The backup incumbent settings object stack, innermost last. Shared for
	 * the same reason {@link incumbent} is. Empty when no callback is running, so
	 * it keeps no realm.
	 * https://html.spec.whatwg.org/multipage/webappapis.html#backup-incumbent-settings-object-stack
	 */
	backupincumbents: ScramjetClient[] = [];

	/**
	 * The members that read the incumbent, as installed - see `installBind`
	 * in `shared/incumbency.ts`.
	 */
	incumbentSinks: _WeakSet<object> = new _WeakSet();

	/**
	 * The next id {@link registerClient} hands out.
	 *
	 * A count rather than a random draw: this box is the only place an id is
	 * looked up, so unique within it is all an id has to be, and a count is
	 * that by construction. A random one is not - `Math.random` and
	 * `crypto.getRandomValues` keep their state per realm, an engine can be
	 * made to start every realm from the same seed (V8's `--random-seed`),
	 * and then every client draws the same id. A draw would also be taken out
	 * of the page's own sequence.
	 */
	private nextClientId = 0;

	constructor(public ownerclient: ScramjetClient) {}

	registerClient(client: ScramjetClient, global: Self) {
		this.globals.set(global, client);
		this.locations.set(global.location, client);
		if (iswindow) {
			this.documents.set(global.document, client);
			this.histories.set(global.history, client);
		}
		this.functions.set(global.Function, client);
		this.objectPrototypes.set(global.Object.prototype, client);
		client.id = `client-${this.nextClientId++}`;
		this.clientIds.set(client.id, new _WeakRef(client));
	}

	registerScript(client: ScramjetClient, scriptId: string) {
		const ids = (this.scriptrealms[scriptId] ??= nullArray());
		if (ids[ids.length - 1] !== client.id) Array_push(ids, client.id);
	}

	/** The client a script ran in last, of those whose realm still lives. */
	scriptClient(scriptId: string): ScramjetClient | null {
		const ids = this.scriptrealms[scriptId];
		while (ids.length) {
			const client = this.clientIds.get(ids[ids.length - 1])?.deref();
			if (client) return client;
			ids.length--;
		}

		return null;
	}

	/** Leaves a script's hash for later, and tells how many of that name wait. */
	deferScriptHash(
		client: ScramjetClient,
		name: string,
		scriptId: string
	): number {
		const pending = (this.scriptpending[name] ??= nullArray());
		Array_push(pending, { clientId: client.id, scriptId });

		return pending.length;
	}

	registerSourceMap(
		client: ScramjetClient,
		buf: string | Uint8Array,
		tag: string
	) {
		// a cached script brings the same map to every realm it runs in
		let map = this.sourcemaps[tag]?.deref();
		if (!map) {
			// a buffer is decoded now, before the code it maps has run: the page can
			// have held on to it on the way here (the rewriter's output object is an
			// ordinary one) and changed it since. A base64 string, which is what
			// most scripts carry, can't be, so it waits until it is needed
			map = { rewrites: typeof buf === "string" ? buf : decodeRewrites(buf) };
			this.sourcemaps[tag] = new _WeakRef(map);
		}
		client.sourcemaps.add(map);
	}

	/** The rewrites of the script with this scramtag, if its map is known. */
	rewritesOf(tag: string): Rewrite[] | undefined {
		const map = this.sourcemaps[tag]?.deref();
		if (!map) return undefined;
		if (typeof map.rewrites === "string") {
			map.rewrites = decodeRewrites(map.rewrites);
		}

		return map.rewrites;
	}

	/** See {@link ScramjetClient.brand}. */
	brand(client: ScramjetClient, name: string): BrandCheck | undefined {
		const prototype = this.constructorOf(client, name)?.prototype;
		if (!prototype) return undefined;

		const prototypes = this.brands.get(name) ?? new _WeakSet<object>();
		prototypes.add(prototype);
		this.brands.set(name, prototypes);

		return (value) => inheritsFromAny(value, prototypes);
	}

	/**
	 * Whether `value` is an instance of interface `name`, from any realm. For
	 * embedders, at any time: a name nobody asked {@link brand} for is looked up
	 * in the value's realm as it is now, where a page may have replaced it.
	 */
	instanceof(value: unknown, name: string): boolean {
		const prototypes = this.brands.get(name);
		if (prototypes) return inheritsFromAny(value, prototypes);

		try {
			const client = this.ownerclient.relevantClient(value);
			const ctor = this.constructorOf(client, name);

			return !!ctor && Function_hasInstance(ctor, value);
		} catch {
			// the value's frame shows a page of another origin by now
			return false;
		}
	}

	/** The native constructor `name` of the client's realm, if it has one. */
	private constructorOf(
		client: ScramjetClient,
		name: string
	): AnyFunction | undefined {
		const ctor = Object_getOwnPropertyDescriptor(client.global, name)?.value;
		if (typeof ctor !== "function") return undefined;

		return this.unproxy.get(ctor) ?? ctor;
	}
}

/**
 * `instanceof`, for the prototypes of any number of realms at once. This is the
 * brand check every interceptor gates on, the hottest path in the client.
 */
function inheritsFromAny(
	value: unknown,
	prototypes: _WeakSet<object>
): boolean {
	if (value === null) return false;
	if (typeof value !== "object" && typeof value !== "function") return false;

	let prototype = Object_getPrototypeOf(value);
	while (prototype !== null) {
		if (prototypes.has(prototype)) return true;
		prototype = Object_getPrototypeOf(prototype);
	}

	return false;
}
