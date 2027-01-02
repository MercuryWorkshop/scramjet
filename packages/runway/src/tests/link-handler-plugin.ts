import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Frame, Page } from "playwright";
import { playwrightTest } from "../testcommon.ts";

// LinkHandlerPlugin hands an embedder the links that would open a new tab, so
// that they open in the embedder's own. The browser must not open one as well.

const HOST = "links.test";
const URL_OF = (id: string) => `https://${HOST}/${id}`;

/**
 * What to click, and whether the embedder is called with that link's URL. Or
 * "browser", if the browser opens its own tab for it.
 */
type Click = [id: string, called: boolean | "browser", options?: object];

const CLICKS: Click[] = [
	["blank", true],
	["inside", true],
	["later", true],
	["shadow", true],
	["plain", true, { button: "middle" }],
	["plain", true, { modifiers: ["Control"] }],
	["plain", true, { modifiers: ["Shift"] }],
	// the page's own listeners run first, and may cancel the click
	["listened", true],
	["stopped", true],
	["stopped-at-once", true],
	["stopped-attribute", true],
	["cancelled", false],
	["stopped-cancelled", false],
	["stopped-at-once-cancelled", false],
	["stopped-then-cancelled", false],
	["cancelled-above", false],
	["cancelled-attribute", false],
	// a script's click()
	["scripted", true],
	["scripted-stopped", true],
	["scripted-stopped-cancelled", false],
	["scripted-stopped-at-once-cancelled", false],
	["scripted-not-cancelable", "browser"],
	// on a link that isn't in the page
	["detached", true],
	["detached", true],
	["detached-inside", true],
	["detached-dispatched", true],
	["detached-cancelled", false],
	["detached-not-cancelable", "browser"],
	["detached-then-added", true],
	// made in a frame that came after the page had started
	["later-frame", true],
	["detached-later-frame", true],
	// again, with whatever the clicks above left behind
	["blank", true],
	["stopped", true],
	["listened", true],
	// not a new tab
	["fragment", false],
];

const PAGE = `<!doctype html><title>up</title>
<style>a { display: block }</style>
<a id="blank" target="_blank" href="/blank">blank</a>
<a target="_blank" href="/inside"><span id="inside">inside</span></a>
<a id="plain" href="/plain">plain</a>
<a id="fragment" href="#fragment">fragment</a>
<a id="cancelled-attribute" target="_blank" href="/cancelled-attribute" onclick="return false">attribute</a>
<a id="stopped-attribute" target="_blank" href="/stopped-attribute" onclick="event.stopPropagation()">attribute</a>
<div id="above"></div><div id="host"></div>
<script>
	// listeners first, then into the page, as frameworks do
	const add = (id, listener, parent = document.body) => {
		const a = document.createElement("a");
		a.id = a.textContent = id;
		a.href = "/" + id;
		a.target = "_blank";
		if (listener) a.addEventListener("click", listener);
		parent.append(a);
	};
	add("later");
	add("shadow", null, host.attachShadow({ mode: "open" }));
	add("listened", () => {});
	add("stopped", (e) => e.stopPropagation());
	add("cancelled", (e) => e.preventDefault());
	add("stopped-cancelled", (e) => { e.stopPropagation(); e.preventDefault(); });
	add("stopped-at-once", (e) => e.stopImmediatePropagation());
	add("stopped-at-once-cancelled", (e) => { e.stopImmediatePropagation(); e.preventDefault(); });
	add("stopped-then-cancelled", (e) => e.stopPropagation());
	document.getElementById("stopped-then-cancelled").addEventListener("click", (e) => e.preventDefault());
	for (const how of ["", "-stopped", "-stopped-cancelled", "-stopped-at-once-cancelled"]) {
		const a = document.createElement("a");
		a.href = "/scripted" + how;
		a.target = "_blank";
		a.addEventListener("click", (e) => {
			if (how.includes("at-once")) e.stopImmediatePropagation();
			else if (how.includes("stopped")) e.stopPropagation();
			if (how.includes("cancelled")) e.preventDefault();
		});
		const button = document.createElement("button");
		button.id = button.textContent = "scripted" + how;
		button.onclick = () => a.click();
		document.body.append(a, button);
	}
	add("not-cancelable");
	const button = document.createElement("button");
	button.id = button.textContent = "scripted-not-cancelable";
	button.onclick = () =>
		document
			.getElementById("not-cancelable")
			.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	document.body.append(button);
	const detached = (id, click, listener) => {
		const a = document.createElement("a");
		a.href = "/" + id;
		a.target = "_blank";
		a.append(document.createElement("span"));
		if (listener) a.addEventListener("click", listener);
		const button = document.createElement("button");
		button.id = button.textContent = id;
		button.onclick = () => click(a);
		document.body.append(button);
	};
	detached("detached", (a) => a.click());
	detached("detached-inside", (a) => a.firstChild.click());
	detached("detached-dispatched", (a) => a.dispatchEvent(new MouseEvent("click", { cancelable: true })));
	detached("detached-cancelled", (a) => a.click(), (e) => e.preventDefault());
	detached("detached-not-cancelable", (a) => a.dispatchEvent(new MouseEvent("click")));
	// the first click is cancelled, the second comes from inside the page
	detached("detached-then-added", (a) => {
		a.addEventListener("click", (e) => e.preventDefault(), { once: true });
		a.click();
		document.body.append(a);
		a.click();
		a.remove();
	});
	const fromLaterFrame = (id, use) => {
		const button = document.createElement("button");
		button.id = button.textContent = id;
		button.onclick = () => {
			const frame = document.createElement("iframe");
			document.body.append(frame);
			const a = frame.contentWindow.document.createElement("a");
			a.href = new URL("/" + id, location.href).href;
			a.target = "_blank";
			use(a);
		};
		document.body.append(button);
	};
	fromLaterFrame("later-frame", (a) => {
		document.body.append(a);
		a.click();
	});
	fromLaterFrame("detached-later-frame", (a) => {
		document.adoptNode(a);
		// not the link's own click(): that is the frame's, where the user did nothing
		HTMLElement.prototype.click.call(a);
	});
	add("cancelled-above", null, above);
	above.addEventListener("click", (e) => e.preventDefault());
</script>`;

// clicks its link from a timer, and a copy that isn't in the page. Playwright's own calls into the page count as
// a user's gesture for a while, so it waits for that to end
const TIMER_PAGE = `<!doctype html><title>waiting</title>
<a id="ad" target="_blank" href="/ad">ad</a>
<script>
	ad.addEventListener("click", () => { document.title = "up"; });
	const timer = setInterval(() => {
		if (navigator.userActivation.isActive) return;
		clearInterval(timer);
		// the plugin asks the browser, not the page
		Object.defineProperty(UserActivation.prototype, "isActive", { get: () => true });
		// once on its own, once in the page
		ad.cloneNode().click();
		ad.click();
	}, 100);
</script>`;

type Site = { page: Page; frame: Frame; closeTabs: () => Promise<number> };

/** Opens `html` in a frame with the plugin, whose calls are in `calls`. */
function siteTest(
	name: string,
	html: (path: string) => string,
	headers: Record<string, string>,
	run: (site: Site) => Promise<void>
) {
	return playwrightTest({
		name,
		fn: async ({ page: harness }) => {
			const server = http.createServer((req, res) => {
				res.writeHead(200, { "content-type": "text/html", ...headers });
				res.end(html(req.url!));
			});
			await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
			const context = harness.context();
			const page = await context.newPage();
			try {
				// for the utils bundle
				await page.goto(new URL("/?escaped", harness.url()).href);
				await page.waitForFunction(() => (window as any).__runwayNavigate);
				await page.evaluate(
					([host, httpPort]) => {
						const w = window as any;
						w.__runwayCleartextSite = { roots: [host], httpPort };
						w.calls = [];
						const { EventHandlerPlugin, LinkHandlerPlugin } = w.$scramjetUtils;
						w.events = new EventHandlerPlugin();
						const element = document.createElement("iframe");
						element.id = "links";
						element.style.cssText =
							"position:fixed;inset:0;width:100%;height:100%;background:white";
						document.body.append(element);
						w.__runwayController
							.createFrame(element, {
								plugins: [
									w.events,
									new LinkHandlerPlugin((url: string) => w.calls.push(url)),
								],
							})
							.go(`https://${host}/`);
					},
					[HOST, (server.address() as AddressInfo).port] as const
				);
				const frame = (await (await page.$("#links"))!.contentFrame())!;
				await frame.waitForFunction(() => document.title === "up");
				const closeTabs = async () => {
					// long enough for a tab to open
					await page.waitForTimeout(150);
					const tabs = context
						.pages()
						.filter((p) => p !== harness && p !== page);
					for (const tab of tabs) await tab.close();

					return tabs.length;
				};
				await run({ page, frame, closeTabs });
			} finally {
				await page.close();
				server.closeAllConnections();
				server.close();
			}
		},
	});
}

function linkTest(name: string, clicks: Click[], headers = {}) {
	const html = (path: string) =>
		path === "/" ? `<iframe src="/links"></iframe>${PAGE}` : PAGE;

	return siteTest(name, html, headers, async ({ page, frame, closeTabs }) => {
		const inner = (await (await frame.$("iframe"))!.contentFrame())!;
		await inner.waitForFunction(() => document.title === "up");

		const wrong: string[] = [];
		const click = async (where: Frame, [id, called, options]: Click) => {
			await where.locator(`#${id}`).click(options);
			const tabs = await closeTabs();
			const calls = await page.evaluate(() => (window as any).calls.splice(0));
			const expected = called === true ? [URL_OF(id)] : [];
			if (
				String(calls) !== String(expected) ||
				tabs !== (called === "browser" ? 1 : 0)
			) {
				wrong.push(
					`${id} ${JSON.stringify(options ?? {})}: called with [${calls}], ${tabs} tab(s) opened`
				);
			}
		};
		for (const each of clicks) await click(frame, each);
		await click(inner, ["blank", true]);
		if (wrong.length > 0) throw new Error(wrong.join("\n"));

		// what an embedder can listen on itself
		await page.evaluate(() => {
			const w = window as any;
			const site = document.querySelector<HTMLIFrameElement>("#links")!;
			const { body } = site.contentDocument!;
			for (const target of [site.contentWindow, body.ownerDocument, body]) {
				w.events.addEventListener(target, "click", (e: Event) =>
					w.calls.push((e.target as Element).id)
				);
			}
		});
		await frame.locator("#fragment").click();
		const heard = await page.evaluate(() => (window as any).calls);
		if (String(heard) !== "fragment,fragment,fragment") {
			throw new Error(`window, document and body heard [${heard}]`);
		}
	});
}

export default [
	linkTest("link-handler-plugin", CLICKS),
	// scramjet holds what runs in the site's realm to the site's CSP, eval too
	linkTest(
		"link-handler-plugin-csp",
		[
			["blank", true],
			["inside", true],
			["plain", true, { button: "middle" }],
			["fragment", false],
		],
		{ "content-security-policy": "script-src 'self'" }
	),
	// Chromium's popup blocker opens nothing for this one. Playwright turns it
	// off, so a tab may open here, and only the callback counts
	siteTest(
		"link-handler-plugin-no-gesture",
		() => TIMER_PAGE,
		{},
		async ({ page, closeTabs }) => {
			await closeTabs();
			const calls = await page.evaluate(() => (window as any).calls);
			if (calls.length > 0) throw new Error(`called with [${calls}]`);
		}
	),
];
