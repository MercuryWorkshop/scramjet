import { playwrightTest } from "../testcommon.ts";

// The controller tells core which scripts are ours by where they are served.
// These two are at other addresses than usual, and the site is one page.
const site = `<!doctype html><script>
let stack;
new Request({ toString() { stack = new Error().stack; return "/x"; } });
window.result = performance.getEntriesByType("resource").map((e) => e.name)
	.concat(stack.split("\\n")).filter((line) => /scramjet|controller/.test(line));
</script>`;

export default [
	playwrightTest({
		name: "masked-files-follow-their-paths",
		fn: async ({ page }) => {
			await page.evaluate(async (site) => {
				const w = window as any;
				const controller = new w.$scramjetController.Controller({
					...w.__runwayController.init,
					transport: {
						ready: true,
						init: async () => {},
						request: async () => ({
							body: site,
							headers: [["content-type", "text/html"]],
							status: 200,
							statusText: "OK",
						}),
					},
					config: {
						scramjetPath: "/scramjet/scramjet.js?elsewhere",
						injectPath: "/controller/controller.inject.js?elsewhere",
					},
				});
				await controller.ready;
				const el = document.createElement("iframe");
				el.id = "masked";
				document.body.append(el);
				controller.createFrame(el).go("https://masked.test/");
			}, site);
			const el = (await page.$("#masked"))!;
			try {
				const frame = (await el.contentFrame())!;
				await frame.waitForFunction(() => (window as any).result);
				const got = await frame.evaluate(() => (window as any).result);
				if (got.length) throw new Error(`the page sees ${got.join()}`);
			} finally {
				await el.evaluate((el) => el.remove());
			}
		},
	}),
];
