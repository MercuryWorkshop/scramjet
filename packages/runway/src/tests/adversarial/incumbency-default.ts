import { playwrightTest, serverTest } from "../../testcommon.ts";

// The default `incumbency` is "auto", which the controller replaces by what the
// engine can do: `pst` in Chromium. Falling back to `lazystamp` there breaks
// nothing loudly, it only attributes fewer calls, so it is asked for by name.

// only `pst` installs this one, and the stamp modes install `callfn` instead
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
	// for an embedder that uses core without the controller and skips
	// `resolveFlags`: no script would be rewritten, so it gets no handler
	playwrightTest({
		name: "incumbency-unresolved-auto-is-refused",
		fn: async ({ page }) => {
			const got = await page.evaluate(() => {
				const { ScramjetFetchHandler, defaultConfig } = (window as any)
					.$scramjet;
				try {
					new ScramjetFetchHandler({ context: { config: defaultConfig } });

					return "constructed";
				} catch (e) {
					return (e as Error).message;
				}
			});
			if (!got.includes("resolveFlags")) throw new Error(`got: ${got}`);
		},
	}),
	playwrightTest({
		name: "incumbency-default-resolved-by-controller",
		fn: async ({ page }) => {
			const got = await page.evaluate(() => {
				const { __runwayController: controller, $scramjet } = window as any;
				const frame = (flags?: object) =>
					controller.createFrame(document.createElement("iframe"), { flags })
						.scramjetConfig.flags.incumbency;

				return {
					core: $scramjet.defaultConfig.flags.incumbency,
					coreDev: $scramjet.defaultConfigDev.flags.incumbency,
					controller: controller.scramjetConfig.flags.incumbency,
					frame: frame(),
					frameOtherFlag: frame({ sourcemaps: false }),
					frameDefaults: frame({ ...$scramjet.defaultConfig.flags }),
					framePst: frame({ incumbency: "pst" }),
					frameStamp: frame({ incumbency: "stamp" }),
					frameLazystamp: frame({ incumbency: "lazystamp" }),
					frameNone: frame({ incumbency: "none" }),
				};
			});
			const want = {
				core: "auto",
				coreDev: "auto",
				controller: "pst",
				frame: "pst",
				frameOtherFlag: "pst",
				frameDefaults: "pst",
				framePst: "pst",
				frameStamp: "stamp",
				frameLazystamp: "lazystamp",
				frameNone: "none",
			};
			if (JSON.stringify(got) !== JSON.stringify(want)) {
				throw new Error(`got ${JSON.stringify(got)}`);
			}
		},
	}),
];
