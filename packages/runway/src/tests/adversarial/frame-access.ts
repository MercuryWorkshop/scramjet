import http from "node:http";
import { listen, playwrightTest } from "../../testcommon.ts";

// A page can reach a frame's window without reading `contentWindow`. What it
// asks for from there may fail, but it may not go to the site directly.

const gif = Buffer.from(
	"R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==",
	"base64"
);

/**
 * `js` runs in a page of the site and calls `ask` with the window it reaches,
 * which makes two fetches and writes an image.
 */
const reached = (how: string, js: string) =>
	playwrightTest({
		name: `frame-access-${how}`,
		timeoutMs: 15000,
		fn: async ({ page, navigate }) => {
			const direct: string[] = [];
			let done: (outcome: string | null) => void;
			const finished = new Promise<string | null>((r) => (done = r));
			const server = http.createServer((req, res) => {
				const { pathname, searchParams } = new URL(req.url!, "http://x");
				if (req.headers["x-direct"]) direct.push(pathname);
				res.writeHead(200, { "content-type": "text/html" });
				res.end(pathname === "/" ? site : "");
				if (pathname === "/done") done(searchParams.get("outcome"));
			});
			const origin = `http://127.0.0.1:${await listen(server)}`;
			const site = `<!doctype html><body><script>
				let outcome = "did not ask";
				const ask = (w) => {
					w.fetch("${origin}/fetch").catch(() => {});
					w.fetch.call(window, "${origin}/fetch-on-page").catch(() => {});
					w.document.write('<img src="${origin}/img">');
					outcome = "asked";
				};
				const add = (html) => document.body.insertAdjacentHTML("beforeend", html);
				addEventListener("load", async () => {
					try { await (async () => { ${js} })(); } catch (e) { outcome = e; }
					setTimeout(() => fetch("${origin}/done?outcome=" + outcome), 300);
				});
			</script>`;
			// marks what the browser itself sends there
			await page.route(`${origin}/**`, (route) =>
				route.continue({
					headers: { ...route.request().headers(), "x-direct": "1" },
				})
			);
			try {
				await navigate(`${origin}/`);
				const outcome = await finished;
				if (outcome !== "asked") throw new Error(`the page: ${outcome}`);
				if (direct.length) throw new Error(`past the proxy: ${direct}`);
			} finally {
				server.closeAllConnections();
				server.close();
			}
		},
	});

export default [
	reached("index", `add("<iframe></iframe>"); ask(frames[0]);`),
	reached("window-index", `add("<iframe></iframe>"); ask(window[0]);`),
	reached(
		"name",
		`const f = document.createElement("iframe"); f.name = "named";
		document.body.append(f); ask(frames["named"]);`
	),
	reached(
		"window-name",
		`add('<iframe name="named" src="about:blank"></iframe>');
		ask(window["named"]);`
	),
	reached(
		"script-beside-it",
		`const parts = document.createDocumentFragment();
		const script = document.createElement("script");
		script.textContent = "ask(frames[0])";
		parts.append(document.createElement("iframe"), script);
		document.body.append(parts);`
	),
	reached(
		"inside-a-frame",
		`add("<iframe></iframe>"); const inner = frames[0].document;
		inner.body.append(inner.createElement("iframe"));
		ask(frames[0].frames[0]);`
	),
	reached(
		"after-its-page-loaded",
		`const f = document.createElement("iframe"); document.body.append(f);
		await new Promise((r) => { f.onload = r; f.src = "/child"; });
		const inner = f.contentDocument;
		inner.body.append(inner.createElement("iframe"));
		ask(frames[0].frames[0]);`
	),
	reached(
		"after-open",
		`document.open(); document.write("<body><iframe></iframe>");
		document.close(); ask(frames[0]);`
	),
	reached(
		"after-write",
		`document.write("<body><iframe></iframe>"); document.close();
		ask(frames[0]);`
	),
	reached(
		"frameset",
		`document.write('<frameset cols="*"><frame></frameset>'); document.close();
		ask(frames[0]);`
	),
	reached(
		"page-stops-the-event",
		`const stop = (e) => e.stopImmediatePropagation();
		window.addEventListener("load", stop, true);
		document.addEventListener("load", stop, true);
		add("<iframe></iframe>"); ask(frames[0]);`
	),
	playwrightTest({
		name: "frame-access-only-blank-frames-are-hooked",
		fn: async ({ page, navigate }) => {
			const server = http.createServer((req, res) => {
				const pixel = req.url!.startsWith("/pixel");
				res.writeHead(200, {
					"content-type": pixel ? "image/gif" : "text/html",
				});
				res.end(pixel ? gif : "<body>");
			});
			try {
				await navigate(`http://127.0.0.1:${await listen(server)}/`);
				const element = await page.waitForSelector("#testframe");
				const frame = (await element.contentFrame())!;
				await frame.waitForFunction(
					() => Symbol.for("scramjet client global") in window && document.body
				);
				const hooked = await frame.evaluate(async () => {
					const isHooked = (index: number) =>
						Symbol.for("scramjet client global") in window[index];
					document.body.append(document.createElement("iframe"));
					const pixel = document.createElement("iframe");
					pixel.src = "/pixel";
					document.body.append(pixel);
					await new Promise((r) => (pixel.onload = r));
					const before = [isHooked(0), isHooked(1)];
					void pixel.contentWindow;

					return [...before, isHooked(1)].join();
				});
				if (hooked !== "true,false,true") throw new Error(hooked);
			} finally {
				server.closeAllConnections();
				server.close();
			}
		},
	}),
];
