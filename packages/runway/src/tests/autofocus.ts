import http from "http";
import { listen, playwrightTest, type TestContext } from "../testcommon.ts";

const html = (body: string) => `<!doctype html><body>${body}</body>`;
const field = `<input id="field" autofocus>`;
const tall = `<div style="height: 5000px"></div>`;

// The frame has the focus before the page opens, as after an address and Enter
// in a frontend that hands it over. The browser's own autofocus stays out then.
// Playwright makes the harness page itself always report the focus, so what
// happens while something outside the frame has it is not tested here.
const autofocusTest = (
	name: string,
	pages: Record<string, string>,
	check: (ctx: {
		open: (path: string) => Promise<void>;
		evaluate: <T>(fn: () => T) => Promise<T>;
		focused: (selector: string) => Promise<void>;
		page: TestContext["page"];
		frame: TestContext["frame"];
	}) => Promise<void>
) =>
	playwrightTest({
		name: `autofocus-${name}`,
		fn: async ({ page, frame, navigate }) => {
			const server = http.createServer((req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				const script = path.endsWith(".js");
				res.setHeader("Content-Type", script ? "text/javascript" : "text/html");
				res.setHeader("Cache-Control", "no-store");
				setTimeout(() => res.end(pages[path]), script ? 1000 : 0);
			});
			const port = await listen(server);

			try {
				await page.locator("#testframe").focus();
				await check({
					page,
					frame,
					open: (path) => navigate(`http://localhost:${port}${path}`),
					evaluate: (fn) => frame.locator("html").evaluate(fn),
					focused: (selector) =>
						frame
							.locator(`${selector}:focus`)
							.waitFor({ state: "attached", timeout: 5000 }),
				});
			} finally {
				server.close();
			}
		},
	});

const assertEqual = (what: string, actual: unknown, expected: unknown) => {
	if (actual !== expected) {
		throw new Error(`${what}: expected ${expected}, got ${actual}`);
	}
};

export default [
	autofocusTest(
		"first-field-that-can-have-it",
		{
			"/": html(`<input disabled autofocus><input hidden autofocus>
				<input id="usable" autofocus><input autofocus>`),
		},
		async ({ open, focused }) => {
			await open("/");
			await focused("#usable");
		}
	),
	autofocusTest(
		"page-replaced-the-methods",
		{
			"/": html(`${field}<script>
				HTMLElement.prototype.focus = () => {};
				Document.prototype.hasFocus = () => false;
				Object.defineProperty(NodeList.prototype, "length", { get: () => 0 });
			</script>`),
		},
		async ({ open, focused }) => {
			await open("/");
			await focused("#field");
		}
	),
	autofocusTest(
		"once-and-before-a-deferred-script",
		{
			"/": html(`${field}<script defer src="/blur.js"></script>`),
			"/blur.js": `
				window.had = document.activeElement.id;
				document.activeElement.blur();
				addEventListener("load", () => setTimeout(() => {
					document.body.id = "later";
				}, 300));`,
		},
		async ({ open, frame, evaluate }) => {
			await open("/");
			await frame.locator("body#later").waitFor({ timeout: 8000 });
			assertEqual(
				"had the focus, has it",
				await evaluate(
					() => `${(window as any).had}, ${document.activeElement?.localName}`
				),
				"field, body"
			);
		}
	),
	autofocusTest(
		"not-a-hidden-field-when-it-is-shown",
		{
			"/": html(`<div id="box" hidden>${field}</div>
				<script src="/show.js"></script>`),
			"/show.js": `
				document.querySelector("#box").hidden = false;
				addEventListener("load", () => setTimeout(() => {
					document.body.id = "later";
				}, 300));`,
		},
		async ({ open, frame, evaluate }) => {
			await open("/");
			await frame.locator("body#later").waitFor({ timeout: 8000 });
			assertEqual(
				"has the focus",
				await evaluate(() => document.activeElement?.localName),
				"body"
			);
		}
	),
	autofocusTest(
		"back-keeps-the-place",
		{
			"/": html(`${field}${tall}<a href="/next">next</a>${tall}`),
			"/next": html(`<p id="next">next</p>`),
		},
		async ({ open, page, frame, evaluate, focused }) => {
			await open("/");
			await focused("#field");
			// scrolls down to the link
			await frame.locator("a").click();
			await frame.locator("#next").waitFor();
			await evaluate(() => history.back());
			await frame.locator("a").waitFor();
			await page.waitForTimeout(500);
			assertEqual("scrolled", await evaluate(() => scrollY > 1000), true);
		}
	),
	// the browser knows the target only once it has parsed the page, so the field
	// comes after that
	autofocusTest(
		"not-with-a-target",
		{
			"/": html(`<p id="target">here</p><script async src="/slow.js"></script>
				<script>
					window.focused = 0;
					addEventListener("focusin", () => window.focused++);
					requestAnimationFrame(function wait() {
						if (!document.querySelector(":target")) requestAnimationFrame(wait);
						else document.body.insertAdjacentHTML("beforeend", \`${field}\`);
					});
				</script>`),
			"/slow.js": `addEventListener("load", () => { document.body.id = "loaded"; });`,
		},
		async ({ open, page, frame, evaluate }) => {
			await open("/#target");
			await frame.locator("body#loaded #field").waitFor({ timeout: 8000 });
			await page.waitForTimeout(300);
			assertEqual(
				"times the field had the focus",
				await evaluate(() => (window as any).focused),
				0
			);
		}
	),
];
