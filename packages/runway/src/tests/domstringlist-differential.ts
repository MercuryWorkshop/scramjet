import { basicTest, multiFrameTest } from "../testcommon.ts";

// `DOMStringList`'s members are intercepted for every list in a realm - so the
// one `location.ancestorOrigins` hands out can answer from its own strings -
// which puts every unrelated list (IndexedDB's `objectStoreNames`,
// `indexNames`) behind the same members. These tests run one battery over
// those lists and over the ancestorOrigins wrapper, natively and under the
// proxy, and require the two to agree on every result.
//
// The battery reports relations rather than raw values - "item(length) is
// null", "list[0] is the first entry" - so it holds for any contents and any
// length >= 1. The native run sits in the harness's frame, which gives it one
// more ancestor than the proxied run, and the relations are the same anyway.

/** Everything observable about one list, as relations to its own entries. */
const FINGERPRINT = String.raw`
function domStringListFingerprint(list) {
	const out = {};
	const r = (key, fn) => {
		try { out[key] = fn(); }
		catch (e) {
			// an index in a message is relative to the length, like every probe
			const message = String(e && e.message).replace(/\[(\d+)\]/g, (_, n) =>
				"[" + (Number(n) === len ? "len" : Number(n) === 0 ? "0" : n) + "]");
			out[key] = "throws " + (e && e.name) + ": " + message;
		}
	};
	const len = list.length;
	const entries = [];
	for (let i = 0; i < len; i++) entries.push(list[i]);
	const rel = (v) => {
		if (v === null) return "null";
		if (v === undefined) return "undefined";
		if (typeof v === "string") {
			const i = entries.indexOf(v);
			if (i === -1) return "foreign string";
			return i === 0 ? "first" : i === len - 1 ? "last" : "middle";
		}
		return typeof v + " " + String(v);
	};
	const desc = (d) => d === undefined ? "none" :
		[rel(d.value), "get:" + typeof d.get, "set:" + typeof d.set, "w:" + d.writable, "e:" + d.enumerable, "c:" + d.configurable].join(" ");
	const first = entries[0];
	// an array of the entries, in order - whatever the length
	const same = (arr) => arr.length === len && arr.every((x, i) => x === entries[i]);

	r("length is a number", () => typeof len === "number" && len >= 2);
	r("entries are strings", () => entries.every((e) => typeof e === "string"));

	// item(): every argument conversion an unsigned long goes through
	const items = {
		"0": 0, "last": len - 1, "len": len, "len+1": len + 1, "-1": -1,
		"2**32": 2 ** 32, "2**32+last": 2 ** 32 + len - 1, "last+0.5": len - 0.5,
		"NaN": NaN, "null": null, "undefined": undefined, "'abc'": "abc",
		"'0'": "0", "'0x0'": "0x0", "{}": {}, "Infinity": Infinity,
	};
	for (const k in items) r("item(" + k + ")", () => rel(list.item(items[k])));
	r("item()", () => rel(list.item()));
	r("item(0, extra)", () => rel(list.item(0, "extra")));

	// contains(): DOMString conversion and exact matching
	const needles = {
		"first": first, "last": entries[len - 1], "first+' '": first + " ",
		"upper": first.toUpperCase(), "''": "", "undefined": undefined, "null": null,
		"0": 0, "[first]": [first], "{toString}": { toString: () => first },
	};
	for (const k in needles) r("contains(" + k + ")", () => list.contains(needles[k]));
	r("contains()", () => list.contains());
	r("contains(Symbol)", () => list.contains(Symbol("s")));

	// indexed properties
	const keys = {
		"0": "0", "last": String(len - 1), "len": String(len), "-1": "-1", "-0": "-0",
		"00": "00", "+0": "+0", "' 0'": " 0", "0.0": "0.0", "1e0": "1e0",
		"2**32-2": String(2 ** 32 - 2), "2**32-1": String(2 ** 32 - 1),
	};
	for (const k in keys) {
		r("[" + k + "]", () => rel(list[keys[k]]));
		r(k + " in", () => keys[k] in list);
		r("hasOwn " + k, () => Object.prototype.hasOwnProperty.call(list, keys[k]));
		r("desc " + k, () => desc(Object.getOwnPropertyDescriptor(list, keys[k])));
	}
	r("[number 0]", () => rel(list[0]));
	r("[number last]", () => rel(list[len - 1]));
	r("desc length", () => desc(Object.getOwnPropertyDescriptor(list, "length")));
	r("has length", () => "length" in list);
	r("own length", () => Object.prototype.hasOwnProperty.call(list, "length"));

	// keys and enumeration
	const isIndices = (ks) => ks.length === len && ks.every((k, i) => k === String(i));
	r("Object.keys", () => isIndices(Object.keys(list)));
	r("getOwnPropertyNames", () => isIndices(Object.getOwnPropertyNames(list)));
	r("Reflect.ownKeys", () => isIndices(Reflect.ownKeys(list)));
	r("getOwnPropertySymbols", () => Object.getOwnPropertySymbols(list).length);
	r("for-in", () => { const ks = []; for (const k in list) ks.push(k); return ks.slice(0, len).every((k, i) => k === String(i)) ? ks.slice(len) : ks; });
	r("entries via Object.entries", () => Object.entries(list).every(([k, v], i) => k === String(i) && v === entries[i]) && Object.entries(list).length === len);
	r("Object.values", () => same(Object.values(list)));
	r("getOwnPropertyDescriptors", () => Object.keys(Object.getOwnPropertyDescriptors(list)).length === len);

	// iteration and array-likes
	r("spread", () => same([...list]));
	r("Array.from", () => same(Array.from(list)));
	r("for-of", () => { const a = []; for (const x of list) a.push(x); return same(a); });
	r("@@iterator is Array values", () => list[Symbol.iterator] === Array.prototype.values);
	r("iterator next", () => { const it = list[Symbol.iterator](); const a = it.next(); return [rel(a.value), a.done, Object.prototype.toString.call(it)]; });
	r("Array.prototype.join", () => same(Array.prototype.join.call(list, "|").split("|")));
	r("Array.prototype.indexOf", () => Array.prototype.indexOf.call(list, first));
	r("Array.prototype.slice", () => same(Array.prototype.slice.call(list)));
	r("forEach exists", () => typeof list.forEach);
	r("JSON", () => JSON.stringify(list) === JSON.stringify(Object.assign({}, entries)));
	r("JSON keys", () => Object.keys(JSON.parse(JSON.stringify(list))).length === len);

	// identity and brand
	r("typeof", () => typeof list);
	r("toString tag", () => Object.prototype.toString.call(list));
	r("String()", () => String(list));
	r("template", () => "" + list);
	r("instanceof", () => list instanceof DOMStringList);
	r("proto", () => Object.getPrototypeOf(list) === DOMStringList.prototype);
	r("constructor", () => list.constructor === DOMStringList);
	r("isPrototypeOf", () => DOMStringList.prototype.isPrototypeOf(list));
	r("Array.isArray", () => Array.isArray(list));
	r("isExtensible", () => Object.isExtensible(list));
	r("isFrozen", () => Object.isFrozen(list));
	r("isSealed", () => Object.isSealed(list));
	r("valueOf is self", () => list.valueOf() === list);
	r("toLocaleString", () => list.toLocaleString());

	// prototype members applied to the list, the way a page with a saved
	// reference calls them
	const P = DOMStringList.prototype;
	const lengthGet = Object.getOwnPropertyDescriptor(P, "length").get;
	r("P.item.call", () => rel(P.item.call(list, 0)));
	r("P.item.apply", () => rel(P.item.apply(list, [len - 1])));
	r("Reflect.apply item", () => rel(Reflect.apply(P.item, list, [len])));
	r("P.item.bind", () => rel(P.item.bind(list)(0)));
	r("P.contains.call", () => P.contains.call(list, first));
	r("length getter call", () => lengthGet.call(list) === len);
	r("Reflect.get length w/ receiver", () => Reflect.get(P, "length", list) === len);

	// bad receivers keep the native's errors
	const pageProxy = new Proxy(list, {});
	const receivers = {
		"{}": {}, "null": null, "undefined": undefined, "fake": Object.create(P),
		"page Proxy": pageProxy, "document": document, "array": ["x"],
	};
	for (const k in receivers) {
		r("item on " + k, () => rel(P.item.call(receivers[k], 0)));
		r("contains on " + k, () => P.contains.call(receivers[k], "x"));
		r("length on " + k, () => lengthGet.call(receivers[k]));
	}
	r("page Proxy length", () => pageProxy.length);
	r("page Proxy [0]", () => rel(pageProxy[0]));
	r("page Proxy item", () => rel(pageProxy.item(0)));
	r("page Proxy spread", () => same([...pageProxy]));
	r("page Proxy tag", () => Object.prototype.toString.call(pageProxy));

	// writes, deletes, definitions - expandos first, then the destructive ones
	r("expando", () => { list.expandoProp = 1; const v = [list.expandoProp, "expandoProp" in list, Object.keys(list).includes("expandoProp")]; delete list.expandoProp; return v.concat("expandoProp" in list); });
	r("symbol expando", () => { const s = Symbol("x"); list[s] = 2; const v = [list[s], Object.getOwnPropertySymbols(list).length]; delete list[s]; return v; });
	r("sloppy write [0]", () => { list[0] = "written"; return rel(list[0]); });
	r("strict write [0]", () => { "use strict"; list[0] = "written"; return rel(list[0]); });
	r("sloppy write [len]", () => { list[len] = "written"; return rel(list[len]); });
	r("strict write [len]", () => { "use strict"; list[len] = "written"; return rel(list[len]); });
	r("Reflect.set [0]", () => Reflect.set(list, "0", "written"));
	r("Reflect.set [len]", () => Reflect.set(list, String(len), "written"));
	r("write length", () => { list.length = 0; return list.length === len; });
	r("strict write length", () => { "use strict"; list.length = 0; return list.length === len; });
	r("delete [0]", () => delete list[0]);
	r("strict delete [0]", () => { "use strict"; return delete list[0]; });
	r("delete [len]", () => delete list[len]);
	r("Reflect.deleteProperty [0]", () => Reflect.deleteProperty(list, "0"));
	r("delete length", () => delete list.length);
	r("define [0]", () => { Object.defineProperty(list, "0", { value: "defined" }); return rel(list[0]); });
	r("define [len]", () => { Object.defineProperty(list, String(len), { value: "defined", configurable: true }); return rel(list[len]); });
	r("Reflect.defineProperty [len]", () => Reflect.defineProperty(list, String(len), { value: "defined", configurable: true }));
	r("define foo", () => { Object.defineProperty(list, "foo", { value: 1, configurable: true }); const v = list.foo; delete list.foo; return v; });
	r("setPrototypeOf null", () => { const ok = Reflect.setPrototypeOf(list, null); if (ok) Object.setPrototypeOf(list, DOMStringList.prototype); return ok; });
	r("after writes", () => [len === list.length, same([...list])]);
	r("seal", () => { Object.seal(list); return Object.isSealed(list); });
	r("freeze", () => { Object.freeze(list); return Object.isFrozen(list); });
	r("preventExtensions", () => { Object.preventExtensions(list); return Object.isExtensible(list); });
	r("after locks", () => [len === list.length, same([...list]), Object.isExtensible(list)]);

	// serialization
	r("structuredClone", () => structuredClone(list));

	return out;
}
`;

/** The interface itself, which the interceptors replace members of. */
const PROTOTYPE_SHAPE = String.raw`
function domStringListShape() {
	const out = {};
	const P = DOMStringList.prototype;
	out.names = Object.getOwnPropertyNames(P).sort();
	out.symbols = Object.getOwnPropertySymbols(P).map(String);
	for (const name of Reflect.ownKeys(P)) {
		const d = Object.getOwnPropertyDescriptor(P, name);
		const fn = d.value || d.get;
		out[String(name)] = {
			kind: d.get ? "accessor" : "data", set: typeof d.set,
			e: d.enumerable, c: d.configurable, w: d.writable,
			fnName: typeof fn === "function" ? fn.name : null,
			fnLength: typeof fn === "function" ? fn.length : null,
			source: typeof fn === "function" ? Function.prototype.toString.call(fn) : null,
			ownKeys: typeof fn === "function" ? Reflect.ownKeys(fn).map(String).sort() : null,
			proto: typeof fn === "function" ? Object.getPrototypeOf(fn) === Function.prototype : null,
			isConstructor: typeof fn === "function" ? (() => { try { Reflect.construct(String, [], fn); return true; } catch { return false; } })() : null,
		};
	}
	out.ctor = [DOMStringList.name, DOMStringList.length, Function.prototype.toString.call(DOMStringList)];
	try { new DOMStringList(); out.construct = "ok"; } catch (e) { out.construct = e.name + ": " + e.message; }
	try { DOMStringList(); out.call = "ok"; } catch (e) { out.call = e.name + ": " + e.message; }
	out.iteratorIsArrayValues = P[Symbol.iterator] === Array.prototype.values;
	return out;
}
`;

/**
 * Opens a database with stores and an index, and calls `use(db, tx)` inside
 * its upgrade transaction, where `indexNames` and the live store list exist.
 */
const WITH_DATABASE = String.raw`
function withDatabase(use) {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open("dsl-differential-" + Math.random().toString(36).slice(2), 1);
		let result;
		req.onupgradeneeded = () => {
			const db = req.result;
			const tx = req.transaction;
			try { result = use(db, tx); } catch (e) { reject(e); }
		};
		req.onsuccess = () => { const db = req.result; resolve([db, result]); };
		req.onerror = () => reject(req.error);
	});
}
`;

/**
 * Battery keys where the ancestorOrigins wrapper is known to differ from a
 * real list - see the `-known` test below.
 */
const KNOWN_WRAPPER_DIFFERENCES = [
	"strict write [0]",
	"strict write [len]",
	"Reflect.set [0]",
	"strict delete [0]",
	"seal",
	"freeze",
	"structuredClone",
];

/**
 * Runs the battery over `location.ancestorOrigins` in a frame two deep, each
 * frame on its own origin so that every entry is distinct, and compares either
 * the known differences or everything else.
 */
function ancestorOriginsTest(name: string, known: boolean) {
	return multiFrameTest({
		name,
		root: {
			// multiFrameTest finds a frame's server by its (non-empty) script
			js: () => "void 0;",
			subframes: [
				{
					id: "outer",
					originid: "outer",
					js: () => "void 0;",
					subframes: [
						{
							id: "leaf",
							originid: "leaf",
							js: () => `
								${FINGERPRINT}
								const fp = domStringListFingerprint(location.ancestorOrigins);
								const known = ${JSON.stringify(KNOWN_WRAPPER_DIFFERENCES)};
								for (const k in fp) {
									if (known.includes(k) !== ${known}) continue;
									assertConsistent("ancestorOrigins / " + k, JSON.stringify(fp[k]));
								}
								pass();
							`,
						},
					],
				},
			],
		},
	});
}

export default [
	basicTest({
		// the interface after the interceptors are installed
		name: "domstringlist-differential-prototype",
		js: `
			${PROTOTYPE_SHAPE}
			const shape = domStringListShape();
			for (const k in shape) assertConsistent("shape " + k, JSON.stringify(shape[k]));
		`,
	}),
	basicTest({
		// lists the proxy has nothing to say about must behave exactly natively
		name: "domstringlist-differential-indexeddb",
		autoPass: false,
		js: `
			${FINGERPRINT}
			${WITH_DATABASE}
			const report = (label, fp) => {
				for (const k in fp) assertConsistent(label + " / " + k, JSON.stringify(fp[k]));
			};
			const [db, live] = await withDatabase((db, tx) => {
				const stores = db.objectStoreNames;
				const before = stores.length;
				db.createObjectStore("beta");
				const alpha = db.createObjectStore("alpha");
				alpha.createIndex("zeta", "z");
				alpha.createIndex("eta", "e");
				db.createObjectStore("gamma");
				return {
					// a list held across a schema change
					heldBefore: before,
					heldAfter: stores.length,
					freshAfter: db.objectStoreNames.length,
					sameObject: db.objectStoreNames === db.objectStoreNames,
					txNames: [...tx.objectStoreNames],
					indexNames: [...alpha.indexNames],
					indexContains: alpha.indexNames.contains("eta"),
				};
			});
			assertConsistent("live", JSON.stringify(live));

			// concrete contents, which are the same in both runs
			assertConsistent("names", JSON.stringify([...db.objectStoreNames]));
			const tx = db.transaction(db.objectStoreNames, "readonly");
			assertConsistent("transaction from a list", JSON.stringify([...tx.objectStoreNames]));
			const store = tx.objectStore("alpha");
			assertConsistent("indexNames", JSON.stringify([...store.indexNames]));

			report("db.objectStoreNames", domStringListFingerprint(db.objectStoreNames));
			report("tx.objectStoreNames", domStringListFingerprint(tx.objectStoreNames));
			report("store.indexNames", domStringListFingerprint(store.indexNames));

			// a page that patches the interface sees its patches used
			const P = DOMStringList.prototype;
			const savedItem = P.item;
			const savedLength = Object.getOwnPropertyDescriptor(P, "length");
			const list = db.objectStoreNames;
			const patched = {};
			P.item = function (i) { return "patched " + i + " " + (this === list); };
			patched.item = list.item(0);
			Object.defineProperty(P, "length", { get() { return 42; }, configurable: true });
			patched.length = list.length;
			patched.index = list[0];
			patched.spread = [...list].length;
			P.item = savedItem;
			Object.defineProperty(P, "length", savedLength);
			patched.restored = [list.item(0), list.length];
			assertConsistent("patched interface", JSON.stringify(patched));

			// another realm's members applied to this realm's list, and back
			const frame = document.createElement("iframe");
			document.body.appendChild(frame);
			const FP = frame.contentWindow.DOMStringList.prototype;
			const fl = Object.getOwnPropertyDescriptor(FP, "length").get;
			const cross = { item: FP.item.call(list, 0), contains: FP.contains.call(list, "beta"), length: fl.call(list), instanceofOther: list instanceof frame.contentWindow.DOMStringList };
			try { FP.item.call({}, 0); } catch (e) { cross.badReceiver = e.name + ": " + e.message; }
			assertConsistent("cross realm", JSON.stringify(cross));
			frame.remove();

			db.close();
			pass();
		`,
	}),
	ancestorOriginsTest("domstringlist-differential-ancestororigins", false),
	// KNOWN FAILURE: what a Proxy cannot answer the way a platform object
	// does. Each still throws or fails where the native does; only the message
	// (written by V8 for a Proxy rather than by Blink) or, for Reflect.set, the
	// reported result differs. Nothing here is reachable on any list but the
	// one ancestorOrigins hands out.
	ancestorOriginsTest("domstringlist-differential-ancestororigins-known", true),
	basicTest({
		// the same receiver handling, for the other wrapper scramjet hands out
		name: "domstringlist-differential-namednodemap-errors",
		js: `
			const map = document.body.attributes;
			const probe = (fn) => { try { return "returns " + String(fn()); } catch (e) { return e.name + ": " + e.message; } };
			assertConsistent("getNamedItem()", probe(() => map.getNamedItem()));
			assertConsistent("item()", probe(() => map.item()));
			assertConsistent("setNamedItem(1)", probe(() => map.setNamedItem(1)));
			assertConsistent("removeNamedItem()", probe(() => map.removeNamedItem()));
		`,
	}),
];
