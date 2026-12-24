import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Frame, Page } from "playwright";
import { playwrightTest } from "../testcommon.ts";

// The fetch handler reuses a script's rewrite, across handlers through Cache
// Storage. Bare Chrome has no counterpart, so each of these gives a second
// frame, or another codec, the same script in a harness page of its own.

const FN = `function answer(a, b) { return location.host + ":" + (a + b); }`;

type Site = {
	page: Page;
	host: string;
	/** loads the site in a new frame, under `codec` if given: its result */
	load(path: string, reversed?: boolean): Promise<any>;
	/** the bodies kept in Cache Storage */
	stored(): Promise<string[]>;
};

function reuseTest(name: string, fn: (site: Site) => Promise<void>) {
	return playwrightTest({
		name: `script-rewrite-reuse-${name}`,
		fn: async ({ page: harness }) => {
			// a host per test, as Cache Storage outlives the page
			const host = `${name}.test`;
			const server = http.createServer((req, res) => {
				const js = (body: string, headers = {}) => {
					res.writeHead(200, { "content-type": "text/javascript", ...headers });
					res.end(body);
				};
				if (req.url === "/dep.js") return js(`export const dep = "dep";`);
				if (req.url === "/main.js")
					return js(
						`import { dep } from "./dep.js";\n${FN}\nwindow.result = [dep, answer(1, 2), answer.toString()];`
					);
				if (req.url === "/private.js")
					return js(`window.marker = "private-${name}";`, {
						"cache-control": "private, no-store",
					});
				res.writeHead(200, { "content-type": "text/html" });
				if (req.url === "/unkept")
					return res.end(`<!doctype html><script src="/private.js"></script><script>
						const s = document.createElement("script");
						s.src = URL.createObjectURL(new Blob(['window.result = [marker, "blob-${name}"]']));
						document.head.append(s);
					</script>`);
				res.end(
					`<!doctype html><script type="module" src="/main.js"></script>`
				);
			});
			await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
			const page = await harness.context().newPage();
			try {
				await page.goto(new URL("/", harness.url()).href);
				await page.waitForFunction(() => (window as any).__runwayNavigate);
				await page.evaluate(
					([root, httpPort]) => {
						(window as any).__runwayCleartextSite = { roots: [root], httpPort };
					},
					[host, (server.address() as AddressInfo).port] as const
				);
				let frames = 0;
				await fn({
					page,
					host,
					async load(path, reversed = false) {
						const id = `reuse${frames++}`;
						await page.evaluate(
							async ([id, url, reversed]) => {
								const w = window as any;
								let controller = w.__runwayController;
								if (reversed) {
									controller = new w.$scramjetController.Controller({
										serviceworker: navigator.serviceWorker.controller,
										transport: controller.transport,
										config: {
											codec: {
												encode: (u: string) =>
													encodeURIComponent([...u].reverse().join("")),
												decode: (u: string) =>
													[...decodeURIComponent(u)].reverse().join(""),
											},
										},
									});
									await controller.ready;
								}
								const el = document.createElement("iframe");
								el.id = id;
								document.body.append(el);
								controller.createFrame(el).go(url);
							},
							[id, `https://${host}${path}`, reversed] as const
						);
						const el = (await page.$(`#${id}`))!;
						const frame: Frame = (await el.contentFrame())!;
						await frame.waitForFunction(() => (window as any).result, null, {
							timeout: 8000,
						});

						return frame.evaluate(() => (window as any).result);
					},
					stored: () =>
						page.evaluate(async () => {
							const bodies: string[] = [];
							for (const name of await caches.keys()) {
								if (!name.startsWith("$scramjet$rewrites:")) continue;
								const cache = await caches.open(name);
								for (const res of await cache.matchAll())
									bodies.push(await res.text());
							}

							return bodies;
						}),
				});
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

const settle = () => new Promise((r) => setTimeout(r, 300));

function checkResult(result: any, host: string) {
	const want = JSON.stringify(["dep", `${host}:3`, FN]);
	const got = JSON.stringify(result);
	check(got === want, `expected ${want}, got ${got}`);
}

export default [
	// a second frame has another prefix: the stored rewrite's import has to
	// move to it, with the sourcemap's offsets still right
	reuseTest("frame", async ({ page, host, load, stored }) => {
		checkResult(await load("/"), host);
		await settle();
		check(
			(await stored()).some((body) => body.includes("answer(1, 2)")),
			"nothing was stored"
		);
		// marked, to see it is the stored one that comes back
		await page.evaluate(async () => {
			for (const name of await caches.keys()) {
				if (!name.startsWith("$scramjet$rewrites:")) continue;
				const cache = await caches.open(name);
				for (const req of await cache.keys()) {
					const res = (await cache.match(req))!;
					const body = (await res.text()).replace(
						"answer(1, 2)",
						"answer(1, 9)"
					);
					await cache.put(req, new Response(body, { headers: res.headers }));
				}
			}
		});
		const [dep, sum, source] = await load("/");
		check(sum === `${host}:10`, `the stored rewrite was not used: ${sum}`);
		check(dep === "dep" && source === FN, `wrong: ${dep}, ${source}`);
	}),
	// the import in a rewrite is encoded with the codec it was made under
	reuseTest("codec", async ({ host, load }) => {
		checkResult(await load("/"), host);
		await settle();
		checkResult(await load("/", true), host);
	}),
	// neither can be asked for again, or may be kept
	reuseTest("unkept", async ({ load, stored }) => {
		const result = await load("/unkept");
		check(result[0] === "private-unkept", `wrong: ${result}`);
		await settle();
		const kept = (await stored()).filter((body) => /-unkept"/.test(body));
		check(kept.length === 0, `${kept.length} kept`);
	}),
];
