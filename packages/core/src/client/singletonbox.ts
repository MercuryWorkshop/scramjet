import { IncrementalHtmlRewriter } from "@/shared";
import { ScramjetClient } from "./client";
import { SourceMaps } from "./shared/sourcemaps";
import { ScriptRealm } from "./shared/incumbency";
import type { CallSite } from "@/shared/incumbency";
import type { NullArray } from "@/shared/htmlparser/safe";
import {
	Object_getOwnPropertyDescriptor,
	_WeakMap,
	_Map,
	_Set,
	_WeakSet,
	Array_includes,
	Object_create,
	Function_hasInstance,
} from "@/shared/snapshot";
import { FakeWebSocketState } from "./shared/requests/WebSocket";
import { FakeWebSocketStreamState } from "./shared/requests/WebSocketStream";
import type { CspState } from "./csp";
import type { AnyFunction } from "@/types";

/** Whether a value is an instance of an interface, from any realm. */
export type BrandCheck = (value: unknown) => boolean;

export class SingletonBox {
	clients: ScramjetClient[] = [];
	/**
	 * Every client by its id, which is how a posted message names its sender -
	 * see `shared/postmessage.ts` and `MessageEvent.source` in `shared/event.ts`.
	 */
	clientIds: _Map<string, ScramjetClient> = new _Map();
	cspStates: _WeakMap<ScramjetClient, CspState> = new _WeakMap();
	globals: _Map<Self, ScramjetClient> = new _Map();
	documents: _Map<Document, ScramjetClient> = new _Map();
	histories: _Map<History, ScramjetClient> = new _Map();
	/**
	 * The proxy URL each site URL has had in a document's history. A link
	 * written on the entry URL (`/catalog#reviews`, parsed while there) is
	 * built on the entry's proxy URL; pushing away and back has to land on
	 * that same proxy URL, or following the link is no longer a fragment
	 * navigation and the document reloads.
	 */
	historyUrls: _WeakMap<ScramjetClient, _Map<string, string>> = new _WeakMap();
	objectPrototypes: _Map<object, ScramjetClient> = new _Map();
	locations: _Map<Location, ScramjetClient> = new _Map();
	functions: _Map<typeof Function, ScramjetClient> = new _Map();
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

	/** The constructors {@link brand} checks against, one for each realm. */
	private brands: _Map<string, AnyFunction[]> = new _Map();
	/**
	 * The interfaces without an `on…` handler that `shared/event.ts` wraps.
	 * Looking makes the browser build the interface, and it has seven hundred,
	 * so later realms skip these.
	 */
	withoutHandlers: _Set<string> = new _Set();

	sourcemaps: SourceMaps = {};

	/** keyed by the private ID a rewritten script registers itself under */
	scriptrealms: Record<string, ScriptRealm> = {};

	/** `pst` mode's index into {@link scriptrealms}: script source hash -> registration ID */
	// prototype-less: a deferred hash is written after the page has run, and
	// must not reach a setter it put on `Object.prototype`
	scripthashes: Record<string, string> = Object_create(null);

	/**
	 * `pst` registrations not in {@link scripthashes} yet, by script name. A
	 * script's hash is a digest of its whole source, so it is only taken when
	 * a lookup meets a frame from a script of the same name.
	 */
	scriptpending: Record<string, NullArray<[CallSite, string]>> =
		Object_create(null);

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
	 * the page's on the stack.
	 */
	incumbent: Self | null = null;

	/**
	 * The backup incumbent settings object stack, innermost last. Shared for
	 * the same reason {@link incumbent} is.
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
		this.clients.push(client);
		this.globals.set(global, client);
		this.documents.set(global.document, client);
		this.locations.set(global.location, client);
		this.histories.set(global.history, client);
		this.functions.set(global.Function, client);
		this.objectPrototypes.set(global.Object.prototype, client);
		client.id = `client-${this.nextClientId++}`;
		this.clientIds.set(client.id, client);
	}

	/** See {@link ScramjetClient.brand}. */
	brand(client: ScramjetClient, name: string): BrandCheck | undefined {
		const ctor = this.constructorOf(client, name);
		if (!ctor) return undefined;

		const ctors = this.brands.get(name) ?? [];
		if (!Array_includes(ctors, ctor)) ctors[ctors.length] = ctor;
		this.brands.set(name, ctors);

		return (value) => isInstanceOfAny(value, ctors);
	}

	/**
	 * Whether `value` is an instance of interface `name`, from any realm. For
	 * embedders, at any time: a name nobody asked {@link brand} for is looked up
	 * in the realms as they are now, where a page may have replaced it.
	 */
	instanceof(value: unknown, name: string): boolean {
		const ctors = this.brands.get(name);
		if (ctors) return isInstanceOfAny(value, ctors);

		for (const client of this.clients) {
			try {
				const ctor = this.constructorOf(client, name);
				if (ctor && Function_hasInstance(ctor, value)) return true;
			} catch {
				// its frame shows a page of another origin by now
			}
		}

		return false;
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

function isInstanceOfAny(value: unknown, ctors: AnyFunction[]): boolean {
	// not `instanceof`, which would run a page-defined
	// `Symbol.hasInstance` - and callers use the answer to decide whether a
	// value gets rewritten
	// this is the brand check every interceptor gates on, the hottest path
	// in the client
	for (const ctor of ctors) {
		if (Function_hasInstance(ctor, value)) return true;
	}

	return false;
}
