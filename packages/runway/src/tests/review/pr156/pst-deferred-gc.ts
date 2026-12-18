import http from "node:http";
import { playwrightTest } from "../../../testcommon.ts";

// PR #156 review probes that need CDP (a forced GC) or read the client's box,
// so they are timing-sensitive in parallel runs and stay opt-in (RUNWAY_REVIEW=1).

// --- codex #1: pending CallSites keep page objects alive -------------------
// each page makes 20 objects of 1MB that only one kind of rewritten code
// touches, drops them, and checks after a forced GC how many survived
const retainPages: Record<string, string> = {
	handler: `for (let i = 0; i < 20; i++) {
		const el = document.createElement("button");
		el.setAttribute("onclick", "void this");
		el.payload = new Uint8Array(1 << 20);
		document.body.appendChild(el);
		el.click();
		el.remove();
		__refs.push(new WeakRef(el));
	}`,
	// eval code's receiver is its caller's
	eval: `for (let i = 0; i < 20; i++) {
		const o = { payload: new Uint8Array(1 << 20) };
		(function () { eval("0"); }).call(o);
		__refs.push(new WeakRef(o));
	}`,
	// KNOWN FAILURE, pre-existing: 75282df8 (before #156) keeps these alive
	// too, so whatever holds them isn't the deferred registration. An attribute
	// handler taken off its element, its name cleared, and called bare
	"extracted-handler": `for (let i = 0; i < 20; i++) {
		const el = document.createElement("button");
		el.setAttribute("onclick", "void 0");
		const fn = el.onclick;
		Object.defineProperty(fn, "name", { value: "" });
		fn.payload = new Uint8Array(1 << 20);
		__refs.push(new WeakRef(fn));
		fn();
	}`,
	// KNOWN FAILURE, left on purpose (#156 review round 2): a page that puts
	// its own formatter in with defineProperty sees the CallSites a top-level
	// script registers with, and data it hangs on them lives as long as the
	// registration is pending. Closing it means not reading frames through a
	// page's formatter at all, which is more than the case is worth. A formatter
	// that annotates genuine frames with page data, then a script that
	// registers while it is installed
	"annotated-callsite": `let payload = { p: new Uint8Array(16 << 20) };
	__refs.push(new WeakRef(payload));
	Object.defineProperty(Error, "prepareStackTrace", {
		configurable: true,
		value(_e, sites) { for (const s of sites) s.metadata = payload; return sites; },
	});
	</script><script>
	delete Error.prepareStackTrace;
	payload = null;`,
	// a Function body's receiver and arguments
	function: `for (let i = 0; i < 20; i++) {
		const o = { payload: new Uint8Array(1 << 20) };
		const a = { payload: new Uint8Array(1 << 20) };
		new Function("a", "return 0").call(o, a);
		__refs.push(new WeakRef(o), new WeakRef(a));
	}`,
};

async function withServer<T>(html: string, fn: (port: number) => Promise<T>) {
	const server = http.createServer((_req, res) => {
		res.setHeader("Content-Type", "text/html");
		res.end(html);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	try {
		return await fn((server.address() as any).port);
	} finally {
		server.close();
	}
}

/** `expr` evaluated in whichever frame of `p` has set `window.__ready` */
async function inReadyFrame(p: any, expr: string) {
	// polled: a loaded machine can take seconds to get a proxied page ready
	for (let tries = 0; tries < 80; tries++) {
		for (const f of p.frames()) {
			const v = await f
				.evaluate(
					(e: string) => ((window as any).__ready ? (0, eval)(e) : undefined),
					expr
				)
				.catch(() => undefined);
			if (v !== undefined) return v;
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	throw new Error("page not found");
}

async function gc(p: any) {
	const cdp = await p.context().newCDPSession(p);
	for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
	await cdp.detach();
}

const retention = Object.entries(retainPages).map(([kind, body]) =>
	playwrightTest({
		name: `pr156-pst-retain-${kind}`,
		fn: async ({ page, navigate }) => {
			const html = `<!doctype html><body><script>window.__refs = [];
${body}
window.__ready = true;</script>`;
			const alive = "__refs.filter((r) => r.deref()).length";
			await withServer(html, async (port) => {
				const bare = await page.context().newPage();
				await bare.goto(`http://localhost:${port}/`);
				await bare.waitForFunction(() => (window as any).__ready);
				await gc(bare);
				const bareAlive = await inReadyFrame(bare, alive);
				await bare.close();

				await navigate(`http://localhost:${port}/`);
				await page.waitForTimeout(1500);
				await gc(page);
				const sjAlive = await inReadyFrame(page, alive);
				console.log(
					`[pr156-retain-${kind}] bare alive=${bareAlive} scramjet alive=${sjAlive}`
				);
				if (sjAlive !== bareAlive)
					throw new Error(
						`scramjet keeps ${sjAlive} objects alive, bare ${bareAlive}`
					);
			});
		},
	})
);

// --- the deferral itself: a document's top-level scripts are still pending
// after load (not hashed), and nothing else is. Scramjet-only: it reads the
// client's box
const DEFER_HTML = `<!doctype html><body>
<script>window.a = 1;</script>
<script src="/ext.js"></script>
<script type="module">window.m = 1;</script>
<button onclick="void 0" id=b></button>
<script>
b.click(); eval("0"); new Function("return 0")();
setTimeout(() => { window.__ready = true; }, 200);
</script>`;
const deferral = playwrightTest({
	name: "pr156-pst-defers-toplevel-only",
	fn: async ({ page, navigate }) => {
		const server = http.createServer((req, res) => {
			if (req.url === "/ext.js") {
				res.setHeader("Content-Type", "text/javascript");
				res.end("window.e = 1;");
				return;
			}
			res.setHeader("Content-Type", "text/html");
			res.end(DEFER_HTML);
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		try {
			await navigate(`http://localhost:${(server.address() as any).port}/`);
			await page.waitForTimeout(1500);
			const got = await inReadyFrame(
				page,
				`(() => {
					const c = document[Symbol.for(${JSON.stringify("scramjet client global")})];
					const box = c.box;
					const pending = Object.keys(box.scriptpending).map((k) => k.split("/").pop() + ":" + box.scriptpending[k].length);
					return JSON.stringify({ pending, hashed: Object.keys(box.scripthashes).length });
				})()`
			);
			console.log(`[pr156-defer] ${got}`);
			const { pending, hashed } = JSON.parse(got);
			// 3 inline (incl. the module's) on the document's name, 1 external
			const total = pending.reduce(
				(n: number, p: string) => n + Number(p.split(":").pop()),
				0
			);
			if (total < 4)
				throw new Error(`only ${total} top-level scripts deferred: ${got}`);
			if (hashed < 3)
				throw new Error(`handler/eval/Function not hashed eagerly: ${got}`);
		} finally {
			server.close();
		}
	},
});

export default [...retention, deferral];
