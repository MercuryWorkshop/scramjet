import { playwrightTest, serverTest } from "../../testcommon.ts";

// A page can replace the two intrinsics that walk an array:
// `Array.prototype[Symbol.iterator]` and `%ArrayIteratorPrototype%.next`. Our
// loops look neither up, since `for...of` in core compiles to an indexed loop
// (core/tools/for-of-loader.mjs). So a page that replaces them sees none of our
// arrays, and can't change what an API of ours answers.
//
// Each step runs with both of them recording, then with both of them claiming
// every array is empty, and must answer the same as in bare Chrome.
//
// Array destructuring and spread still go through the page's iterator, and code
// under `core/src/shared` has some: `const [href, fragment] = splitFragment(url)`.
// The steps in `DESTRUCTURES` reach those, so only their answers are compared.
const DESTRUCTURES = new Set([
	"cookie-store",
	"attributes",
	"innerhtml",
	"style",
	"eval",
	"history",
	"xhr",
	"fetch",
	"import-map",
	"caches",
]);

const STEPS: Record<string, string> = {
	cookie: `document.cookie = "a=1; path=/"; document.cookie = "b=2; path=/"; return document.cookie;`,
	"cookie-store": `await cookieStore.set("c", "3"); const all = await cookieStore.getAll(); return all.length + all[0].name;`,
	attributes: `
		const a = document.createElement("a");
		a.setAttribute("href", "/x"); a.setAttribute("onclick", "location"); a.title = "t";
		return [a.getAttribute("href"), a.getAttributeNames().join(), a.attributes.length, Object.keys(a.attributes).join(), a.outerHTML].join("|");`,
	"iframe-allow": `const f = document.createElement("iframe"); f.allow = "camera 'self'; fullscreen"; return f.allow;`,
	innerhtml: `
		const d = document.createElement("div");
		d.innerHTML = '<a href="/y" onclick="location">z</a><img srcset="/p.png 1x">';
		return d.innerHTML + d.textContent;`,
	"script-text": `
		const s = document.createElement("script"); s.type = "text/plain"; s.append("location", ";1"); s.normalize();
		return s.text + s.childNodes.length;`,
	style: `const d = document.createElement("div"); d.style.backgroundImage = 'url("/z.png")'; return Object.keys(d.style).length > 0;`,
	eval: `return eval("typeof location.href") + new Function("a", "return a + 1")(1);`,
	tostring: `function f() { return location.href; } return f.toString();`,
	storage: `
		localStorage.setItem("k", "v"); localStorage.l = "w";
		const out = [localStorage.length, Object.keys(localStorage).sort().join(), localStorage.k].join("|");
		localStorage.clear(); return out + localStorage.length;`,
	// no fragment: a page that empties the destructuring loses it
	history: `history.pushState({}, "", "/pushed?x"); return location.pathname + location.search;`,
	xhr: `
		const x = new XMLHttpRequest(); x.open("GET", "/data"); const done = new Promise((r) => (x.onload = r)); x.send(); await done;
		return x.responseText + /x-one: 1/.test(x.getAllResponseHeaders());`,
	fetch: `
		const r = await fetch("/data", { headers: { "x-in": "1" } });
		return [await r.text(), r.headers.get("x-one"), new URL(r.url).pathname].join("|");`,
	range: `
		const d = document.createElement("div"); d.innerHTML = "<b>one</b><style>two</style>"; const r = document.createRange();
		r.selectNodeContents(d); return r.toString() + r.cloneContents().childNodes.length;`,
	"import-map": `const s = document.createElement("script"); s.type = "importmap"; s.text = '{"imports":{"a":"/a.js"}}'; return s.text;`,
	performance: `performance.mark("m"); return performance.getEntriesByName("m").length;`,
	descriptors: `return typeof Object.getOwnPropertyDescriptors(window).document.get;`,
	caches: `
		const c = await caches.open("n"); await c.put("/k", new Response("v")); const keys = await c.keys(); const names = await caches.keys();
		const out = [keys.length, new URL(keys[0].url).pathname, names.join()].join("|"); await caches.delete("n"); return out;`,
	indexeddb: `return Array.isArray(await indexedDB.databases());`,
	stack: `return typeof new Error("e").stack;`,
	"custom-element": `
		const log = []; class E extends HTMLElement { static observedAttributes = ["title"]; attributeChangedCallback(n, o, v) { log[log.length] = n + v; } }
		customElements.define("x-" + mode, E); const e = document.createElement("x-" + mode); e.setAttribute("title", "q"); return log.join();`,
};

const patched = (name: string, body: string) =>
	serverTest({
		name: `patched-iteration-${name}`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (req.url === "/data") {
					res.writeHead(200, { "Content-Type": "text/plain", "X-One": "1" });
					res.end("data");
					return;
				}
				res.writeHead(200, { "Content-Type": "text/html" });
				res.end(`<!doctype html><body><script>
const run = async (mode) => { ${body} };
const proto = Object.getPrototypeOf([][Symbol.iterator]());
const iterator = Array.prototype[Symbol.iterator];
const next = proto.next;
const apply = Reflect.apply;
const seen = [];
async function patchedRun(mode) {
	const empty = mode === "empty";
	const describe = (list) => {
		let out = "";
		for (let i = 0; i < list.length; i++) {
			let text;
			try { text = JSON.stringify(list[i]); } catch { text = typeof list[i]; }
			out += text + ",";
		}
		return out;
	};
	Array.prototype[Symbol.iterator] = function () {
		seen[seen.length] = describe(this);
		return apply(iterator, empty ? [] : this, []);
	};
	proto.next = function () {
		seen[seen.length] = "next";
		return empty ? { done: true, value: undefined } : apply(next, this, []);
	};
	try { return String(await run(mode)); }
	catch (e) { return "threw " + e; }
	finally { Array.prototype[Symbol.iterator] = iterator; proto.next = next; }
}
runTest(async () => {
	const recorded = await patchedRun("record");
	const emptied = await patchedRun("empty");
	${DESTRUCTURES.has(name) ? "" : 'assertConsistent("seen", seen.join());'}
	assertConsistent("recorded", recorded);
	assertConsistent("emptied", emptied);
}, true);
</script>`);
			});
		},
	});

// Nothing calls `ScramjetHeaders.fromNativeHeaders`, so this calls it on the
// bundle, in the harness's own page, with everything it could look up replaced.
const nativeHeaders = playwrightTest({
	name: "patched-iteration-native-headers",
	fn: async ({ page }) => {
		const got = await page.evaluate(() => {
			const { ScramjetHeaders } = (window as any).$scramjet;
			const native = new Headers([
				["Set-Cookie", "a=1"],
				["Accept-CH", "x"],
				["Accept-CH", "y"],
				["Content-Security-Policy", ""],
				["X-One", "1"],
				["Set-Cookie", "b=2"],
			]);
			const arrayIterator = Object.getPrototypeOf([][Symbol.iterator]());
			const targets: Record<string, object> = {
				Headers: Headers.prototype,
				HeadersIterator: Object.getPrototypeOf(native.entries()),
				Iterator: Object.getPrototypeOf(arrayIterator),
				ArrayIterator: arrayIterator,
				Array: Array.prototype,
				String: String.prototype,
				Function: Function.prototype,
			};
			const { defineProperty, getOwnPropertyDescriptor, ownKeys } = Reflect;
			const reached: string[] = [];
			const saved: [object, PropertyKey, PropertyDescriptor][] = [];
			for (const name in targets) {
				for (const key of ownKeys(targets[name])) {
					const old = getOwnPropertyDescriptor(targets[name], key)!;
					if (typeof old.value !== "function" || !old.configurable) continue;
					if (key !== "constructor") saved.push([targets[name], key, old]);
				}
			}
			// by index from here on: the iterators are being replaced
			for (let i = 0; i < saved.length; i++) {
				const label = String(saved[i][1]);
				defineProperty(saved[i][0], saved[i][1], {
					configurable: true,
					value: () => {
						reached[reached.length] = label;
					},
				});
			}
			let headers: unknown;
			try {
				headers = ScramjetHeaders.fromNativeHeaders(native).headers;
			} catch (e) {
				headers = `threw ${e}`;
			}
			for (let i = 0; i < saved.length; i++)
				defineProperty(saved[i][0], saved[i][1], saved[i][2]);

			return JSON.stringify({ headers, reached });
		});
		// the last of two cookies, as `set` leaves it
		const want = JSON.stringify({
			headers: {
				"accept-ch": "x, y",
				"content-security-policy": "",
				"set-cookie": "b=2",
				"x-one": "1",
			},
			reached: [],
		});
		if (got !== want) throw new Error(`${got}, not ${want}`);
	},
});

export default [
	...Object.entries(STEPS).map(([name, body]) => patched(name, body)),
	nativeHeaders,
];
