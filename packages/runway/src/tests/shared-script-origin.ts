import http from "node:http";
import { playwrightTest, type TestContext } from "../testcommon.ts";

// cacheable, so that documents of one origin run one copy of it
const SEND = "function send(to) { to.postMessage('hi', '*'); }";
const FRAME = `<!doctype html><script src="/send.js"></script><script>
	addEventListener("message", () => send(parent));
</script>`;

const serve = async () => {
	const server = http.createServer((req, res) => {
		const isScript = req.url === "/send.js";
		res.writeHead(200, {
			"Content-Type": isScript ? "text/javascript" : "text/html",
			"Cache-Control": isScript ? "max-age=600" : "no-cache",
		});
		if (isScript) res.end(SEND);
		else if (req.url === "/frame") res.end(FRAME);
		else res.end("<!doctype html><body><script>window.ready = 1</script>");
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

	return {
		origin: `http://localhost:${(server.address() as any).port}`,
		close: () => server.close(),
	};
};

/**
 * Two documents run one copy of a script, then the first posts to the page with
 * it. `inPage` is given the origin of another site, and answers with the origin
 * the message arrived with.
 */
const sharedScriptTest = (
	name: string,
	inPage: (other: string) => Promise<string>,
	expected: (other: string) => string
) =>
	playwrightTest({
		name: `shared-script-${name}`,
		fn: async ({ page, navigate }: TestContext) => {
			const [site, other] = await Promise.all([serve(), serve()]);
			try {
				await navigate(site.origin + "/");
				const element = await page.waitForSelector("#testframe");
				const frame = (await element.contentFrame())!;
				await frame.waitForFunction(() => (window as any).ready);
				await frame.evaluate(() => {
					Object.assign(window, {
						addFrame: async (src: string, sandbox?: string) => {
							const el = document.createElement("iframe");
							if (sandbox) el.setAttribute("sandbox", sandbox);
							const loaded = new Promise((r) => (el.onload = r));
							el.src = src;
							document.body.append(el);
							await loaded;

							return el;
						},
						askToSend: (el: HTMLIFrameElement) =>
							new Promise((r) => {
								addEventListener("message", (e) => r(e.origin), { once: true });
								el.contentWindow!.postMessage("go", "*");
							}),
					});
				});

				const got = await frame.evaluate(inPage, other.origin);
				const want = expected(other.origin);
				if (got !== want) {
					throw new Error(`${got}, not ${want}; the page is ${site.origin}`);
				}
			} finally {
				site.close();
				other.close();
			}
		},
	});

export default [
	sharedScriptTest(
		"after-a-refresh",
		async (other) => {
			const { addFrame, askToSend } = window as any;
			const sender = await addFrame(other + "/frame");
			const gone = await addFrame(other + "/frame");
			const navigated = new Promise((r) => (gone.onload = r));
			gone.src = other + "/";
			await navigated;

			return askToSend(sender);
		},
		(other) => other
	),
];
