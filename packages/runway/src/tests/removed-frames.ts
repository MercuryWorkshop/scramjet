import http from "node:http";
import { playwrightTest, type TestContext } from "../testcommon.ts";

const pages: Record<string, string> = {
	"/": `<!doctype html><body><script src="/send.js"></script><script>window.ready = true</script>`,
	"/sender": `<!doctype html><script src="/send.js"></script>`,
	"/receiver": `<!doctype html><script>
		addEventListener("message", (e) => { window.fromPage = e.source === parent; });
	</script>`,
	"/child": `<!doctype html><body><script src="/shared.js"></script><script>
		const page = parent;
		window.post = () => page.postMessage("hello", "*");
	</script>`,
	// cacheable, so the page and its frame get one copy, with one ID
	"/send.js": "function send(to) { to.postMessage('hi', '*'); }",
	"/shared.js": "function shared() { return location.href; }",
};

/** Runs `inPage` in a proxied page, collects garbage, and returns `after`. */
async function acrossCollection<T>(
	{ page, navigate }: TestContext,
	inPage: () => Promise<void>,
	after: () => T | Promise<T>
): Promise<T> {
	const server = http.createServer((req, res) => {
		const path = req.url!.split("?")[0];
		const type = path.endsWith(".js") ? "text/javascript" : "text/html";
		res.writeHead(200, {
			"Content-Type": type,
			"Cache-Control": path === "/send.js" ? "max-age=600" : "no-cache",
		});
		res.end(pages[path]);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

	try {
		await navigate(`http://localhost:${(server.address() as any).port}/`);
		const element = await page.waitForSelector("#testframe");
		const frame = (await element.contentFrame())!;
		await frame.waitForFunction(() => (window as any).ready);

		await frame.evaluate(inPage);
		await page.waitForTimeout(300);
		const cdp = await page.context().newCDPSession(page);
		for (let i = 0; i < 4; i++) {
			await cdp.send("HeapProfiler.collectGarbage");
			await page.waitForTimeout(50);
		}

		return await frame.evaluate(after);
	} finally {
		server.close();
	}
}

export default [
	playwrightTest({
		name: "removed-frames-are-freed",
		fn: async (ctx) => {
			const alive = await acrossCollection(
				ctx,
				async () => {
					const refs: Record<string, WeakRef<Document>> = {};
					(window as any).refs = refs;
					const add = async (name: string, src?: string) => {
						const frame = document.createElement("iframe");
						const loaded = new Promise((r) => (frame.onload = r));
						if (src) frame.src = src;
						document.body.append(frame);
						if (src) await loaded;
						refs[name] = new WeakRef(frame.contentWindow!.document);

						return frame;
					};

					(await add("blank")).remove();

					const written = await add("written");
					written.contentDocument!.write("<script>window.x = 1</script>");
					written.remove();

					(await add("loaded", "/child?1")).remove();

					const navigated = await add("navigated", "/child?2");
					const loaded = new Promise((r) => (navigated.onload = r));
					navigated.src = "/child?3";
					await loaded;
				},
				() => {
					const { refs } = window as any;

					return Object.keys(refs).filter((name) => refs[name].deref());
				}
			);
			if (alive.length) throw new Error(`still alive: ${alive.join(", ")}`);
		},
	}),
	playwrightTest({
		name: "removed-frames-leave-what-is-used",
		fn: async (ctx) => {
			const got = await acrossCollection(
				ctx,
				async () => {
					const add = async () => {
						const frame = document.createElement("iframe");
						const loaded = new Promise((r) => (frame.onload = r));
						frame.src = "/child";
						document.body.append(frame);
						await loaded;

						return frame;
					};
					const w = window as any;
					w.stays = await add();

					const removed = await add();
					w.shared = (removed.contentWindow as any).shared;
					w.element = removed.contentDocument!.body;
					removed.remove();

					// only its message is kept
					const sender = await add();
					const event = new Promise((r) => (window.onmessage = r));
					(sender.contentWindow as any).post();
					w.event = await event;
					w.source = new WeakRef(sender.contentWindow!);
					sender.remove();

					// nothing of the last frame to run the shared script is kept
					(await add()).remove();
				},
				() => {
					const w = window as any;
					const { shared, element, event } = w;
					element.innerHTML = '<a href="/x">x</a>';
					history.pushState.call(
						w.stays.contentWindow.history,
						0,
						"",
						"/moved"
					);

					return {
						"a function's source": shared.toString(),
						"a function's realm": new URL(shared()).pathname,
						"an element": element.firstChild.getAttribute("href"),
						"a message's source":
							event.source !== null && event.source === w.source.deref(),
						"a shared script's source": w.stays.contentWindow.shared.toString(),
						"a frame's history":
							w.stays.contentWindow.location.href.includes("moved"),
						"an instance check": URL.createObjectURL(
							new w.stays.contentWindow.Blob(["x"])
						).slice(0, 5),
					};
				}
			);
			const source = "function shared() { return location.href; }";
			const expected = {
				"a function's source": source,
				"a function's realm": "/child",
				"an element": "/x",
				"a message's source": true,
				"a shared script's source": source,
				"a frame's history": true,
				"an instance check": "blob:",
			};
			if (JSON.stringify(got) !== JSON.stringify(expected)) {
				throw new Error(JSON.stringify(got, null, 2));
			}
		},
	}),
	playwrightTest({
		name: "removed-frames-shared-script",
		fn: async (ctx) => {
			const fromPage = await acrossCollection(
				ctx,
				async () => {
					const add = async (src: string) => {
						const frame = document.createElement("iframe");
						const loaded = new Promise((r) => (frame.onload = r));
						frame.src = src;
						document.body.append(frame);
						await loaded;

						return frame;
					};
					(window as any).receiver = (await add("/receiver")).contentWindow;
					(await add("/sender")).remove();
				},
				async () => {
					const { send, receiver } = window as any;
					send(receiver);
					await new Promise((r) => setTimeout(r, 200));

					return receiver.fromPage;
				}
			);
			if (fromPage !== true) throw new Error(`from the page: ${fromPage}`);
		},
	}),
];
