import http from "node:http";
import type { AddressInfo } from "node:net";
import { playwrightTest } from "../testcommon.ts";

// UrlWatcherPlugin tells an embedder what to show in its address bar: the URL of
// the document in the frame, once for each change.

const HOST = "watched.test";
const SITE = `https://${HOST}/`;

/**
 * What runs, and the URLs the embedder is then called with. The page runs it, or
 * the embedder, which has the Frame as `watched` and its element as `element`.
 */
type Step = [code: string, calls: string[], by?: "embedder"];

const INNER = `<!doctype html><title>inner</title>`;

function watcherTest(name: string, steps: Step[], setup = "") {
	// in the page's own script, so that scramjet rewrites it
	const PAGE = `<!doctype html><title>up</title>
<a id="link" href="#link">link</a><a id="file" href="/notes.txt">file</a><iframe src="/inner"></iframe>
<script>
	${setup}
	window.steps = [${steps.map(([code, , by]) => (by ? "null" : `() => { ${code} }`))}];
</script>`;

	return playwrightTest({
		name: `url-watcher-${name}`,
		fn: async ({ page: harness }) => {
			const server = http.createServer((req, res) => {
				if (req.url === "/204") {
					res.writeHead(204);
					res.end();
				} else if (req.url === "/file.zip") {
					res.writeHead(200, {
						"content-type": "application/zip",
						"content-disposition": "attachment; filename=file.zip",
					});
					res.end("PK");
				} else if (req.url === "/notes.txt") {
					res.writeHead(200, { "content-type": "text/plain" });
					res.end("notes");
				} else if (req.url === "/old") {
					res.writeHead(302, { location: "/" });
					res.end();
				} else {
					res.writeHead(200, { "content-type": "text/html" });
					res.end(req.url!.startsWith("/inner") ? INNER : PAGE);
				}
			});
			await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
			const page = await harness.context().newPage();
			try {
				// for the utils bundle
				await page.goto(new URL("/?escaped", harness.url()).href);
				await page.waitForFunction(() => (window as any).__runwayNavigate);
				await page.evaluate(
					([host, httpPort]) => {
						const w = window as any;
						w.__runwayCleartextSite = { roots: [host], httpPort };
						w.calls = [];
						const element = document.createElement("iframe");
						element.id = "watched";
						const watcher = new w.$scramjetUtils.UrlWatcherPlugin(
							(url: string) => w.calls.push(url)
						);
						w.element = element;
						w.watched = w.__runwayController.createFrame(element, {
							plugins: [watcher],
						});
						document.body.append(element);
					},
					[HOST, (server.address() as AddressInfo).port] as const
				);
				const frame = (await (await page.$("#watched"))!.contentFrame())!;

				const wrong: string[] = [];
				const check = async (step: string, expected: string[]) => {
					await page
						.waitForFunction(
							(count) => (window as any).calls.length >= count,
							expected.length,
							{ timeout: 3000 }
						)
						.catch(() => {});
					await frame.waitForLoadState("load");
					// long enough for a call too many
					await page.waitForTimeout(300);
					const calls: string[] = await page.evaluate(() =>
						(window as any).calls.splice(0)
					);
					const urls = expected.map((url) => new URL(url, SITE).href);
					if (String(calls) !== String(urls)) {
						wrong.push(`${step}: called with [${calls}], expected [${urls}]`);
					}
				};
				await check("a frame without a site", []);
				await page.evaluate((url) => (window as any).watched.go(url), SITE);
				await check("open", ["/"]);
				for (const [i, [code, expected, by]] of steps.entries()) {
					if (by === "embedder") await page.evaluate(code);
					else await frame.evaluate((i) => (window as any).steps[i](), i);
					await check(code, expected);
				}
				if (wrong.length > 0) throw new Error(wrong.join("\n"));
			} finally {
				await page.close();
				server.closeAllConnections();
				server.close();
			}
		},
	});
}

export default [
	watcherTest("history", [
		["history.pushState(1, '', '/a')", ["/a"]],
		["history.pushState(2, '', '/b')", ["/b"]],
		["history.back()", ["/a"]],
		["history.back()", ["/"]],
		["history.forward()", ["/a"]],
		["history.replaceState(3, '', '/r')", ["/r"]],
		// only the state is new
		["history.replaceState(4, '')", []],
	]),
	watcherTest("hash", [
		["location.hash = 'one'", ["/#one"]],
		["document.getElementById('link').click()", ["/#link"]],
		["location.href = '#two'", ["/#two"]],
		["history.back()", ["/#link"]],
	]),
	// the document stays for all but the last two
	watcherTest("location", [
		["location.href = '/204'", []],
		["location.pathname = '/204'", []],
		["location.assign('/204')", []],
		["location.href = '/file.zip'", []],
		["location.href = 'javascript:void 0'", []],
		["location.href = '/next'", ["/next"]],
		// a new document, even if its URL isn't
		["location.reload()", ["/next"]],
	]),
	// scramjet doesn't run in these
	watcherTest("file", [
		["location.href = '/notes.txt'", ["/notes.txt"]],
		["watched.back()", ["/"], "embedder"],
		["document.getElementById('file').click()", ["/notes.txt"]],
		["watched.back()", ["/"], "embedder"],
	]),
	watcherTest("embedder", [
		// the address bar says /old by now
		[`watched.go("${SITE}old")`, ["/"], "embedder"],
		// over the site, which comes back after it
		["element.srcdoc = 'start'", [], "embedder"],
		["element.removeAttribute('srcdoc')", ["/"], "embedder"],
		["element.src = 'data:text/html,start'", [], "embedder"],
		["element.src = '/start'", [], "embedder"],
		["element.src = 'about:blank'", [], "embedder"],
		[`watched.go("${SITE}")`, ["/"], "embedder"],
		// the element gets another Frame
		[
			`__runwayController.createFrame(element).go("${SITE}next")`,
			[],
			"embedder",
		],
	]),
	watcherTest("iframe", [
		["frames[0].location.href = '/inner-2'", []],
		["frames[0].history.pushState(1, '', '/inner-3')", []],
		["history.back()", []],
	]),
	watcherTest(
		"page-listeners",
		[
			["history.pushState(1, '', '/a')", ["/a"]],
			["history.pushState(2, '', '/b')", ["/b"]],
			["history.back()", ["/a"]],
			["history.pushState(3, '', '/c')", ["/c"]],
			["pushOnBack = true; history.back()", ["/a", "/pushed"]],
		],
		`var pushOnBack = false;
	addEventListener("popstate", (e) => {
		e.stopImmediatePropagation();
		if (pushOnBack) history.pushState(0, "", "/pushed");
	}, true);
	window.addEventListener = EventTarget.prototype.addEventListener = () => {};`
	),
];
