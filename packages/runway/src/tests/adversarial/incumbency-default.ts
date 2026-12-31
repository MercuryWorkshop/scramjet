import { playwrightTest, serverTest } from "../../testcommon.ts";

// Left out, `incumbency` is the first the engine can do: "pst" in Chromium.
// Falling back to "lazystamp" there breaks nothing loudly, it only attributes
// fewer calls, so it is asked for by name.

// only "pst" installs this one, and the stamps install `callfn` instead
const mode = `[typeof $scramjet$registerrealm, typeof $scramjet$call].join()`;

export default [
	serverTest({
		name: "incumbency-default-reaches-realms-as-pst",
		scramjetOnly: true,
		start: async (server) => {
			server.on("request", (req, res) => {
				const worker = req.url!.startsWith("/worker.js");
				res.writeHead(200, {
					"Content-Type": worker ? "text/javascript" : "text/html",
				});
				if (worker) res.end(`postMessage(${mode})`);
				else if (req.url!.startsWith("/child"))
					res.end(
						`<!doctype html><script>parent.postMessage(${mode}, "*")</script>`
					);
				else
					res.end(`<!doctype html><script>
const workerMode = (type) => new Promise((resolve, reject) => {
	const worker = new Worker("/worker.js", { type });
	worker.onmessage = (e) => resolve(e.data);
	worker.onerror = (e) => reject(new Error(e.message));
});
const frameMode = () => new Promise((resolve) => {
	addEventListener("message", (e) => resolve(e.data), { once: true });
	document.documentElement.appendChild(Object.assign(document.createElement("iframe"), { src: "/child" }));
});
runTest(async () => {
	assertEqual(${mode}, "function,undefined", "page");
	assertEqual(await frameMode(), "function,undefined", "frame");
	assertEqual(await workerMode("classic"), "function,undefined", "classic worker");
	assertEqual(await workerMode("module"), "function,undefined", "module worker");
}, true);
</script>`);
			});
		},
	}),
	playwrightTest({
		name: "incumbency-default-settled-by-controller",
		fn: async ({ page }) => {
			const got = await page.evaluate(() => {
				const { __runwayController: controller, $scramjet } = window as any;
				const { defaultConfig, devOptions, settleConfig } = $scramjet;
				const frame = (scramjet?: object) =>
					controller.createFrame(document.createElement("iframe"), { scramjet })
						.scramjetConfig.strategies.incumbency;

				return {
					core: settleConfig({}, defaultConfig).strategies.incumbency,
					coreDev: settleConfig(devOptions, defaultConfig).strategies
						.incumbency,
					controller: controller.scramjetConfig.strategies.incumbency,
					frame: frame(),
					frameOther: frame({ strategies: { functionSource: "none" } }),
					framePst: frame({ strategies: { incumbency: "pst" } }),
					frameStamp: frame({ strategies: { incumbency: "stamp" } }),
				};
			});
			const want = {
				core: "pst",
				coreDev: "pst",
				controller: "pst",
				frame: "pst",
				frameOther: "pst",
				framePst: "pst",
				frameStamp: "stamp",
			};
			if (JSON.stringify(got) !== JSON.stringify(want)) {
				throw new Error(`got ${JSON.stringify(got)}`);
			}
		},
	}),
];
