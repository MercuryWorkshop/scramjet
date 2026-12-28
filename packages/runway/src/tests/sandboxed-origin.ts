import type http from "node:http";
import { serverTest } from "../testcommon.ts";

// A document in a frame sandboxed without `allow-same-origin` has an opaque
// origin, whatever its URL: "null" to the page, no storage and no cookies.
// Under the proxy the real frame is not sandboxed, so all of it is scramjet's
// doing. Each case is run in both browsers and every answer has to be the same,
// error text included.
//
// https://html.spec.whatwg.org/multipage/browsers.html#sandboxed-origin-browsing-context-flag

const PROBE = `
	async function probe() {
		const r = {};
		const t = async (k, f) => {
			try { r[k] = String(await f()); } catch (e) { r[k] = e.name + ": " + e.message; }
		};
		const idb = (q) => new Promise((res, rej) => {
			q.onsuccess = () => { q.result?.close?.(); res("ok"); };
			q.onerror = () => rej(q.error);
		});
		await t("origin", () => self.origin);
		await t("cookie", () => typeof document.cookie);
		await t("cookie=", () => { document.cookie = "fromframe=1"; return "ok"; });
		await t("cookieStore.getAll", async () => typeof await cookieStore.getAll());
		await t("cookieStore.get", async () => typeof await cookieStore.get("nope"));
		await t("cookieStore.set", () => cookieStore.set("viastore", "1"));
		await t("cookieStore.delete", () => cookieStore.delete("viastore"));
		await t("localStorage", () => localStorage.getItem("token"));
		await t("sessionStorage", () => typeof sessionStorage);
		await t("indexedDB.open", () => idb(indexedDB.open("probe")));
		await t("indexedDB.deleteDatabase", () => { indexedDB.deleteDatabase("nope"); return "ok"; });
		await t("caches", () => typeof caches);
		await t("getDirectory", async () => typeof await navigator.storage.getDirectory());
		await t("domain", () => JSON.stringify(document.domain));
		await t("BroadcastChannel", () => {
			const c = new BroadcastChannel("n"); c.close(); return c.name;
		});
		await t("frameElement", () => String(frameElement));
		await t("referrer", () => document.referrer);
		await t("pushState", () => { history.pushState(null, "", "https://other.example/"); return "ok"; });
		return r;
	}
`;
const report = (id: string, win: string) =>
	`probe().then((r) => ${win}.postMessage({ sandboxProbe: "${id}", r }, "*"));`;

const html = (res: http.ServerResponse, body: string, headers = {}) => {
	res.writeHead(200, { "Content-Type": "text/html", ...headers });
	res.end(`<!DOCTYPE html><body>${body}</body>`);
};

// `ping` is a named event, which is a message like the others
const STREAMS = `
	const stream = (type, url) => new Promise((res) => {
		const es = new EventSource(url);
		es.addEventListener(type, (e) => { es.close(); res(e.origin); });
		es.onerror = () => { es.close(); res("error"); };
	});
	async function probe() {
		const other = "http://127.0.0.1:" + new URL(document.baseURI).port;
		return {
			same: await stream("message", "/stream"),
			cross: await stream("message", other + "/stream"),
			"same ping": await stream("ping", "/stream"),
			"cross ping": await stream("ping", other + "/stream"),
		};
	}
`;

const CSP: Record<string, string> = {
	"/csp": "sandbox allow-scripts",
	"/csp-two": "sandbox allow-scripts allow-same-origin, sandbox allow-scripts",
};

/** Serves `/probe.js`, and `/frame?id` that reports as `id`. */
const serve = async (server: http.Server) => {
	server.on("request", (req, res) => {
		if (res.headersSent) return;
		const url = new URL(req.url!, "http://localhost");
		const id = url.search.slice(1).split("&")[0];
		if (url.pathname === "/probe.js") {
			res.writeHead(200, { "Content-Type": "text/javascript" });
			res.end(PROBE);
		} else if (url.pathname === "/stream") {
			res.writeHead(200, {
				"Content-Type": "text/event-stream",
				"Access-Control-Allow-Origin": "*",
			});
			res.end("data: x\n\nevent: ping\ndata: x\n\n");
		} else if (url.pathname === "/streams") {
			html(res, `<script>${STREAMS}${report(id, "parent")}</script>`);
		} else if (url.pathname === "/frame" || url.pathname in CSP) {
			const policy = CSP[url.pathname];
			html(
				res,
				`<script src="/probe.js"></script><script>${report(id, "(opener ?? parent)")}</script>`,
				policy ? { "Content-Security-Policy": policy } : {}
			);
		} else if (url.pathname === "/nest") {
			html(
				res,
				`<iframe srcdoc='<script src="/probe.js"></script><script>${report("nested srcdoc", "parent.parent")}</script>'></iframe>
				<iframe sandbox="allow-scripts allow-same-origin" srcdoc='<script src="/probe.js"></script><script>${report("nested allow-same-origin", "parent.parent")}</script>'></iframe>`
			);
		}
	});
};

const COLLECT = `
	document.cookie = "site=1";
	localStorage.setItem("token", "secret");
	const got = {};
	const waiting = {};
	addEventListener("message", (e) => {
		if (!e.data?.sandboxProbe) return;
		got[e.data.sandboxProbe] = { messageOrigin: e.origin, ...e.data.r };
		waiting[e.data.sandboxProbe]?.();
	});
	const until = (id) => new Promise((res, rej) => {
		if (got[id]) return res();
		waiting[id] = res;
		setTimeout(() => rej(new Error("no report from " + id)), 10000);
	});
	const frame = (attrs) => {
		const f = document.createElement("iframe");
		for (const k in attrs) f.setAttribute(k, attrs[k]);
		document.body.append(f);
		return f;
	};
	const compare = async (ids) => {
		await Promise.all(ids.map(until));
		for (const id of ids)
			for (const k in got[id]) assertConsistent(id + ": " + k, got[id][k]);
	};
`;

const originTest = (name: string, js: string, scramjetOnly = false) =>
	serverTest({
		scramjetOnly,
		name: `sandboxed-origin-${name}`,
		js: COLLECT + js,
		autoPass: true,
		start: serve,
	});

export default [
	originTest(
		"url",
		`
		frame({ sandbox: "allow-scripts", src: "/frame?url" });
		await compare(["url"]);
		assertEqual(got.url.origin, "null", "the frame's origin");
		frame({ sandbox: "allow-scripts", srcdoc: "<script>try { document.domain = 'localhost' } catch (e) {" +
			"parent.postMessage({ sandboxProbe: 'domain=', r: { r: e.name + ': ' + e.message } }, '*') }</" + "script>" });
		await compare(["domain="]);
		assertEqual(localStorage.getItem("token"), "secret", "the site's storage is untouched");
		`
	),
	originTest(
		"srcdoc",
		`
		frame({
			sandbox: "allow-scripts",
			srcdoc: '<script src="/probe.js"></' + 'script><script>${report("srcdoc", "parent")}</' + 'script>',
		});
		await compare(["srcdoc"]);
		assertEqual(got.srcdoc.origin, "null", "the frame's origin");
		`
	),
	originTest(
		"nested",
		`
		frame({ sandbox: "allow-scripts", src: "/nest" });
		await compare(["nested srcdoc", "nested allow-same-origin"]);
		`
	),
	originTest(
		"allow-same-origin",
		`
		frame({ sandbox: "allow-scripts allow-SAME-origin", src: "/frame?same" });
		await compare(["same"]);
		assertEqual(got.same.localStorage, "secret", "the site's own storage");
		`
	),
	originTest(
		"csp-header",
		`
		frame({ src: "/csp?csp" });
		await compare(["csp"]);
		assertEqual(got.csp.origin, "null", "the frame's origin");
		`
	),
	originTest(
		"csp-header-popup",
		`
		const popup = open("/csp?popup");
		await compare(["popup"]);
		assertEqual(got.popup.origin, "null", "the popup's origin");
		popup.close();
		`
	),
	originTest(
		"csp-header-two-policies",
		`
		frame({ src: "/csp-two?two" });
		await compare(["two"]);
		assertEqual(got.two.origin, "null", "the frame's origin");
		`
	),
	originTest(
		"eventsource",
		`
		frame({ src: "/streams?ordinary" });
		await compare(["ordinary"]);
		assertEqual(got.ordinary.same, location.origin, "the stream's origin");
		`
	),
	originTest(
		"eventsource-sandboxed",
		`
		frame({ sandbox: "allow-scripts", src: "/streams?sandboxed" });
		await compare(["sandboxed"]);
		assertEqual(got.sandboxed.same, location.origin, "the stream's origin");
		`
	),
	originTest(
		"changed-after-load",
		`
		const f = frame({ sandbox: "allow-scripts allow-same-origin", src: "/frame?before" });
		await until("before");
		f.setAttribute("sandbox", "allow-scripts");
		assertConsistent("the loaded document keeps its origin", f.contentWindow.origin);
		f.src = "/frame?after";
		await compare(["before", "after"]);
		assertEqual(got.after.origin, "null", "the next one is sandboxed");
		`
	),
	originTest(
		// opaque without a sandbox. Only the kind of error:
		// Chrome words these differently
		"data-url",
		`
		const check = (id, win) => "<script>{ const r = {};" +
			"for (const [k, f] of [['origin', () => origin], ['localStorage', () => localStorage.length], ['cookie', () => document.cookie]])" +
			"try { r[k] = String(f()) } catch (e) { r[k] = e.name }" +
			win + ".postMessage({ sandboxProbe: '" + id + "', r }, '*') }</" + "script>";
		frame({ src: "data:text/html," + encodeURIComponent(
			check("data", "parent")
		) });
		await compare(["data"]);
		`
	),
	// not compared: when Chrome's databases() throws it leaves a rejected promise
	// behind as well, which the harness takes for an uncaught error. The message
	// is Chromium 156's
	originTest(
		"databases",
		`
		frame({
			sandbox: "allow-scripts",
			srcdoc: "<script>indexedDB.databases().then(() => 'ok', (e) => e.name + ': ' + e.message)" +
				".then((r) => parent.postMessage({ sandboxProbe: 'databases', r: { r } }, '*'))</" + "script>",
		});
		await until("databases");
		assertEqual(got.databases.r,
			"SecurityError: Failed to execute 'databases' on 'IDBFactory': Access to the IndexedDB API is denied in this context.",
			"databases()");
		`,
		true
	),
];
