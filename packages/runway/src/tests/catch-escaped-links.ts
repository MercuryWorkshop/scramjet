import http from "node:http";
import type { AddressInfo } from "node:net";
import { playwrightTest } from "../testcommon.ts";

// CatchEscapedLinksPlugin sends a window the page opened to the proxy's own
// page, here the harness. That page has to start in a window scramjet has not
// hooked, or it finds no `navigator.serviceWorker` to register with.

const HOST = "escaped.test";
// what a URL can hold that would end an attribute, a script or a header's value
const PATH = `/popup?q='";<script>&a=1,2#it's`;

function escapedTest(name: string, open: string) {
	return playwrightTest({
		name: `catch-escaped-links-${name}`,
		fn: async ({ page: harness }) => {
			const server = http.createServer((_req, res) => {
				res.writeHead(200, { "content-type": "text/html" });
				res.end(
					`<!doctype html><title>up</title><button onclick="${open}">open</button>`
				);
			});
			await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
			const context = harness.context();
			const page = await context.newPage();
			try {
				await page.goto(new URL("/?escaped", harness.url()).href);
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
				await frame.evaluate((path) => {
					(window as any).path = path;
				}, PATH);

				const opened = context.waitForEvent("page", { timeout: 5000 });
				await frame.locator("button").click();
				const popup = await opened;
				try {
					await popup.waitForURL((url) => url.searchParams.has("goto"), {
						timeout: 5000,
					});
					const goto = new URL(popup.url()).searchParams.get("goto");
					const expected = new URL(PATH, `https://${HOST}/`).href;
					if (goto !== expected) {
						throw new Error(`the shell got ${goto}, expected ${expected}`);
					}
					// the harness page exposes this once its controller is up
					await popup
						.waitForFunction(() => (window as any).__runwayNavigate, null, {
							timeout: 5000,
						})
						.catch(async () => {
							const status = await popup.locator("#status").textContent();
							throw new Error(`the shell did not start: ${status}`);
						});
					const entries = await popup.evaluate(() => history.length);
					if (entries !== 1) {
						throw new Error(`the popup has ${entries} history entries`);
					}
				} finally {
					await popup.close();
				}
			} finally {
				await page.close();
				server.closeAllConnections();
				server.close();
			}
		},
	});
}

export default [
	escapedTest("popup", "window.open(path, '_blank', 'width=500,height=600')"),
	escapedTest("noopener", "window.open(path, '_blank', 'noopener')"),
	escapedTest(
		"link",
		"const a = document.createElement('a'); a.href = path; a.target = '_blank'; a.click()"
	),
];
