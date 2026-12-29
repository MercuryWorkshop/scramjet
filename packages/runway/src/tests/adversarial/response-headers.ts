import http from "node:http";
import { isDeepStrictEqual } from "node:util";
import { listen, playwrightTest, serverTest } from "../../testcommon.ts";

// Response headers the proxy has to actively handle rather than pass through:
// multiple Set-Cookie headers (folding them into one is a classic proxy bug),
// conditional revalidation, and the framing headers that would otherwise stop a
// proxied page from rendering inside a frame at all.
//
// Nothing here diverges - this is regression cover for behaviour whole sites
// depend on.

export default [
	serverTest({
		name: "respheaders-multiple-set-cookie",
		autoPass: true,
		js: `
			await fetch("/multicookie");
			await new Promise((r) => setTimeout(r, 400));
			const jar = document.cookie;
			assert(jar.includes("c1=v1"), "the first Set-Cookie was stored: " + jar);
			assert(jar.includes("c2=v2"), "the second Set-Cookie was stored: " + jar);
			assert(jar.includes("c3=v3"), "the third Set-Cookie was stored: " + jar);
		`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				const path = (req.url || "/").split("?")[0];
				if (path === "/" || path === "/script.js") return;
				if (path === "/multicookie") {
					res.writeHead(200, {
						"Content-Type": "text/plain",
						"Set-Cookie": ["c1=v1; Path=/", "c2=v2; Path=/", "c3=v3; Path=/"],
					});
					res.end("ok");
					return;
				}
				res.writeHead(404);
				res.end();
			});
		},
	}),
	serverTest({
		name: "respheaders-etag-revalidation",
		autoPass: true,
		js: `
			const first = await fetch("/etag");
			assertEqual(first.status, 200, "first response");
			assertEqual(await first.text(), "etagbody", "first body");
			assertEqual(first.headers.get("etag"), '"abc"', "the ETag is exposed to the page");
			const second = await fetch("/etag");
			assertEqual(second.status, 200, "a revalidated response is presented as 200");
			assertEqual(await second.text(), "etagbody", "the cached body is served");
		`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				const path = (req.url || "/").split("?")[0];
				if (path === "/" || path === "/script.js") return;
				if (path === "/etag") {
					if (req.headers["if-none-match"] === '"abc"') {
						res.writeHead(304, { ETag: '"abc"' });
						res.end();
						return;
					}
					res.writeHead(200, {
						"Content-Type": "text/plain",
						ETag: '"abc"',
						"Cache-Control": "no-cache",
					});
					res.end("etagbody");
					return;
				}
				res.writeHead(404);
				res.end();
			});
		},
	}),
	serverTest({
		name: "respheaders-response-type",
		autoPass: true,
		js: `
			const r = await fetch("/echo");
			assertEqual(r.type, "basic", "a same-origin response is basic");
			const nc = await fetch("/echo", { mode: "no-cors" });
			assertEqual(nc.type, "basic", "no-cors to the same origin is still basic");
			assertEqual(nc.status, 200, "and remains readable");
		`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				const path = (req.url || "/").split("?")[0];
				if (path === "/" || path === "/script.js") return;
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end("{}");
			});
		},
	}),
	serverTest({
		// A site that refuses to be framed still has to render inside the proxy's
		// frame, so these headers must be neutralised; if that regresses, every
		// site setting them goes blank. Applied to a subframe because serverTest
		// owns the "/" response. scramjetOnly: unproxied, the frame is genuinely
		// blocked, which is the point.
		name: "respheaders-framing-headers-neutralised",
		autoPass: true,
		scramjetOnly: true,
		js: `
			const f = document.createElement("iframe");
			f.src = "/framed.html";
			document.body.appendChild(f);
			await new Promise((r) => { f.onload = r; setTimeout(r, 4000); });
			const doc = f.contentDocument;
			assert(doc, "the frame document is reachable");
			const h1 = doc.querySelector("h1");
			assert(h1, "the frame rendered despite X-Frame-Options: DENY and frame-ancestors 'none'");
			assertEqual(h1.textContent, "framed", "frame content");
		`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				const path = (req.url || "/").split("?")[0];
				if (path !== "/framed.html") return;
				res.writeHead(200, {
					"Content-Type": "text/html",
					"X-Frame-Options": "DENY",
					"Content-Security-Policy": "frame-ancestors 'none'",
				});
				res.end("<!DOCTYPE html><html><body><h1>framed</h1></body></html>");
			});
		},
	}),
	serverTest({
		// A strict CSP must not stop the proxy's rewritten code from running, and
		// the site's own subresources must still load under it.
		name: "respheaders-strict-csp",
		autoPass: true,
		scramjetOnly: true,
		js: `
			const f = document.createElement("iframe");
			f.src = "/csp.html";
			document.body.appendChild(f);
			await new Promise((r) => { f.onload = r; setTimeout(r, 4000); });
			await new Promise((r) => setTimeout(r, 500));
			const doc = f.contentDocument;
			assert(doc, "the frame document is reachable");
			assertEqual(doc.querySelector("h1").textContent, "csp", "the frame rendered under a strict CSP");
			assertEqual(f.contentWindow.__cspScriptRan, true,
				"an external script still ran under default-src 'self'");
		`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				const path = (req.url || "/").split("?")[0];
				if (path === "/csp.html") {
					res.writeHead(200, {
						"Content-Type": "text/html",
						"Content-Security-Policy": "default-src 'self'; script-src 'self'",
					});
					res.end(
						'<!DOCTYPE html><html><body><h1>csp</h1><script src="/cspscript.js"></' +
							"script></body></html>"
					);
					return;
				}
				if (path === "/cspscript.js") {
					res.writeHead(200, { "Content-Type": "application/javascript" });
					res.end("window.__cspScriptRan = true;");
				}
			});
		},
	}),
	serverTest({
		// natively the frame is out of the embedder's reach. Through the proxy
		// that includes scramjet's own client, which could not start
		name: "respheaders-document-isolation-policy",
		autoPass: true,
		scramjetOnly: true,
		js: `
			const f = document.createElement("iframe");
			f.src = "/isolated.html";
			const loaded = new Promise((r) => (f.onload = r));
			document.body.appendChild(f);
			await loaded;
			assert(f.contentDocument, "the frame document is reachable");
			assertEqual(f.contentWindow.ran, location.origin + "/isolated.html", "the frame's script ran");
			const h = (await fetch("/isolated.html")).headers;
			assertEqual(h.get("document-isolation-policy"), "isolate-and-require-corp", "the page still reads the header");
		`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				if (req.url !== "/isolated.html") return;
				res.writeHead(200, {
					"Content-Type": "text/html",
					"Document-Isolation-Policy": "isolate-and-require-corp",
				});
				res.end("<!DOCTYPE html><script>window.ran = location.href</script>");
			});
		},
	}),
	playwrightTest({
		// a report takes https and up to a minute to be sent, so this looks at
		// the headers of the responses the browser was given
		name: "respheaders-reporting-endpoints",
		fn: async ({ page, navigate }) => {
			const endpoints = 'default="/reports"';
			const server = http.createServer((req, res) => {
				const isWorker = req.url === "/worker.js";
				res.writeHead(200, {
					"Content-Type": isWorker ? "text/javascript" : "text/html",
					"Reporting-Endpoints": endpoints,
					...(isWorker && {
						"Document-Isolation-Policy": "isolate-and-require-corp",
					}),
				});
				res.end(
					isWorker
						? "postMessage(location.pathname)"
						: "<!DOCTYPE html><title>up</title>"
				);
			});
			const port = await listen(server);
			const given = async (path: string) => {
				const response = await page.waitForResponse((r) =>
					decodeURIComponent(r.url()).includes(`localhost:${port}${path}`)
				);
				return response.allHeaders();
			};
			try {
				const documentHeaders = given("/");
				await navigate(`http://localhost:${port}/`);
				const headers = [await documentHeaders];

				const frame = (await (await page.$("#testframe"))!.contentFrame())!;
				await frame.waitForFunction(() => document.title === "up");
				const workerHeaders = given("/worker.js");
				const ran = await frame.evaluate(
					() =>
						new Promise((resolve, reject) => {
							const worker = new Worker("/worker.js");
							worker.onmessage = (e) => resolve(e.data);
							worker.onerror = () => reject(new Error("the worker failed"));
						})
				);
				headers.push(await workerHeaders);
				const read = await frame.evaluate(async () =>
					(await fetch("/")).headers.get("reporting-endpoints")
				);

				const kept = ["reporting-endpoints", "document-isolation-policy"];
				const got = {
					types: headers.map((h) => h["content-type"].split(";")[0]),
					leaked: headers.map((h) => kept.filter((name) => name in h)),
					ran,
					read,
				};
				const expected = {
					types: ["text/html", "text/javascript"],
					leaked: [[], []],
					ran: "/worker.js",
					read: endpoints,
				};
				if (!isDeepStrictEqual(got, expected))
					throw new Error(`got ${JSON.stringify(got)}`);
			} finally {
				server.closeAllConnections();
				server.close();
			}
		},
	}),
];
