import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Frame, Page } from "playwright";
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

type Side = {
	/** The document `/`: a plain Chromium page, or the frame in a harness page. */
	frame: Frame;
	/** The page `frame` is in. */
	page: Page;
	/** Paths of the requests the server got, in order. */
	requests: string[];
};

/**
 * Runs `fn` in plain Chromium and then through scramjet with the plugin, each
 * with a server and an origin of its own. Both have to come to `expected`.
 */
function sameAsChromium(
	name: string,
	handler: (requests: string[]) => http.RequestListener,
	fn: (side: Side) => Promise<unknown>,
	expected: unknown
) {
	return playwrightTest({
		name: `http-cache-plugin-${name}`,
		fn: async ({ page: harness }) => {
			for (const side of ["chromium", "scramjet"] as const) {
				const requests: string[] = [];
				const handle = handler(requests);
				const server = http.createServer((req, res) => {
					if (req.url === "/favicon.ico") return void res.end();
					requests.push(req.url!);
					if (req.url !== "/") return handle(req, res);
					res.writeHead(200, {
						"content-type": "text/html",
						"cache-control": "no-store",
					});
					res.end("<!doctype html><title>up</title>");
				});
				await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
				const { port } = server.address() as AddressInfo;
				const page = await harness.context().newPage();
				try {
					let frame = page.mainFrame();
					if (side === "chromium") {
						await page.goto(`http://127.0.0.1:${port}/`);
					} else {
						await page.goto(new URL("/?cache", harness.url()).href);
						await page.waitForFunction(() => (window as any).__runwayNavigate);
						await page.evaluate(
							([host, httpPort]) => {
								(window as any).__runwayCleartextSite = {
									roots: [host],
									httpPort,
								};
								(window as any).__runwayNavigate(`https://${host}/`);
							},
							[`${name}.test`, port] as const
						);
						frame = (await (await page.$("#testframe"))!.contentFrame())!;
						await frame.waitForFunction(() => document.title === "up");
					}
					requests.length = 0;
					const got = JSON.stringify(await fn({ frame, page, requests }));
					check(
						got === JSON.stringify(expected),
						`${side}: got ${got}, expected ${JSON.stringify(expected)}`
					);
				} finally {
					await page.close();
					server.closeAllConnections();
					server.close();
				}
			}
		},
	});
}

/** A response with these headers, and the number of this request as its body. */
const counted =
	(headers: http.OutgoingHttpHeaders) =>
	(requests: string[]): http.RequestListener =>
	(_req, res) => {
		res.writeHead(200, { "content-type": "text/html", ...headers });
		res.end(`<!doctype html><title>${requests.length}</title>`);
	};

/** What `fetch` answers, by the request number `counted` put in it. */
const get = (frame: Frame, path: string, init?: RequestInit) =>
	frame.evaluate(
		async ([path, init]) => {
			const text = await (await fetch(path, init)).text();
			return Number(/\d+/.exec(text)![0]);
		},
		[path, init] as const
	);

/** Navigates by a script of the page's, and waits for the next document. */
const navigate = (frame: Frame, js: string) =>
	Promise.all([
		frame.waitForNavigation(),
		frame.evaluate((js) => {
			const s = document.createElement("script");
			s.textContent = `setTimeout(() => { ${js} })`;
			document.body.append(s);
		}, js),
	]);

/** Fetches `/r` twice, `wait` ms apart. */
const twice =
	(wait = 0) =>
	async ({ frame }: Side) => {
		const first = await get(frame, "/r");
		await new Promise((r) => setTimeout(r, wait));
		return [first, await get(frame, "/r")];
	};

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
	// the network response sets its cookies, and a hit does not set them again
	sameAsChromium(
		"set-cookie",
		() => (_req, res) => {
			res.writeHead(200, {
				"cache-control": "max-age=3600",
				"set-cookie": ["a=1; Path=/", "b=2; Path=/"],
			});
			res.end("body");
		},
		async ({ frame, requests }) => {
			const read = () =>
				frame.evaluate(async () => {
					await (await fetch("/cookies")).text();
					return document.cookie;
				});
			const fromNetwork = await read();
			await frame.evaluate(() => {
				document.cookie = "a=; Path=/; Max-Age=0";
				document.cookie = "b=changed; Path=/";
			});
			return [fromNetwork, await read(), requests];
		},
		["a=1; b=2", "b=changed", ["/cookies"]]
	),
	// all that is different about the response passed on is its body
	cacheTest(
		"response-kept",
		(_req, res) => {
			res.writeHead(200, [
				...["cache-control", "max-age=3600"],
				...["set-cookie", "kept=1; Path=/"],
				...["x-twice", "1"],
				...["x-twice", "2"],
			]);
			res.end("body");
		},
		async (frame) => {
			const page = frame.page();
			await page.evaluate(() => {
				const { $scramjet, __runwayScramjetFrame } = window as any;
				new $scramjet.Plugin("after-cache").tap(
					__runwayScramjetFrame.hooks.fetch.preresponse,
					(_ctx: unknown, { response }: any) => {
						const { url, rawHeaders } = response;
						(window as any).passedOn = { url, rawHeaders };
					}
				);
			});
			await frame.evaluate(async () => (await fetch("/kept")).text());
			const { url, rawHeaders } = await page.evaluate(
				() => (window as any).passedOn
			);
			check(url === `https://${HOST}/kept`, `url is "${url}"`);
			const names = rawHeaders.map(([name]: string[]) => name.toLowerCase());
			check(
				names.filter((name: string) => name === "x-twice").length === 2 &&
					names.includes("set-cookie"),
				`raw headers are ${JSON.stringify(rawHeaders)}`
			);
			const stored = await page.evaluate(async (url) => {
				const cache = await caches.open("scramjet-http-cache-v2");
				const key = "https://sj-cache.invalid/" + encodeURIComponent(url);
				const hit = await cache.match(key, { ignoreVary: true });
				return hit && [...hit.headers.keys()];
			}, url);
			check(stored, "nothing was stored");
			check(!stored!.includes("set-cookie"), "Set-Cookie was stored");
			// a script's rewrite is reused by its URL, so a hit needs it as well
			await page.evaluate(() => delete (window as any).passedOn);
			await frame.evaluate(async () => (await fetch("/kept")).text());
			const hit = await page.evaluate(() => (window as any).passedOn.url);
			check(hit === url, `url is "${hit}" on a hit`);
		}
	),
	sameAsChromium(
		"max-age",
		counted({ "cache-control": "max-age=3600" }),
		twice(),
		[1, 1]
	),
	sameAsChromium(
		"s-maxage-is-for-shared-caches",
		counted({ "cache-control": "max-age=0, s-maxage=31536000" }),
		twice(),
		[1, 2]
	),
	sameAsChromium(
		"s-maxage-alone",
		counted({ "cache-control": "s-maxage=31536000" }),
		twice(),
		[1, 2]
	),
	sameAsChromium(
		"immutable-expires",
		counted({ "cache-control": "max-age=1, immutable" }),
		twice(2100),
		[1, 2]
	),
	sameAsChromium(
		"no-cache",
		counted({ "cache-control": "no-cache, max-age=3600" }),
		twice(),
		[1, 2]
	),
	sameAsChromium(
		"must-revalidate",
		counted({ "cache-control": "max-age=1, must-revalidate" }),
		twice(2100),
		[1, 2]
	),
	sameAsChromium(
		"vary-cookie",
		counted({ "cache-control": "max-age=3600", vary: "Cookie" }),
		async ({ frame }) => {
			const signedOut = [await get(frame, "/r"), await get(frame, "/r")];
			await frame.evaluate(() => void (document.cookie = "user=1; Path=/"));
			await new Promise((r) => setTimeout(r, 300));
			const signedIn = [await get(frame, "/r"), await get(frame, "/r")];
			await frame.evaluate(() => void (document.cookie = "user=2; Path=/"));
			await new Promise((r) => setTimeout(r, 300));
			return [signedOut, signedIn, await get(frame, "/r")];
		},
		[[1, 1], [2, 2], 3]
	),
	...["POST", "PUT", "DELETE", "PATCH"].map((method) =>
		sameAsChromium(
			`${method.toLowerCase()}-drops-entry`,
			counted({ "cache-control": "max-age=3600" }),
			async ({ frame }) => {
				const before = await get(frame, "/r");
				await get(frame, "/r", { method, body: "a=1" });
				return [before, await get(frame, "/r"), await get(frame, "/r")];
			},
			[1, 3, 3]
		)
	),
	sameAsChromium(
		"failed-post-keeps-entry",
		(requests) => (req, res) => {
			res.writeHead(req.method === "POST" ? 500 : 200, {
				"cache-control": "max-age=3600",
			});
			res.end(String(requests.length));
		},
		async ({ frame }) => {
			const before = await get(frame, "/r");
			await get(frame, "/r", { method: "POST" });
			return [before, await get(frame, "/r")];
		},
		[1, 1]
	),
	sameAsChromium(
		"reload",
		counted({ "cache-control": "max-age=3600" }),
		async ({ frame, requests }) => {
			await navigate(frame, `location.href = "/page";`);
			await navigate(frame, `location.reload();`);
			return requests;
		},
		["/page", "/page"]
	),
	sameAsChromium(
		"back",
		counted({ "cache-control": "max-age=3600" }),
		async ({ frame, requests }) => {
			await navigate(frame, `location.href = "/page";`);
			await navigate(frame, `location.href = "/next";`);
			await navigate(frame, `history.back();`);
			return requests;
		},
		["/page", "/next"]
	),
	// what the page's own request headers ask for, and one that asks for nothing
	...(
		[
			["cache-control", "no-cache", 2],
			["cache-control", "max-age=0", 2],
			["pragma", "no-cache", 2],
			["cache-control", "max-age=1", 1],
		] as const
	).map(([name, value, expected]) =>
		sameAsChromium(
			`request-${name}-${value.replace("=", "-")}`,
			counted({ "cache-control": "max-age=3600" }),
			async ({ frame }) => {
				const first = await get(frame, "/r");
				await new Promise((r) =>
					setTimeout(r, value === "max-age=1" ? 2100 : 0)
				);
				const asked = await get(frame, "/r", { headers: { [name]: value } });
				// and what that brought is what is in the cache now
				return [first, asked, await get(frame, "/r")];
			},
			[1, expected, expected]
		)
	),
];
