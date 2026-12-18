import { serverTest } from "../../testcommon.ts";

// The markup fast path, lazy native tables and lazy sourcemaps (#157) run
// after the page has, so none of them may use anything the page can reach:
// array setters and iterators, typed array methods, RegExp's legacy statics,
// or an argument it converts twice. Each compares scramjet with bare Chrome.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
	"base64"
);

const page = (name: string, body: string, files: Record<string, string> = {}) =>
	serverTest({
		name,
		start: async (server) => {
			server.on("request", (req, res) => {
				const url = req.url!.split("?")[0];
				if (url === "/pixel.png") {
					res.writeHead(200, { "Content-Type": "image/png" });
					res.end(PNG);
					return;
				}
				if (url in files) {
					res.writeHead(200, { "Content-Type": "text/javascript" });
					res.end(files[url]);
					return;
				}
				res.writeHead(200, { "Content-Type": "text/html" });
				res.end(`<!doctype html><body>${body}`);
			});
		},
	});

// how an <img> inside `root` fares: "load" through the proxy, "error" if its
// URL went to the browser unrewritten (it resolves against the harness)
const imgFate = `function imgFate(root) {
	const img = root.querySelector("img");
	if (!img) return Promise.resolve("no-img");
	return new Promise((r) => {
		img.addEventListener("load", () => r("load"));
		img.addEventListener("error", () => r("error"));
		setTimeout(() => r("timeout"), 4000);
	});
}`;

export default [
	// an Array.prototype index setter while the trigger names are first built
	page(
		"fastpath-hardening-trigger-cache-poisoned",
		`<script>
${imgFate}
const div = document.body.appendChild(document.createElement("div"));
const saved = {};
for (let k = 0; k < 64; k++) {
	Object.defineProperty(Array.prototype, k, {
		configurable: true,
		set(row) {
			let first = Array.isArray(row) && row.indexOf("srcset") !== -1;
			Object.defineProperty(this, k, {
				configurable: true, enumerable: true,
				get() { if (first) { first = false; return []; } return row; },
				set(v) { row = v; },
			});
		},
	});
}
try { div.innerHTML = "<b></b>"; } finally { for (let k = 0; k < 64; k++) delete Array.prototype[k]; }
div.innerHTML = '<img srcset="/pixel.png 1x">';
runTest(async () => { assertConsistent("img", await imgFate(div)); }, true);
</script>`
	),
	// a DOMParser type that converts to "text/html" once, XML after
	page(
		"fastpath-hardening-domparser-stateful-type",
		`<script>
${imgFate}
let calls = 0;
const type = { toString() { return ++calls === 1 ? "text/html" : "application/xml"; } };
const markup = '<!DOCTYPE r [<!ENTITY pic "&#60;img &#115;rc=\\'/pixel.png\\'/>">]><r xmlns="http://www.w3.org/1999/xhtml">&pic;</r>';
const doc = new DOMParser().parseFromString(markup, type);
const holder = document.body.appendChild(document.createElement("div"));
const img = doc.querySelector("img");
if (img) holder.appendChild(document.importNode(img, true));
runTest(async () => {
	assertConsistent("img", await imgFate(holder));
	assertConsistent("contentType", doc.contentType);
}, true);
</script>`
	),
	// reading markup leaves the serialization in RegExp.input
	page(
		"fastpath-hardening-regexp-input-after-outerhtml",
		`<a id="link" href="/account">Account</a>
<script>
/(seed)/.exec("seed");
const visible = link.outerHTML;
const input = RegExp.input;
runTest(async () => { assertConsistent("input", input); assertConsistent("visible", visible); }, true);
</script>`
	),
	// writing markup overwrites the page's last match
	page(
		"fastpath-hardening-regexp-statics-after-innerhtml",
		`<script>
const div = document.createElement("div");
/(seed)/.exec("seed");
div.innerHTML = "style";
const got = [RegExp.$1, RegExp.lastMatch, RegExp.input];
runTest(async () => { assertConsistent("statics", JSON.stringify(got)); }, true);
</script>`
	),
	// a native table first built after the page replaced the array iterator
	page(
		"fastpath-hardening-lazy-natives-iterator",
		`<script>
const node = document.createElement("div");
const original = Array.prototype[Symbol.iterator];
let seen = false;
Array.prototype[Symbol.iterator] = function () {
	if (this.length === 2 && this[0] && typeof this[0] === "object" && "constructor" in this[0]) seen = true;
	return original.call(this);
};
let out;
try { out = new XMLSerializer().serializeToString(node); } catch (e) { out = "threw " + e.message; }
finally { Array.prototype[Symbol.iterator] = original; }
runTest(async () => { assertConsistent("out", out); assertConsistent("seen", seen); }, true);
</script>`
	),
	// decoding a script's sourcemap on toString calls the page's push
	page(
		"fastpath-hardening-sourcemap-push",
		`<script>
function example() { return window.location.href; }
const saved = Array.prototype.push;
let calls = 0;
Array.prototype.push = function (...args) { calls++; return Reflect.apply(saved, this, args); };
let src;
try { src = example.toString(); } finally { Array.prototype.push = saved; }
runTest(async () => { assertConsistent("calls", calls); assertConsistent("src", src); }, true);
</script>`
	),
	// ...and the page's Uint8Array.prototype.subarray
	page(
		"fastpath-hardening-sourcemap-subarray",
		`<script>
function example() { return import("./module.js"); }
const saved = Uint8Array.prototype.subarray;
Uint8Array.prototype.subarray = function () { throw new Error("Unexpected subarray"); };
let src;
try { src = example.toString(); } catch (e) { src = "threw " + e.message; } finally { Uint8Array.prototype.subarray = saved; }
runTest(async () => { assertConsistent("src", src); }, true);
</script>`
	),
	// in an external script, which the service worker rewrites
	page(
		"fastpath-hardening-sourcemap-subarray-external",
		`<script src="/ext.js"></script>
<script>
const saved = Uint8Array.prototype.subarray;
Uint8Array.prototype.subarray = function () { throw new Error("Unexpected subarray"); };
let src;
try { src = example.toString(); } catch (e) { src = "threw " + e.message; } finally { Uint8Array.prototype.subarray = saved; }
runTest(async () => { assertConsistent("src", src); }, true);
</script>`,
		{ "/ext.js": `function example() { return import("./module.js"); }` }
	),
	// ...and with markup that does need rewriting
	page(
		"fastpath-hardening-regexp-statics-after-rewriting-innerhtml",
		`<script>
const div = document.createElement("div");
/(seed)/.exec("seed");
div.innerHTML = '<img src="/pixel.png">';
const got = [RegExp.$1, RegExp.lastMatch, RegExp.input];
runTest(async () => { assertConsistent("statics", JSON.stringify(got)); }, true);
</script>`
	),
	// a page's String.prototype.toLowerCase can't send XML down the HTML fast path
	page(
		"fastpath-hardening-domparser-xml-lowercase",
		`<script>
${imgFate}
const lower = String.prototype.toLowerCase;
String.prototype.toLowerCase = function () {
	const s = lower.call(this);
	return s === "xml" ? "html" : s;
};
let doc;
try {
	doc = new DOMParser().parseFromString(
		'<!DOCTYPE r [<!ENTITY pic "&#60;img &#115;rc=\\'/pixel.png\\'/>">]><r xmlns="http://www.w3.org/1999/xhtml">&pic;</r>',
		"text/xml"
	);
} finally {
	String.prototype.toLowerCase = lower;
}
const holder = document.body.appendChild(document.createElement("div"));
const img = doc.querySelector("img");
if (img) holder.appendChild(document.importNode(img, true));
// not compared with Chrome, whose XML parser expands the entity where
// scramjet's path drops it: that difference predates the fast path. What
// matters here is that the URL never reaches the browser unrewritten
runTest(async () => { const fate = await imgFate(holder); assert(fate !== "error", "img URL unrewritten: " + fate); }, true);
</script>`
	),
	// an eval's sourcemap buffer, caught by a page setter and zeroed before
	// the first toString
	page(
		"fastpath-hardening-sourcemap-buffer-captured",
		`<script>
let captured;
Object.defineProperty(Object.prototype, "map", {
	configurable: true,
	set(value) {
		if (ArrayBuffer.isView(value)) captured = value;
		Object.defineProperty(this, "map", { value, writable: true, configurable: true, enumerable: true });
	},
});
let f;
try { f = eval("(function f(){return location.href})"); } finally { delete Object.prototype.map; }
if (captured) captured.fill(0);
runTest(async () => { assertConsistent("src", f.toString()); }, true);
</script>`
	),
	// a Symbol type throws as a Symbol, not as an unknown enum value
	page(
		"fastpath-hardening-domparser-symbol-type",
		`<script>
function message(type) {
	try { new DOMParser().parseFromString("<p>", type); return "no throw"; } catch (e) { return e.constructor.name + ": " + e.message; }
}
runTest(async () => { assertConsistent("symbol", message(Symbol("x"))); }, true);
</script>`
	),
	// attribute names fold ASCII case only: a Kelvin sign is not a k
	page(
		"fastpath-hardening-kelvin-not-k",
		`<script>
const div = document.body.appendChild(document.createElement("div"));
div.innerHTML = '<button onclic' + String.fromCharCode(0x212a) + '=this.id=1>Test</button>';
const button = div.firstChild;
button.click();
runTest(async () => { assertConsistent("id", button.id); assertConsistent("attrs", button.getAttributeNames().map((n) => Array.from(n, (c) => c.codePointAt(0)).join(".")).join(",")); }, true);
</script>`
	),
	// a replacement length the page stretched past the end of the buffer
	page(
		"fastpath-hardening-sourcemap-length-past-end",
		`<script>
let captured, f;
Object.defineProperty(Object.prototype, "map", {
	configurable: true,
	set(v) {
		if (ArrayBuffer.isView(v)) { captured = v; v[v.length - 11] = 8; }
		Object.defineProperty(this, "map", { value: v, writable: true, configurable: true });
	},
});
try { f = eval("(function f(){return import('./x.js')})"); }
finally { delete Object.prototype.map; if (captured) captured[captured.length - 11] = 7; }
runTest(async () => { assertConsistent("src", JSON.stringify(f.toString())); }, true);
</script>`
	),
];
