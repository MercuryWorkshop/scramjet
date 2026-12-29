import http from "node:http";
import type { AddressInfo } from "node:net";
import { serverTest } from "../testcommon.ts";

// Workers, and what else is loaded, from `blob:` and `data:` URLs: what the
// caller asked for has to reach the service worker as it does for an http URL.
// Every test reports from inside the page, so each harness is judged on its
// own answer, and `assertConsistent` compares the two.

const headers = {
	"Content-Type": "text/javascript",
	"Access-Control-Allow-Origin": "*",
};

const LINES = [
	"const line = (e) => +e.stack.match(/:(\\d+):\\d+/)[1];",
	"postMessage(line(new Error()));",
	"throw new Error('line 3'); // and no line break",
].join("\n");
const RUN = "export const own = {}; self.runs = (self.runs ?? 0) + 1; ";
const FILES: Record<string, string> = {
	"/lines.js": LINES,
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
	"/lazy-chunk.js":
		"import { own } from './entry-chunk.js'; export const same = (o) => o === own",
	"/classic.js":
		"importScripts('/imported.js'); postMessage(location.href + imported)",
	"/imported.js": "self.imported = ' ' + location.href",
};

const listener =
	(page: string, other: () => string) =>
	(req: http.IncomingMessage, res: http.ServerResponse) => {
		const path = (req.url ?? "/").split("?")[0];
		const js = (body: string) => {
			res.writeHead(200, headers);
			res.end(body);
		};
		if (path === "/") {
			res.writeHead(200, { "Content-Type": "text/html" });
			res.end(page.replaceAll("%OTHER%", other()));
		} else if (path === "/lib.js") js("export default 'lib'");
		else if (path === "/deep.js") {
			js("import v from './lib.js'; export default 'deep+' + v");
		} else if (path === "/entry.js") {
			js("import v from './lib.js'; postMessage(v)");
		} else if (FILES[path]) js(FILES[path]);
		else if (path === "/redirect.js") {
			res.writeHead(302, { Location: "/entry.js" });
			res.end();
		} else if (path === "/headers.js") {
			const sent = [
				"origin",
				"referer",
				"sec-fetch-dest",
				"sec-fetch-mode",
				"sec-fetch-site",
			].map((name) => `${name}=${req.headers[name] ?? ""}`);
			js(`export default ${JSON.stringify(sent.join(" "))}`);
		} else {
			res.writeHead(404);
			res.end();
		}
	};

const page = (name: string, js: string) => {
	const html = `<!doctype html><script>
const O = location.origin, X = "%OTHER%";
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
runTest(async () => {
${js}
}, true);
</script>`;
	let other: http.Server;
	const test = serverTest({
		name: `worker-url-${name}`,
		start: async (server) => {
			const port = () => (other.address() as AddressInfo).port;
			const handle = listener(html, () => `http://127.0.0.1:${port()}`);
			other = http.createServer(handle);
			await new Promise<void>((resolve) => other.listen(0, resolve));
			server.on("request", handle);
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
		"classic",
		`for (const [label, make] of Object.entries({ blob, data, base64 })) {
	check(label, await answer(() => new Worker(make("postMessage(" + KIND + ")"))), "classic");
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
check("data", await answer(() => new Worker(asked, { type: "module" })), asked);`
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
		"imports",
		`const s = "import a from '" + O + "/lib.js'; const b = await import('" + O + "/lib.js'); postMessage(a + (a === b.default))";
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
		// a stack's line, and an uncaught error's line and file
		"error-lines",
		`for (const type of ["module", "classic"]) {
	for (const url of [O + "/lines.js", blob(${JSON.stringify(LINES)})]) {
		const worker = new Worker(url, { type });
		const stack = new Promise((resolve) => (worker.onmessage = (e) => resolve(e.data)));
		const thrown = new Promise((resolve) => (worker.onerror = (e) => {
			e.preventDefault();
			resolve([e.lineno, e.filename === url ? "same" : e.filename]);
		}));
		check(type + " " + url.slice(0, 5), (await Promise.all([stack, thrown])).join(), "2,3,same");
	}
}`
	),
	page(
		// the worker's location is the site's only in a script that was rewritten
		"classic-rewritten",
		`const url = O + "/classic.js";
check("http", await answer(() => new Worker(url)), url + " " + url);
const s = "importScripts('" + O + "/imported.js'); postMessage(location.href + imported)";
for (const make of [blob, data]) {
	const own = make(s);
	check(make.name, (await answer(() => new Worker(own))) === own + " " + own, true);
}`
	),
	page(
		"request-headers",
		`const from = (url) => "import v from '" + url + "/headers.js'; postMessage(v)";
check("blob", await answer(() => new Worker(blob(from(X)), { type: "module" })),
	"origin=" + O + " referer= sec-fetch-dest=worker sec-fetch-mode=cors sec-fetch-site=cross-site");`
	),
	page(
		// a data: worker's own requests have an opaque origin, but Chromium
		// sends its creator's with what it imports statically
		"request-headers-data",
		`const from = (url) => "import v from '" + url + "/headers.js'; postMessage(v)";
check("data", await answer(() => new Worker(data(from(X)), { type: "module" })),
	"origin=" + O + " referer= sec-fetch-dest=worker sec-fetch-mode=cors sec-fetch-site=cross-site");`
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
];
