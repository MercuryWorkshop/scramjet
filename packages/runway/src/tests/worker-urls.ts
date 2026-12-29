import { serverTest } from "../testcommon.ts";

// Workers, and what else is loaded, from `blob:` and `data:` URLs: what the
// caller asked for has to reach the service worker as it does for an http URL.
// Every test reports from inside the page, so each harness is judged on its
// own answer, and `assertConsistent` compares the two.

const FILES: Record<string, string> = {
	"/lib.js": "export default 'lib'",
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

const page = (name: string, js: string) =>
	serverTest({
		name: `worker-url-${name}`,
		js: HELPERS + js,
		autoPass: true,
		start: async (server) => {
			server.on("request", (req, res) => {
				const file = FILES[req.url ?? ""];
				if (!file) return;
				res.writeHead(200, {
					"Content-Type": "text/javascript",
					"Access-Control-Allow-Origin": "*",
				});
				res.end(file);
			});
		},
	});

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
];
