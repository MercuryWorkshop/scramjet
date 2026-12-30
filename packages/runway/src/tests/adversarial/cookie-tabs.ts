import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Frame, Page } from "playwright";
import { playwrightTest } from "../../testcommon.ts";

// Two proxy pages open in one browser, each with a controller and a jar of its
// own, that share one store. Neither may lose or undo what the other did.

type Tab = { page: Page; frame: Frame };

type Tabs = {
	/** Opens a proxy page, with the test's site in its frame. */
	open: () => Promise<Tab>;
	/** A page of the proxy's origin with no controller. */
	plain: () => Promise<Page>;
	/** Keeps every tab from reading or writing stored cookies until called. */
	lockStore: () => Promise<() => Promise<void>>;
	url: string;
};

const tabsTest = (name: string, fn: (tabs: Tabs) => Promise<void>) =>
	playwrightTest({
		name,
		fn: async ({ page: harness }) => {
			const host = `${name}.test`;
			const url = `https://${host}/`;
			const server = http.createServer((req, res) => {
				const { pathname, searchParams } = new URL(req.url!, url);
				if (pathname === "/echo") return res.end(req.headers.cookie ?? "");
				res.writeHead(200, {
					"content-type": "text/html",
					"set-cookie": searchParams.getAll("set"),
				});
				res.end("<!doctype html><title>up</title>");
			});
			await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
			const httpPort = (server.address() as AddressInfo).port;
			const pages: Page[] = [];
			const newPage = async (path: string) => {
				const page = await harness.context().newPage();
				pages.push(page);
				await page.goto(new URL(path, harness.url()).href);
				return page;
			};
			const plain = () => newPage("/runway-fetch-transport.js");
			try {
				await fn({
					url,
					plain,
					open: async () => {
						const page = await newPage("/");
						await page.waitForFunction(() => (window as any).__runwayNavigate);
						await page.evaluate(
							([host, httpPort, url]) => {
								(window as any).__runwayCleartextSite = {
									roots: [host],
									httpPort,
								};
								(window as any).__runwayNavigate(url);
							},
							[host, httpPort, url] as const
						);
						const frame = (await (await page.$("#testframe"))!.contentFrame())!;
						await frame.waitForFunction(() => document.title === "up");
						return { page, frame };
					},
					lockStore: async () => {
						const page = await plain();
						await page.evaluate(
							() =>
								new Promise<void>((resolve, reject) => {
									const open = indexedDB.open("__scramjet_controller", 1);
									open.onerror = () => reject(open.error);
									open.onsuccess = () => {
										const store = open.result
											.transaction("state", "readwrite")
											.objectStore("state");
										const spin = () => {
											store.get("cookies").onsuccess = () => {
												resolve();
												if (!(window as any).unlock) spin();
											};
										};
										spin();
									};
								})
						);
						return () => page.evaluate(() => void ((window as any).unlock = 1));
					},
				});
			} finally {
				await Promise.all(pages.map((page) => page.close()));
				server.closeAllConnections();
				server.close();
			}
		},
	});

const sent = ({ frame }: Tab) =>
	frame.evaluate(async () => (await fetch("/echo")).text());

const byScript = ({ frame }: Tab, cookie: string) =>
	frame.evaluate((cookie) => void (document.cookie = cookie), cookie);

/** Resolves when the request is on its way: its answer may wait for the store. */
const byHeader = ({ frame }: Tab, cookie: string) =>
	frame.evaluate((cookie) => {
		void fetch(`/?set=${encodeURIComponent(cookie)}`);
	}, cookie);

/** Polls: how soon one tab hears of another's change is not promised. */
async function expectSent(tab: Tab, expected: string, when: string) {
	const sorted = (cookies: string) => cookies.split("; ").sort().join("; ");
	let got = "";
	for (let i = 0; i < 30; i++) {
		got = await sent(tab);
		if (sorted(got) === sorted(expected)) return;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(`${when}: sent "${got}", expected "${expected}"`);
}

/** In both tabs, and in two opened after they are closed. */
async function expectEverywhere(tabs: Tabs, open: Tab[], expected: string) {
	for (const [i, tab] of open.entries())
		await expectSent(tab, expected, `tab ${i + 1}`);
	for (const { page } of open) await page.close();
	await expectSent(await tabs.open(), expected, "tab 1, opened again");
	await expectSent(await tabs.open(), expected, "tab 2, opened again");
}

/** Both tabs have made their change before either can store it. */
const atOnce = (
	name: string,
	change: (one: Tab, two: Tab) => Promise<void>,
	expected: string
) =>
	tabsTest(name, async (tabs) => {
		const [one, two] = [await tabs.open(), await tabs.open()];
		await byScript(one, "had=1; Path=/");
		await expectSent(two, "had=1", "before");
		const unlock = await tabs.lockStore();
		await change(one, two);
		await new Promise((r) => setTimeout(r, 500));
		await unlock();
		await expectEverywhere(tabs, [one, two], expected);
	});

/**
 * Stores a jar the way controllers did before each cookie had a record, beside
 * what is there or, for an update from such a controller, in place of it.
 */
const storeWholeJar = (
	page: Page,
	cookies: object[],
	beside: "beside" | "alone"
) =>
	page.evaluate(
		([cookies, beside]) =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open("__scramjet_controller", 1);
				open.onupgradeneeded = () => {
					open.result.createObjectStore("state");
				};
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const jar = Object.fromEntries(
						cookies.map((c: any) => [`${c.domain}@${c.path}@${c.name}`, c])
					);
					const transaction = open.result.transaction("state", "readwrite");
					if (beside === "alone") transaction.objectStore("state").clear();
					transaction.objectStore("state").put(
						{
							updatedAt: Date.now() + 1000,
							cookies: JSON.stringify(jar),
						},
						"cookies"
					);
					transaction.oncomplete = () => {
						open.result.close();
						resolve();
					};
				};
			}),
		[cookies, beside] as const
	);

const oldCookie = (url: string, name: string, value: string) => ({
	name,
	value,
	path: "/",
	domain: `.${new URL(url).hostname}`,
	hostOnly: true,
	sameSite: "lax",
	created: Date.now() - 60_000,
});

export default [
	atOnce(
		"cookie-tabs-script",
		async (one, two) => {
			await byScript(one, "a=1; Path=/");
			await byScript(two, "b=1; Path=/");
		},
		"had=1; a=1; b=1"
	),
	atOnce(
		"cookie-tabs-header",
		async (one, two) => {
			await byHeader(one, "a=1; Path=/");
			await byHeader(two, "b=1; Path=/");
		},
		"had=1; a=1; b=1"
	),
	atOnce(
		"cookie-tabs-delete",
		async (one, two) => {
			await byScript(one, "had=; Path=/; Max-Age=0");
			await byScript(two, "b=1; Path=/");
		},
		"b=1"
	),

	// the second tab writes, and is kept busy, so that it stores its cookie only
	// after the first tab has cleared all of them
	tabsTest("cookie-tabs-clear-against-late-write", async (tabs) => {
		const [one, two] = [await tabs.open(), await tabs.open()];
		await byScript(one, "had=1; Path=/");
		await expectSent(two, "had=1", "before");
		let busy = true;
		const late = two.page
			.evaluate((url) => {
				const { cookieJar, persistCookies } = (window as any)
					.__runwayController;
				cookieJar.setCookies("late=1; Path=/", new URL(url));
				void persistCookies.call((window as any).__runwayController);
				const until = Date.now() + 3000;
				while (Date.now() < until);
			}, tabs.url)
			.then(() => (busy = false));
		await new Promise((r) => setTimeout(r, 500));
		await one.page.evaluate(async () => {
			(window as any).__runwayController.cookieJar.clear();
			await (window as any).__runwayController.persistCookies();
		});
		if (!busy) throw new Error("the write was not late");
		await late;
		await byScript(two, "after=1; Path=/");
		await expectEverywhere(tabs, [one, two], "after=1");
	}),

	// a clock set back an hour between two writes of one cookie
	tabsTest("cookie-tabs-clock-set-back", async (tabs) => {
		const [one, two] = [await tabs.open(), await tabs.open()];
		await byScript(one, "a=older; Path=/");
		await expectSent(two, "a=older", "before");
		await two.page.evaluate(() => {
			const now = Date.now;
			Date.now = () => now() - 3_600_000;
		});
		await byScript(two, "a=newer; Path=/");
		await expectEverywhere(tabs, [one, two], "a=newer");
	}),

	// a response with Set-Cookie waits until its cookie is stored, and must not
	// wait for all that are written meanwhile
	tabsTest("cookie-tabs-stored-while-others-are-written", async (tabs) => {
		const one = await tabs.open();
		const stored = await one.page.evaluate(async (url) => {
			const controller = (window as any).__runwayController;
			let i = 0;
			const write = () =>
				controller.cookieJar.setCookies(`a=${i++}; Path=/`, new URL(url));
			const { port1, port2 } = new MessageChannel();
			port1.onmessage = () => {
				write();
				port2.postMessage(0);
			};
			write();
			port2.postMessage(0);
			const stored = await Promise.race([
				controller.persistCookies().then(() => true),
				new Promise((r) => setTimeout(r, 5000, false)),
			]);
			port1.close();
			return stored;
		}, tabs.url);
		if (!stored) throw new Error("not stored in 5 s");
	}),

	tabsTest("cookie-tabs-order-kept", async (tabs) => {
		const one = await tabs.open();
		const cookies = ["z=1", "a=1", "m=1"];
		await one.frame.evaluate(async (cookies) => {
			const query = cookies.map((c) => `set=${encodeURIComponent(c)}`);
			await fetch(`/?${query.join("&")}`);
		}, cookies);
		await one.page.evaluate(() =>
			(window as any).__runwayController.persistCookies()
		);
		await one.page.close();
		const got = await sent(await tabs.open());
		if (got !== cookies.join("; ")) throw new Error(`sent "${got}"`);
	}),

	tabsTest("cookie-tabs-whole-jar-taken-over", async (tabs) => {
		const cookies = [
			oldCookie(tabs.url, "z", "1"),
			oldCookie(tabs.url, "a", "1"),
		];
		await storeWholeJar(await tabs.plain(), cookies, "alone");
		const [one, two] = [await tabs.open(), await tabs.open()];
		const got = await sent(one);
		if (got !== "z=1; a=1") throw new Error(`sent "${got}"`);
		await expectEverywhere(tabs, [one, two], "z=1; a=1");
	}),

	// a tab still open with an older controller goes on storing its whole jar
	tabsTest("cookie-tabs-older-controller-still-open", async (tabs) => {
		const one = await tabs.open();
		await byScript(one, "a=new; Path=/");
		await byScript(one, "gone=1; Path=/");
		await byScript(one, "gone=; Path=/; Max-Age=0");
		await expectSent(one, "a=new", "before");
		await one.page.evaluate(() =>
			(window as any).__runwayController.persistCookies()
		);
		const cookies = [
			oldCookie(tabs.url, "a", "old"),
			oldCookie(tabs.url, "gone", "1"),
			oldCookie(tabs.url, "b", "theirs"),
		];
		await storeWholeJar(await tabs.plain(), cookies, "beside");
		await one.page.close();
		await expectEverywhere(tabs, [await tabs.open()], "a=new; b=theirs");
	}),
];
