import { serverTest } from "../testcommon.ts";

// What `import()`, `import.meta.resolve` and a static import make of a
// specifier. Every test reports from inside the page, so each harness is
// judged on its own answer, and `assertConsistent` compares the two.

const FILES: Record<string, [string, string]> = {
	"/ok.js": ["text/javascript", "export default 'ok'"],
	"/old.js": ["text/javascript", "export default 'old'"],
	"/new.js": ["text/javascript", "export default 'new'"],
	"/lib/a.js": ["text/javascript", "export default 'a'"],
	"/.foo": ["text/javascript", "export default 'dotfoo'"],
	"/data.json": ["application/json", '{"answer":42}'],
	"/style.css": ["text/css", "a { color: red }"],
	"/classic.js": [
		"text/javascript",
		"window.fromClassic = () => import(new URL('./ok.js', location.href))",
	],
	"/worker.js": [
		"text/javascript",
		`const text = (f) => { try { return f() } catch (e) { return e.name + ": " + e.message } };
postMessage([
	(await import(new URL("./ok.js", import.meta.url))).default,
	text(() => import.meta.resolve("./x.js")),
	text(() => import.meta.resolve("bare")),
])`,
	],
	"/counted.js": [
		"text/javascript",
		"import ok from '/ok.js'; self.runs = (self.runs || 0) + 1; export default ok",
	],
	"/static-export-bare.js": [
		"text/javascript",
		"export { default } from 'bare'",
	],
	"/static-export-star-bare.js": [
		"text/javascript",
		"export * from 'bare'; export default 'star'",
	],
	"/static-dotfoo.js": ["text/javascript", "import '.foo'; export default 1"],
	"/static-data.js": [
		"text/javascript",
		"export { default } from 'data:text/javascript,export default 7'",
	],
	"/static-mapped.js": [
		"text/javascript",
		"import a from 'bare'; import b from '/old.js'; import c from 'pre/a.js'; export default [a, b, c].join()",
	],
};

const MAP = {
	imports: {
		bare: "/ok.js?mapped",
		"/old.js": "/new.js",
		"pre/": "/lib/",
		nothing: null,
		"/blocked.js": null,
	},
	scopes: { "/": { scoped: "/lib/a.js" } },
};

const page = (name: string, js: string, map: object | null = MAP) =>
	serverTest({
		name: `module-${name}`,
		start: async (server) => {
			server.on("request", (req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				if (path === "/") {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(`<!doctype html>
${map ? `<script type="importmap">${JSON.stringify(map)}</script>` : ""}
<script src="/classic.js"></script>
<script type="module">
// "<value>", "rejected <error>", or "threw <error>" when the caller got it
const outcome = async (f) => {
	let promise;
	try { promise = f() } catch (e) { return "threw " + e.name + ": " + e.message }
	try {
		const value = await promise;
		return typeof value === "object" ? value.default : value;
	} catch (e) { return "rejected " + e.name + ": " + e.message }
};
const check = async (label, f, expected) => {
	const got = await outcome(f);
	assertConsistent(label, String(got));
	assertEqual(got, expected, label);
};
const bareRefusal = (s) => "Failed to resolve module specifier '" + s + "'";
runTest(async () => {
${js}
}, true);
</script>`);
				} else if (FILES[path]) {
					res.writeHead(200, { "Content-Type": FILES[path][0] });
					res.end(FILES[path][1]);
				} else {
					res.writeHead(404);
					res.end();
				}
			});
		},
	});

const RELATIVE =
	'Relative references must start with either "/", "./", or "../".';

export default [
	page(
		"import-url-object",
		`await check("module", () => import(new URL("./ok.js", import.meta.url)), "ok");
await check("classic", () => window.fromClassic(), "ok");`
	),
	page(
		"import-url-object-no-map",
		'await check("module", () => import(new URL("./ok.js", import.meta.url)), "ok");',
		null
	),
	page(
		"import-trusted-script-url",
		`const policy = trustedTypes.createPolicy("p", { createScriptURL: (s) => s });
await check("url", () => import(policy.createScriptURL("/ok.js")), "ok");
await check("mapped", () => import(policy.createScriptURL("/old.js")), "new");`
	),
	page(
		"import-converts-to-string",
		`let calls = 0;
await check("toString", () => import({ toString() { calls++; return "/ok.js" }, valueOf: () => "/nope.js" }), "ok");
assertEqual(calls, 1, "converted once");
await check("null", () => import(null), "rejected TypeError: " + bareRefusal("null"));
await check("undefined", () => import(undefined), "rejected TypeError: " + bareRefusal("undefined"));`
	),
	page(
		"import-conversion-rejects",
		`await check("throws", () => import({ toString() { throw new RangeError("mine") } }), "rejected RangeError: mine");
await check("symbol", () => import(Symbol("s")), "rejected TypeError: Cannot convert a Symbol value to a string");
await check("bad url", () => import("https://%"), "rejected TypeError: " + bareRefusal("https://%"));
await check("dot", () => import(".foo"), "rejected TypeError: " + bareRefusal(".foo"));`
	),
	page(
		"import-with-json-and-css",
		`await check("json", async () => (await import("/data.json", { with: { type: "json" } })).default.answer, 42);
await check("css", async () => (await import("/style.css", { with: { type: "css" } })).default.cssRules.length, 1);`
	),
	page(
		"import-options-invalid",
		`const no = "rejected TypeError: ";
await check("null", () => import("/ok.js", null), no + "The second argument to import() must be an object");
await check("with", () => import("/ok.js", { with: null }), no + "The 'with' option must be an object");
await check("value", () => import("/ok.js", { with: { type: 1 } }), no + "Import attribute value must be a string");
await check("key", () => import("/ok.js", { with: { foo: "x" } }), no + 'Invalid attribute key "foo".');
await check("type", () => import("/ok.js", { with: { type: "zzz" } }), no + '"zzz" is not a valid module type.');
await check("undefined", () => import("/ok.js", undefined), "ok");
await check("empty", () => import("/ok.js", {}), "ok");`
	),
	page(
		"import-order",
		`const no = "rejected TypeError: ";
const log = [];
const bad = { toString() { throw new RangeError("mine") } };
await check("string before options", () => import(bad, 1), "rejected RangeError: mine");
await check("options before resolution", () => import("unknown", 1), no + "The second argument to import() must be an object");
await check("getter before resolution", () => import("unknown", { get with() { throw new RangeError("g") } }), "rejected RangeError: g");
await check("key before resolution", () => import("unknown", { with: { foo: "x" } }), no + 'Invalid attribute key "foo".');
await check("resolution before type", () => import("unknown", { with: { type: "zzz" } }), no + bareRefusal("unknown"));
await check("blocked", () => import("/blocked.js", 1), no + "The second argument to import() must be an object");
await outcome(() => import(
	{ toString() { log.push("specifier"); return "/data.json" } },
	{ get with() { log.push("with"); return { get type() { log.push("type"); return "json" } } } }
));
assertConsistent("log", log.join());
assertEqual(log.join(), "specifier,with,type", "each read once, in order");`
	),
	page(
		"resolve-import-map",
		`const at = (path) => location.origin + path;
const r = (s) => () => import.meta.resolve(s);
await check("url", r("/old.js"), at("/new.js"));
await check("absolute", r(at("/old.js")), at("/new.js"));
await check("bare", r("bare"), at("/ok.js?mapped"));
await check("prefix", r("pre/a.js"), at("/lib/a.js"));
await check("scope", r("scoped"), at("/lib/a.js"));
await check("unmapped", r("./x.js"), at("/x.js"));
await check("other scheme", r("node:fs"), "node:fs");`
	),
	page(
		"resolve-refuses",
		`const text = "threw TypeError: Failed to resolve module specifier ";
const url = location.origin + "/blocked.js";
await check("bare", () => import.meta.resolve("unknown"), text + 'unknown: ${RELATIVE}');
await check("dot", () => import.meta.resolve(".foo"), text + '.foo: ${RELATIVE}');
await check("none", () => import.meta.resolve(), text + 'undefined: ${RELATIVE}');
await check("bad url", () => import.meta.resolve("https://%"), text + 'https://%: ${RELATIVE}');
await check("null entry", () => import.meta.resolve("nothing"), text + 'nothing: Import Map: "nothing" matches with "nothing" but is blocked by a null value');
await check("null url", () => import.meta.resolve("/blocked.js"), text + '/blocked.js: Import Map: "' + url + '" matches with "' + url + '" but is blocked by a null value');
await check("backtrack", () => import.meta.resolve("pre/../../x.js"), text + 'pre/../../x.js: Import Map: "pre/../../x.js" matches with "pre/" but is blocked due to backtracking');`
	),
	page(
		"resolve-converts-to-string",
		`await check("URL", () => import.meta.resolve(new URL("./x.js", import.meta.url)), location.origin + "/x.js");
await check("throws", () => import.meta.resolve({ toString() { throw new RangeError("mine") } }), "threw RangeError: mine");
await check("symbol", () => import.meta.resolve(Symbol()), "threw TypeError: Cannot convert a Symbol value to a string");
const { resolve } = import.meta;
await check("detached", () => resolve("./x.js"), location.origin + "/x.js");
await check("shape", () => [resolve.name, resolve.length, "prototype" in resolve].join(), "resolve,1,false");`
	),
	page(
		"resolve-is-what-import-loads",
		`for (const s of ["bare", "/old.js", "pre/a.js"]) {
	const a = await import(s), b = await import(import.meta.resolve(s));
	await check(s, () => a.default + "," + b.default, a.default + "," + a.default);
}
await check("static", () => import("/static-mapped.js"), "ok,new,a");`
	),
	page(
		"worker-import-and-resolve",
		`const got = await new Promise((resolve, reject) => {
	const w = new Worker("/worker.js", { type: "module" });
	w.onmessage = (e) => resolve(e.data);
	w.onerror = (e) => reject(new Error("worker error"));
});
await check("worker", () => got.join("|"), "ok|" + location.origin + "/x.js|TypeError: Failed to resolve module specifier bare: ${RELATIVE.replace(/"/g, '\\"')}");`
	),
	page(
		"type-after-src",
		`const script = document.createElement("script");
script.src = "/counted.js";
script.type = "module";
await new Promise((resolve) => { script.onload = resolve; document.head.append(script); });
await check("import", () => import("/counted.js"), "ok");
await check("runs", () => self.runs, 1);`
	),
	page(
		"static-export-from-bare",
		`await check("named", () => import("/static-export-bare.js"), "ok");
await check("star", () => import("/static-export-star-bare.js"), "star");`
	),
	// where a static import, which the rewriter resolves, does not agree
	page(
		"static-dot-is-bare",
		'await check("dot", async () => String(await outcome(() => import("/static-dotfoo.js"))).startsWith("rejected TypeError: Failed to resolve"), true);'
	),
	page(
		"static-data-url",
		'await check("data", () => import("/static-data.js"), 7);'
	),
];
