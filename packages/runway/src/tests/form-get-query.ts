import { serverTest } from "../testcommon.ts";

// A GET form's query is its fields, in order, every one of them: two checked
// boxes with one name are two pairs, and the action's own query is replaced
export default [
	serverTest({
		// one server serves both harnesses; this checks what scramjet sends
		scramjetOnly: true,
		name: "form-get-repeated-names-and-action-query",
		start: async (server, _port, { pass, fail }) => {
			server.on("request", (req, res) => {
				const url = new URL(req.url ?? "/", "http://x");
				if (url.pathname === "/") {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(`<!doctype html><form id="f" method="get" action="/search?old=1">
<input type="checkbox" name="brand" value="A" checked>
<input type="checkbox" name="brand" value="B" checked>
<input name="q" value="shoes">
</form><script>document.getElementById("f").requestSubmit()</script>`);
				} else if (url.pathname === "/search") {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end("ok");
					const got = url.search;
					if (got === "?brand=A&brand=B&q=shoes") pass("all fields, in order");
					else fail("query was " + got);
				} else {
					res.writeHead(404);
					res.end();
				}
			});
		},
	}),
	// what isn't scramjet's in a query is the site's, in whatever encoding, and
	// goes on as the browser wrote it
	serverTest({
		scramjetOnly: true,
		name: "form-get-accept-charset",
		start: async (server, _port, { pass, fail }) => {
			server.on("request", (req, res) => {
				const [path, query] = req.url!.split("?");
				res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
				res.end(
					path === "/"
						? `<form action="/search" accept-charset="shift_jis"><input name="q" value="京 +"></form><script>document.forms[0].submit()</script>`
						: "ok"
				);
				if (path !== "/search") return;
				if (query === "q=%8B%9E+%2B") pass();
				else fail("query was " + query);
			});
		},
	}),
	serverTest({
		scramjetOnly: true,
		name: "importmap-prefix-query-without-value",
		start: async (server, _port, { pass, fail }) => {
			server.on("request", (req, res) => {
				const isModule = req.url!.startsWith("/lib/a.js");
				res.writeHead(200, {
					"Content-Type": isModule ? "text/javascript" : "text/html",
				});
				res.end(
					req.url === "/"
						? `<script type="importmap">{"imports":{"lib/":"/lib/"}}</script><script type="module">import "lib/a.js??v2&?";</script>`
						: ""
				);
				if (!isModule) return;
				if (req.url === "/lib/a.js??v2&?") pass();
				else fail("asked for " + req.url);
			});
		},
	}),
];
