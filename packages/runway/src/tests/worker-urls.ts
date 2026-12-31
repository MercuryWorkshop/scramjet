import http from "node:http";
import type { AddressInfo } from "node:net";
import { serverTest } from "../testcommon.ts";

// Workers, and what else is loaded, from `blob:` and `data:` URLs: what the
// caller asked for has to reach the service worker as it does for an http URL.
// Every test reports from inside the page, so each harness is judged on its
// own answer, and `assertConsistent` compares the two.

const LINES = [
	"const line = (e) => +e.stack.match(/:(\\d+):\\d+/)[1];",
	"postMessage(line(new Error()));",
	"throw new Error('line 3'); // and no line break",
].join("\n");
const RUN = "export const own = {}; self.runs = (self.runs ?? 0) + 1; ";
const FILES: Record<string, string> = {
	"/lib.js": "export default 'lib'",
	"/deep.js": "import v from './lib.js'; export default 'deep+' + v",
	"/entry.js": "import v from './lib.js'; postMessage(v)",
	"/lines.js": LINES,
	"/hashbang.js": "#!/usr/bin/env node\n" + LINES,
	"/names.js":
		"var window = self; const URL = self.URL; class Request {}; function fetch() { return 'mine' }; postMessage(fetch() + new URL('/a', 'http://b').href)",
	"/strict.js":
		"'use strict'; try { undeclared = 1; postMessage('assigned') } catch (e) { postMessage(e.name) }",
	"/source.js":
		"function f(a) { return location.href + a }\npostMessage(f.toString())",
	"/classic-lib.js": "self.lib = 'lib'",
	"/importer.js":
		"importScripts('/classic-lib.js'); postMessage(lib + ' ' + location.href)",
	"/dynamic.js": "import('./lib.js').then((m) => postMessage(m.default))",
	"/nested.js":
		"new Worker('/importer.js').onmessage = (e) => postMessage(e.data)",
	"/echo.js": "onmessage = (e) => postMessage(e.data)",
	"/slow-echo.js": "import './slow.js'; onmessage = (e) => postMessage(e.data)",
	"/slow.js": "export {}",
	// a dependency that imports the worker's own script
	"/cycle.js":
		RUN +
		"import { same } from './cycle-dep.js'; setTimeout(() => postMessage(runs + ' ' + same(own)))",
	"/cycle-dep.js":
		"import { own } from './cycle.js'; export const same = (o) => o === own",
	// what Vite makes of a worker that shares a module with its lazy chunk
	"/entry-chunk.js":
		RUN +
		"onmessage = async () => { const { same } = await import('./lazy-chunk.js'); postMessage(runs + ' ' + same(own)) }",
	"/shared-entry.js":
		"export const own = {}; onconnect = async (e) => { const port = e.ports[0]; port.postMessage((await import('./shared-entry.js')).own === own) }",
	"/lazy-chunk.js":
		"import { own } from './entry-chunk.js'; export const same = (o) => o === own",
};

const serve = (req: http.IncomingMessage, res: http.ServerResponse) => {
	const path = req.url ?? "";
	if (path === "/none.js") {
		res.writeHead(404);
		res.end();

		return;
	}
	if (path === "/dead.js") {
		req.socket.destroy();

		return;
	}
	if (path === "/redirect-classic.js") {
		res.writeHead(302, { Location: "/importer.js" });
		res.end();

		return;
	}
	if (path === "/redirect.js") {
		res.writeHead(302, { Location: "/entry.js" });
		res.end();

		return;
	}
	let file = FILES[path];
	if (path === "/headers.js") {
		const sent = [
			"origin",
			"referer",
			"sec-fetch-dest",
			"sec-fetch-mode",
			"sec-fetch-site",
		].map((name) => `${name}=${req.headers[name] ?? ""}`);
		file = `export default ${JSON.stringify(sent.join(" "))}`;
	}
	if (!file) return;
	res.writeHead(200, {
		"Content-Type": "text/javascript",
		"Access-Control-Allow-Origin": "*",
	});
	setTimeout(() => res.end(file), path === "/slow.js" ? 500 : 0);
};

const HELPERS = `
const O = location.origin;
const blob = (s, type = "text/javascript") => URL.createObjectURL(new Blob([s], { type }));
const data = (s) => "data:text/javascript," + encodeURIComponent(s);
const base64 = (s) => "data:text/javascript;base64," + btoa(s);
const answer = (make) => new Promise((resolve) => {
	const worker = make();
	(worker.port ?? worker).onmessage = (e) => resolve(e.data);
	worker.onerror = (e) => resolve("error event: " + e.message);
	setTimeout(() => resolve("no answer"), 6000);
});
const check = (label, got, expected) => {
	assertConsistent(label, String(got));
	assertEqual(got, expected, label);
};
// importScripts throws in a module worker, even with nothing to import
const KIND = "(() => { try { importScripts(); return 'classic' } catch { return 'module' } })()";
const SHARED = (value) => "onconnect = (e) => e.ports[0].postMessage(" + value + ")";
`;

const page = (name: string, js: string) => {
	let other: http.Server;
	const test = serverTest({
		name: `worker-url-${name}`,
		js: HELPERS + js,
		autoPass: true,
		start: async (server) => {
			server.on("request", serve);
			other = http.createServer(serve);
			await new Promise<void>((resolve) => other.listen(0, resolve));
			const { port } = other.address() as AddressInfo;
			server.on("request", (req, res) => {
				if (req.url === "/other") res.end(`http://127.0.0.1:${port}`);
			});
		},
	});
	const stop = test.stop;
	test.stop = async () => {
		other.closeAllConnections();
		other.close();
		await stop();
	};

	return test;
};

export default [
	page(
		"module",
		`const s = "postMessage(" + KIND + " + (import.meta.url === location.href))";
for (const [label, make] of Object.entries({ blob, data, base64 })) {
	check(label, await answer(() => new Worker(make(s), { type: "module" })), "moduletrue");
}`
	),
	page(
		"shared",
		`check("module", await answer(() => new SharedWorker(blob(SHARED(KIND)), { type: "module" })), "module");
check("classic", await answer(() => new SharedWorker(blob(SHARED(KIND)))), "classic");
const url = blob("let n = 0; " + SHARED("++n"));
await answer(() => new SharedWorker(url, { type: "module" }));
check("the same one", await answer(() => new SharedWorker(url, { type: "module" })), 2);`
	),
	page(
		"location",
		`const url = blob("postMessage([location.href, location.search, import.meta.url].join())");
check("blob", (await answer(() => new Worker(url, { type: "module" }))) === [url, "", url].join(), true);
const asked = "data:text/javascript,postMessage(1?location.href:0)";
check("data", await answer(() => new Worker(asked, { type: "module" })), asked);
check("trailing space", await answer(() => new Worker(asked + " ", { type: "module" })), asked);`
	),
	page(
		"revoked-at-once",
		`for (const type of ["module", "classic"]) {
	const url = blob("postMessage(" + KIND + ")");
	check(type, await answer(() => {
		const worker = new Worker(url, { type });
		URL.revokeObjectURL(url);
		return worker;
	}), type);
}`
	),
	page(
		// what vscode.dev's extension host does
		"dynamic-import",
		`const s = "postMessage((await import('" + O + "/lib.js')).default)";
for (const [label, make] of Object.entries({ blob, data, base64 })) {
	check(label, await answer(() => new Worker(make(s), { type: "module" })), "lib");
}`
	),
	page(
		// computed styles have the proxy's URL, but nothing after the page's
		"computed-style",
		`const png = "data:image/png;base64,AAAA", object = blob("x", "image/png");
const style = document.createElement("style");
style.textContent = "div { mask-image: url(" + png + ") }";
const div = document.createElement("div");
div.style.backgroundImage = "url(" + png + ")";
div.style.listStyleImage = "url(" + object + ")";
document.documentElement.append(style, div);
const got = getComputedStyle(div);
check("inline", atob(got.backgroundImage.slice(5, -2).split(",")[1]).length, 3);
check("stylesheet", atob(got.maskImage.slice(5, -2).split(",")[1]).length, 3);
check("blob", got.listStyleImage.slice(-38, -2) === object.slice(-36), true);`
	),
	page(
		// more than a request to the service worker can carry
		"data-over-2mb",
		`const text = await (await fetch("data:text/plain," + "x".repeat(2200000) + "?y")).text();
check("length", text.length, 2200002);
check("end", text.slice(-3), "x?y");`
	),
	page(
		"data-with-question-mark",
		`check("import", (await import("data:text/javascript,export default 1?2:3")).default, 2);
check("fetch", await (await fetch("data:text/plain,a?b=c&d#e")).text(), "a?b=c&d");
check("like ours", await (await fetch("data:text/plain,a?%24io=x")).text(), "a?$io=x");
const script = document.createElement("script");
await new Promise((resolve) => {
	script.onload = script.onerror = resolve;
	script.src = "data:text/javascript,window.ran=1?2:3  ";
	document.head.append(script);
});
check("script", window.ran, 2);`
	),
	page(
		"imports",
		`const X = await (await fetch("/other")).text();
const s = "import a from '" + O + "/lib.js'; const b = await import('" + O + "/lib.js'); postMessage(a + (a === b.default))";
for (const [label, make] of Object.entries({ blob, data, base64 })) {
	check(label, await answer(() => new Worker(make(s), { type: "module" })), "libtrue");
}
check("another origin's, which imports", await answer(() => new Worker(blob("import v from '" + X + "/deep.js'; postMessage(v)"), { type: "module" })), "deep+lib");
check("a blob", await answer(() => new Worker(blob("import v from '" + blob("export default 9") + "'; postMessage(v)"), { type: "module" })), 9);
check("shared", await answer(() => new SharedWorker(blob("import v from '" + O + "/lib.js'; " + SHARED("v")), { type: "module" })), "lib");`
	),
	page(
		"http-imports-and-redirect",
		`check("imports", await answer(() => new Worker("/entry.js", { type: "module" })), "lib");
check("redirect", await answer(() => new Worker("/redirect.js", { type: "module" })), "lib");`
	),
	page(
		"entry-imported-back",
		`check("dependency", await answer(() => new Worker("/cycle.js", { type: "module" })), "1 true");
const asked = (url) => answer(() => {
	const worker = new Worker(url, { type: "module" });
	worker.postMessage(0);
	return worker;
});
check("lazy chunk", await asked("/entry-chunk.js"), "1 true");
check("blob", await asked(blob("export const own = {}; self.runs = (self.runs ?? 0) + 1; onmessage = async () => postMessage(runs + ' ' + ((await import(import.meta.url)).own === own))")), "1 true");`
	),
	page(
		// what the worker was asked for with must not show in its URL
		"entry-imported-back-with-credentials",
		`const options = { type: "module", credentials: "include" };
check("dependency", await answer(() => new Worker("/cycle.js", options)), "1 true");
check("lazy chunk", await answer(() => {
	const worker = new Worker("/entry-chunk.js", options);
	worker.postMessage(0);
	return worker;
}), "1 true");
check("shared", await answer(() => new SharedWorker("/shared-entry.js", options)), true);`
	),
	page(
		// the worker has no handler yet when the message is sent
		"early-message",
		`for (const url of ["/echo.js", "/slow-echo.js"]) {
	check(url, await answer(() => {
		const worker = new Worker(url, { type: "module" });
		worker.postMessage("early");
		return worker;
	}), "early");
}`
	),
	page(
		// a stack's line, and an uncaught error's line and file
		"error-lines",
		`for (const [url, lines] of [
	[O + "/lines.js", "2,3"],
	[blob(${JSON.stringify(LINES)}), "2,3"],
	[O + "/hashbang.js", "3,4"],
]) {
	const worker = new Worker(url, { type: "module" });
	const stack = new Promise((resolve) => (worker.onmessage = (e) => resolve(e.data)));
	const thrown = new Promise((resolve) => (worker.onerror = (e) => {
		e.preventDefault();
		resolve([e.lineno, e.filename === url ? "same" : e.filename]);
	}));
	const both = Promise.all([stack, thrown]);
	const late = new Promise((resolve) => setTimeout(() => resolve("no answer"), 6000));
	check(lines + " " + url.slice(0, 5), String(await Promise.race([both, late])), lines + ",same");
}`
	),
	page(
		"request-headers",
		`const X = await (await fetch("/other")).text();
check("blob", await answer(() => new Worker(blob("import v from '" + X + "/headers.js'; postMessage(v)"), { type: "module" })),
	"origin=" + O + " referer= sec-fetch-dest=worker sec-fetch-mode=cors sec-fetch-site=cross-site");`
	),
	page(
		// a data: worker's own requests have an opaque origin, but Chromium
		// sends its creator's with what it imports statically
		"request-headers-data",
		`const X = await (await fetch("/other")).text();
check("data", await answer(() => new Worker(data("import v from '" + X + "/headers.js'; postMessage(v)"), { type: "module" })),
	"origin=" + O + " referer= sec-fetch-dest=worker sec-fetch-mode=cors sec-fetch-site=cross-site");`
	),
	page(
		// its top-level names and its strictness are its own
		"classic-scope",
		`check("names", await answer(() => new Worker("/names.js")), "minehttp://b/a");
check("strict", await answer(() => new Worker("/strict.js")), "ReferenceError");
check("source", await answer(() => new Worker("/source.js")), "function f(a) { return location.href + a }");`
	),
	page(
		"classic-imports",
		`const at = "lib " + O + "/importer.js";
check("importScripts", await answer(() => new Worker("/importer.js")), at);
check("redirect", await answer(() => new Worker("/redirect-classic.js")), at);
check("nested", await answer(() => new Worker("/nested.js")), at);
check("import()", await answer(() => new Worker("/dynamic.js")), "lib");
check("data, with a question mark", await answer(() => new Worker("data:text/javascript,postMessage(1?2:3)")), 2);`
	),
	page(
		"classic-errors",
		`const event = (url) => new Promise((resolve) => {
	new Worker(url).onerror = (e) => resolve(e instanceof ErrorEvent ? "ErrorEvent" : "Event");
	setTimeout(() => resolve("no event"), 6000);
});
check("404", await event("/none.js"), "Event");
check("network error", await event("/dead.js"), "Event");
for (const url of [O + "/lines.js", blob(${JSON.stringify(LINES)})]) {
	const worker = new Worker(url);
	const thrown = await new Promise((resolve) => (worker.onerror = (e) => {
		e.preventDefault();
		resolve(e.lineno + (e.filename === url ? " same" : e.filename));
	}));
	check("thrown " + url.slice(0, 5), thrown, "3 same");
}`
	),
];
