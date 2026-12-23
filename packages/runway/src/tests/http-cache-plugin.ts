import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Frame } from "playwright";
import { playwrightTest } from "../testcommon.ts";

// HttpCachePlugin sits between the transport and the page's copy of a body, and
// between that and the Cache API. These run it in a harness page of its own.

const HOST = "cache.test";

function cacheTest(
	name: string,
	handler: http.RequestListener,
	fn: (frame: Frame) => Promise<void>
) {
	return playwrightTest({
		name: `http-cache-plugin-${name}`,
		fn: async ({ page: harness }) => {
			const server = http.createServer((req, res) => {
				if (req.url !== "/") return handler(req, res);
				res.writeHead(200, { "content-type": "text/html" });
				res.end("<!doctype html><title>up</title>");
			});
			await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
			const page = await harness.context().newPage();
			try {
				await page.goto(new URL("/?cache", harness.url()).href);
				await page.waitForFunction(() => (window as any).__runwayNavigate);
				await page.evaluate(
					([host, httpPort]) => {
						(window as any).__runwayCleartextSite = { roots: [host], httpPort };
						(window as any).__runwayNavigate(`https://${host}/`);
					},
					[HOST, (server.address() as AddressInfo).port] as const
				);
				const frame = (await (await page.$("#testframe"))!.contentFrame())!;
				await frame.waitForFunction(() => document.title === "up");
				await fn(frame);
			} finally {
				await page.close();
				server.closeAllConnections();
				server.close();
			}
		},
	});
}

function check(condition: unknown, message: string) {
	if (!condition) throw new Error(message);
}

let served = 0;
let endlessClosed: Promise<void>;

export default [
	// the page's copy of a body and the stored one finish separately
	cacheTest(
		"reload-replaces-entry",
		(_req, res) => {
			res.writeHead(200, { "cache-control": "max-age=3600" });
			res.end(String(++served).padEnd(4_000_000));
		},
		async (frame) => {
			const stale = await frame.evaluate(async () => {
				const read = async (init?: RequestInit) =>
					parseInt(await (await fetch("/versioned", init)).text());
				let stale = 0;
				for (let i = 0; i < 10; i++) {
					const reloaded = await read({ cache: "reload" });
					if ((await read()) !== reloaded) stale++;
				}
				return stale;
			});
			check(
				stale === 0,
				`${stale} of 10 reloads were followed by the old entry`
			);
		}
	),
	// a body with no end reaches the page, and stops when the page is done
	cacheTest(
		"endless-body",
		(_req, res) => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const timer = setInterval(() => res.write("data: x\n\n"), 50);
			endlessClosed = new Promise((r) =>
				res.on("close", () => {
					clearInterval(timer);
					r();
				})
			);
		},
		async (frame) => {
			const got = await frame.evaluate(async () => {
				const abort = new AbortController();
				const res = await fetch("/endless", { signal: abort.signal });
				const { value } = await res.body!.getReader().read();
				abort.abort();
				return value!.length;
			});
			check(got > 0, "nothing arrived");
			const closed = await Promise.race([
				endlessClosed.then(() => true),
				new Promise((r) => setTimeout(() => r(false), 5000)),
			]);
			check(closed, "the download went on after the page aborted it");
		}
	),
];
