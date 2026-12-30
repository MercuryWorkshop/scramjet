import http from "node:http";
import { listen, playwrightTest } from "../testcommon.ts";

// A transport is typed to answer with an array of header pairs. One in plain JS
// that answers with a `Headers` or a `Map` works as well, with none of them
// lost: the type, a header the page reads, the policy and the cookie.
const headersTest = (kind: "Headers" | "Map" | "array") =>
	playwrightTest({
		name: `transport-headers-${kind.toLowerCase()}`,
		fn: async ({ page: harness }) => {
			// a host of its own: the jar outlives a page, and other tests use localhost
			const host = `transport-${kind.toLowerCase()}.test`;
			const server = http.createServer((req, res) => {
				if (req.url === "/data") {
					res.writeHead(200, { "content-type": "text/plain", "x-one": "1" });
					return res.end("data");
				}
				res.writeHead(200, {
					"content-type": "text/html",
					"content-security-policy": "script-src 'unsafe-inline'",
					"set-cookie": "a=1; Path=/",
				});
				res.end(`<!doctype html><script>
					let evals = true;
					try { eval("1"); } catch { evals = false; }
					fetch("/data").then((r) => {
						window.result = { one: r.headers.get("x-one"), type: r.headers.get("content-type"), cookie: document.cookie, evals };
					});
				</script>`);
			});
			const port = await listen(server);
			const page = await harness.context().newPage();
			try {
				await page.goto(new URL("/", harness.url()).href);
				await page.waitForFunction(() => (window as any).__runwayNavigate);
				await page.evaluate(
					([kind, host, httpPort]) => {
						const w = window as any;
						w.__runwayCleartextSite = { roots: [host], httpPort };
						const { transport } = w.__runwayController;
						const request = transport.request.bind(transport);
						transport.request = async (...args: unknown[]) => {
							const response = await request(...args);
							if (kind === "Headers")
								response.headers = new Headers(response.headers);
							if (kind === "Map") response.headers = new Map(response.headers);

							return response;
						};
						w.__runwayNavigate(`https://${host}/`);
					},
					[kind, host, port] as const
				);
				const frame = (await (await page.$("#testframe"))!.contentFrame())!;
				await frame.waitForFunction(() => (window as any).result, null, {
					timeout: 8000,
				});
				const got = await frame.evaluate(() => (window as any).result);
				const want = {
					one: "1",
					type: "text/plain",
					cookie: "a=1",
					evals: false,
				};
				if (JSON.stringify(got) !== JSON.stringify(want))
					throw new Error(
						`${JSON.stringify(got)}, not ${JSON.stringify(want)}`
					);
			} finally {
				await page.close();
				server.closeAllConnections();
				server.close();
			}
		},
	});

export default [
	headersTest("array"),
	headersTest("Headers"),
	headersTest("Map"),
];
