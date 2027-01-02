import { playwrightTest } from "../testcommon.ts";

// `go()` right after `new Controller`, as `initBootstrap()` has it. Nothing
// orders the frame's request and the message that tells the worker about the
// controller, so these hold the message back.

type Setup = {
	/** a base prefix no other test has: the worker remembers them */
	prefix: string;
	worker: ServiceWorker;
};

function goTest(
	name: string,
	/** runs in the harness page; what it returns is the page that should load */
	fn: (w: any) => Promise<string>
) {
	return playwrightTest({
		name: `go-waits-${name}`,
		fn: async ({ page }) => {
			await page.evaluate(() => {
				const w = window as any;
				w.goWaits = {
					requests: [],
					/** `serviceworker`, with what it is sent held back for `ms` */
					late(worker: ServiceWorker, ms: number) {
						worker.postMessage = (...args: any) => {
							setTimeout(() => {
								delete (worker as any).postMessage;
								(worker.postMessage as any)(...args);
							}, ms);
						};
						return worker;
					},
					/** a worker for `scope` that replaces the one before */
					async register(scope: string, version: number) {
						const registration = await navigator.serviceWorker.register(
							`/sw.js?${version}`,
							{ scope }
						);
						const worker = registration.installing!;
						await new Promise<void>((resolve) => {
							worker.addEventListener("statechange", () => {
								if (worker.state === "activated") resolve();
							});
						});
						return worker;
					},
					frame({ prefix, worker }: Setup) {
						const controller = new w.$scramjetController.Controller({
							serviceworker: worker,
							transport: {
								ready: true,
								init: async () => {},
								request: async (url: URL) => {
									w.goWaits.requests.push(url.pathname);
									return {
										body: `<!doctype html><p>site ${url.pathname}`,
										headers: [["content-type", "text/html"]],
										status: 200,
										statusText: "OK",
									};
								},
							},
							config: { prefix },
						});
						const element = document.createElement("iframe");
						element.id = "go-waits";
						document.body.append(element);
						return controller.createFrame(element);
					},
				};
			});
			try {
				const path = await page.evaluate(
					`(${fn.toString()})(window)` as any as () => Promise<string>
				);
				const shown = () =>
					page.evaluate(
						() =>
							document.querySelector<HTMLIFrameElement>("#go-waits")!
								.contentDocument?.body?.textContent
					);
				const end = Date.now() + 5000;
				let text = await shown();
				while (!text && Date.now() < end) {
					await page.waitForTimeout(25);
					text = await shown();
				}
				if (text !== `site ${path}`) {
					throw new Error(`the frame shows ${JSON.stringify(text)}`);
				}
				const requests = await page.evaluate(
					() => (window as any).goWaits.requests
				);
				if (requests.join() !== path) {
					throw new Error(`requested ${requests.join()}`);
				}
			} finally {
				await page.evaluate(async () => {
					document.querySelector("#go-waits")?.remove();
					for (const r of await navigator.serviceWorker.getRegistrations()) {
						if (new URL(r.scope).pathname !== "/") await r.unregister();
					}
				});
			}
		},
	});
}

export default [
	goTest("for-the-worker", async ({ goWaits }) => {
		const frame = goWaits.frame({
			prefix: "/go-waits/worker/",
			worker: goWaits.late(navigator.serviceWorker.controller, 100),
		});
		frame.go("https://go.test/first");
		frame.go("https://go.test/last");
		return "/last";
	}),
	goTest("worker-was-replaced", async ({ goWaits }) => {
		const scope = "/go-waits/was/";
		const worker = await goWaits.register(scope, 1);
		await goWaits.register(scope, 2);
		goWaits.frame({ prefix: scope, worker }).go("https://go.test/");
		return "/";
	}),
	goTest("worker-is-replaced", async ({ goWaits }) => {
		const scope = "/go-waits/is/";
		const worker = goWaits.late(await goWaits.register(scope, 1), 60000);
		goWaits.frame({ prefix: scope, worker }).go("https://go.test/");
		await goWaits.register(scope, 2);
		return "/";
	}),
];
