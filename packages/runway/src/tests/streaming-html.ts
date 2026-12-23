import http from "node:http";
import type { AddressInfo } from "node:net";
import { playwrightTest, serverTest } from "../testcommon.ts";

// A document is rewritten as it arrives. This one arrives in pieces cut
// inside a tag name, an attribute name, an attribute value, a script, a style
// and a comment, and every one of them has to come out the way the whole
// document would have.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64"
);

const SCRIPT = `
	var parts = [document.compatMode, document.head.getAttribute("data-h")];
	parts.push(location.host);
	parts.push(document.currentScript.textContent === SOURCE ? "source" : "rewritten-source");
	fetch("/r/script?" + encodeURIComponent(parts.join(",")));
`;

// the encoding is sniffed from the first 1024 bytes, which are parsed as one
const DOC =
	" ".repeat(1024) +
	`<!doctype html><html lang="en"><head data-h="kept"><title>t</title>` +
	`<style>#s{background:url(/r/style)}</style>` +
	`<script>var SOURCE = ${JSON.stringify("REPLACED")};</script>` +
	`<script>${SCRIPT}</script>` +
	`</head><body><!-- a <img src="/r/never"> comment -->` +
	`<img src="/r/img"><div id="s">x</div>` +
	`<img data-x="1" srcset="/r/srcset 1x"></body></html>`;

// the script compares its own source against what the page wrote
const PAGE = DOC.replace(`"REPLACED"`, JSON.stringify(SCRIPT));

const EXPECTED = ["/r/style", "/r/img", "/r/srcset", "/r/script"];

export default [
	serverTest({
		scramjetOnly: true,
		name: "streaming-html-split-everywhere",
		start: async (server, port, { pass, fail }) => {
			const seen = new Set<string>();
			server.on("request", async (req, res) => {
				const [path, query] = (req.url ?? "/").split("?");
				if (path === "/") {
					res.writeHead(200, { "Content-Type": "text/html" });
					// cut every few characters, so most cuts land mid-token
					res.write(PAGE.slice(0, 1024));
					for (let at = 1024; at < PAGE.length; at += 7) {
						res.write(PAGE.slice(at, at + 7));
						await new Promise((r) => setTimeout(r, 2));
					}
					res.end();
					return;
				}
				if (path === "/r/never")
					fail("a comment's markup was rewritten into a request");
				if (path.startsWith("/r/")) {
					if (path === "/r/script") {
						const want = `CSS1Compat,kept,localhost:${port},source`;
						const got = decodeURIComponent(query ?? "");
						if (got !== want) fail(`script saw ${got}, wanted ${want}`);
					}
					seen.add(path);
					res.writeHead(200, { "Content-Type": "image/png" });
					res.end(PNG);
					if (EXPECTED.every((p) => seen.has(p))) pass("every piece rewritten");
					return;
				}
				res.writeHead(404);
				res.end();
			});
			setTimeout(() => {
				const missing = EXPECTED.filter((p) => !seen.has(p));
				if (missing.length) fail("never requested: " + missing.join(" "));
			}, 10000);
		},
	}),
	serverTest({
		// the rest of the document waits for a resource its start asks for
		scramjetOnly: true,
		name: "streaming-html-start-before-end",
		start: async (server, _port, { pass, fail }) => {
			let finish: (() => void) | null = null;
			server.on("request", (req, res) => {
				if (req.url === "/") {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.write(" ".repeat(1024) + `<!doctype html><img src="/early">`);
					finish = () => res.end(`<img src="/late">`);
					return;
				}
				if (req.url === "/early") finish?.();
				if (req.url === "/late") pass("the start was rendered first");
				res.writeHead(200, { "Content-Type": "image/png" });
				res.end(PNG);
			});
			setTimeout(() => fail("the document never got past its start"), 10000);
		},
	}),
	playwrightTest({
		// a body that fails before anything of it went out is a failed fetch,
		// which the embedder's error hook can still answer
		name: "streaming-html-early-failure-reaches-error-hook",
		fn: async ({ page, frame, navigate }) => {
			const server = http.createServer((_req, res) => {
				res.writeHead(200, { "Content-Type": "text/html" });
				res.end("<!doctype html><title>cut</title>");
			});
			await new Promise<void>((r) => server.listen(0, r));
			try {
				await page.evaluate(() => {
					const w = window as any;
					const plugin = new w.$scramjet.Plugin("early-failure");
					const { hooks } = w.__runwayScramjetFrame;
					plugin.tap(
						hooks.fetch.preresponse,
						(_context: unknown, props: any) => {
							const body = new ReadableStream({
								start(controller) {
									controller.enqueue(new TextEncoder().encode("<title>"));
								},
								pull(controller) {
									controller.error(new Error("connection lost"));
								},
							});
							Object.defineProperties(props.response, {
								body: { value: body },
								arrayBuffer: { value: () => new Response(body).arrayBuffer() },
							});
						}
					);
					plugin.tap(hooks.error.request, (_context: unknown, props: any) => {
						props.suppressError = true;
						props.setResponse = {
							body: "<p id=fallback>fallback</p>",
							status: 200,
							statusText: "OK",
							headers: [["Content-Type", "text/html"]],
						};
					});
				});
				const { port } = server.address() as AddressInfo;
				await navigate(`http://localhost:${port}/`);
				await frame.locator("#fallback").waitFor({ timeout: 8000 });
			} finally {
				server.close();
			}
		},
	}),
];
