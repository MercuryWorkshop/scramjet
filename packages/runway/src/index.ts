import { glob, mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import { format, isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
import type { Page, Browser, BrowserContext } from "playwright";
import v8toIstanbul from "v8-to-istanbul";
import istanbulCoverage from "istanbul-lib-coverage";
import {
	runwayCleartextHttpsHostList,
	runwayCleartextSiteForHarness,
	runwayTestTargetUrl,
	type Test,
} from "./testcommon.ts";
import { setupRunwayPageBindings } from "./cdp-page.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Node-side output raised while a test runs (its servers, fixtures, start and
 * stop) is held here and printed inside that test's result block, so parallel
 * workers can't interleave it with each other's results or leave it
 * unattributed. Request handlers inherit the context of the `listen()` call.
 */
const testOutput = new AsyncLocalStorage<string[]>();
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
	const original = console[level].bind(console);
	console[level] = (...args: unknown[]) => {
		const buffer = testOutput.getStore();
		if (buffer) buffer.push(format(...args));
		else original(...args);
	};
}

/** Print a block of lines with a single write, so it can't be split by another worker's output. */
function writeBlock(
	lines: Array<string | null | undefined | false>,
	stream: NodeJS.WriteStream = process.stdout
) {
	stream.write(
		lines.filter((line) => line != null && line !== false).join("\n") + "\n"
	);
}

/** What `promise` settles to, or "timeout" when that takes longer than `ms`. */
async function within<T>(
	promise: Promise<T>,
	ms: number
): Promise<T | "timeout"> {
	let timer: NodeJS.Timeout;
	const timeout = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Exit once everything written so far has been flushed; plain `process.exit` can drop the tail of piped output. */
async function exit(code: number): Promise<never> {
	await Promise.all(
		[process.stdout, process.stderr].map(
			(stream) =>
				new Promise<void>((resolve) => stream.write("", () => resolve()))
		)
	);
	process.exit(code);
}

// Check if running in GitHub Actions
const isGitHubActions = process.env.GITHUB_ACTIONS === "true";

// GitHub Actions annotation helpers
/** A GitHub Actions error annotation line, or null outside Actions. */
function ghaError(message: string, file?: string, line?: number) {
	if (!isGitHubActions) return null;
	const params = [file && `file=${file}`, line && `line=${line}`]
		.filter(Boolean)
		.join(",");
	return `::error ${params}::${message.replace(/\n/g, "%0A")}`;
}

/** The heading for a group of output lines, opening a group under GitHub Actions. */
function ghaGroup(name: string) {
	return isGitHubActions ? `::group::${name}` : name;
}

function ghaEndGroup() {
	return isGitHubActions ? "::endgroup::" : null;
}

type TestResult = {
	status: "pass" | "fail";
	message?: string;
	details?: any;
};

type TestRunResult = {
	test: Test;
	result: TestResult | { status: "error"; message: string };
	duration: number;
};

type ExpectedFailingTestsFile = {
	tests: string[];
};

type HarnessKind = "scramjet" | "bare";

type ConsistencyIssue = {
	label: string;
	scramjet?: any;
	bare?: any;
	reason: string;
};

function createConsistencyTracker(requireBoth: boolean) {
	const entries = new Map<
		string,
		{
			values: Partial<Record<HarnessKind, any>>;
			promise: Promise<void>;
			resolve: () => void;
			settled: boolean;
		}
	>();
	const issues: ConsistencyIssue[] = [];

	const getEntry = (label: string) => {
		let entry = entries.get(label);
		if (!entry) {
			let resolve!: () => void;
			const promise = new Promise<void>((res) => {
				resolve = res;
			});
			entry = {
				values: {},
				promise,
				resolve,
				settled: false,
			};
			entries.set(label, entry);
		}
		return entry;
	};

	const handle = async (source: HarnessKind, label: string, value: any) => {
		if (!requireBoth) return;
		const safeLabel = label || "default";
		const entry = getEntry(safeLabel);
		entry.values[source] = value;

		if (
			!entry.settled &&
			"scramjet" in entry.values &&
			"bare" in entry.values
		) {
			const scramjetValue = entry.values.scramjet;
			const bareValue = entry.values.bare;
			if (!isDeepStrictEqual(scramjetValue, bareValue)) {
				entry.settled = true;
				issues.push({
					label: safeLabel,
					scramjet: scramjetValue,
					bare: bareValue,
					reason: "Values differ",
				});
				entry.resolve();
			} else {
				entry.settled = true;
				entry.resolve();
			}
		}
		return entry.promise;
	};

	const finalize = async (timeout: number) => {
		if (!requireBoth) return { status: "pass" as const };
		const promises = [...entries.values()].map((entry) => entry.promise);
		if (promises.length === 0) return { status: "pass" as const };

		let timedOut = false;
		try {
			await Promise.race([
				Promise.allSettled(promises),
				new Promise<void>((_, reject) => {
					setTimeout(() => {
						timedOut = true;
						reject(new Error("Consistency checks timed out"));
					}, timeout);
				}),
			]);
		} catch {
			// handled below
		}

		if (timedOut) {
			for (const [label, entry] of entries) {
				if (!entry.settled) {
					issues.push({
						label,
						scramjet: entry.values.scramjet,
						bare: entry.values.bare,
						reason: "Timed out waiting for both values",
					});
				}
			}
		}

		if (issues.length > 0) {
			return {
				status: "fail" as const,
				message: `assertConsistent failed (${issues.length} mismatch${
					issues.length === 1 ? "" : "es"
				})`,
				details: issues,
			};
		}

		return { status: "pass" as const };
	};

	return { handle, finalize };
}

async function discoverTests(): Promise<Test[]> {
	const omitWpt = process.env.OMIT_WPT === "1";
	const includeReview = process.env.RUNWAY_REVIEW === "1";
	const testFiles = glob("**/*.ts", {
		cwd: path.join(__dirname, "tests"),
	});

	const tests: Test[] = [];
	for await (const file of testFiles) {
		if (omitWpt && file.startsWith("wpt/")) {
			continue;
		}
		// tests/review/ holds the repro probes from past reviews (sweeps of live
		// sites, perf and memory probes among them), so it is opt-in
		if (!includeReview && file.startsWith("review/")) {
			continue;
		}
		const fullPath = path.join(__dirname, "tests", file);
		const module = await import(fullPath);
		if (module.default) {
			// Handle both single test and array of tests
			if (Array.isArray(module.default)) {
				tests.push(...module.default);
			} else {
				tests.push(module.default);
			}
		}
	}
	return tests;
}

async function loadExpectedFailingTests(
	filePath: string
): Promise<Set<string>> {
	try {
		const raw = await readFile(filePath, "utf-8");
		const parsed = JSON.parse(raw) as ExpectedFailingTestsFile | string[];
		if (Array.isArray(parsed)) {
			return new Set(parsed.filter((value) => typeof value === "string"));
		}
		if (parsed && Array.isArray(parsed.tests)) {
			return new Set(parsed.tests.filter((value) => typeof value === "string"));
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
	}
	return new Set();
}

async function writeExpectedFailingTests(
	filePath: string,
	tests: string[]
): Promise<void> {
	const payload: ExpectedFailingTestsFile = {
		tests: [...tests].sort(),
	};
	await writeFile(filePath, JSON.stringify(payload, null, 2) + "\n", "utf-8");
}

async function createTestPage(
	browser: Browser,
	options: {
		name: HarnessKind;
		onConsistent?: (
			source: HarnessKind,
			label: string,
			value: any
		) => Promise<void>;
		collectCoverage?: boolean;
		installBindings?: boolean;
	}
): Promise<{
	page: Page;
	context: BrowserContext;
	waitForResult: (timeout: number, runwayToken?: string) => Promise<TestResult>;
	cancelWaitForResult: () => void;
	getOkCount: () => number;
	watchPage: (otherPage: Page) => () => void;
	cleanup: () => Promise<void>;
}> {
	const context: BrowserContext = await browser.newContext({
		ignoreHTTPSErrors: true,
	});
	const page = await context.newPage();
	if (options.collectCoverage) {
		await page.coverage.startJSCoverage({
			resetOnNavigation: false,
			reportAnonymousScripts: true,
		});
	}

	let resolveResult: (result: TestResult) => void;
	let timeoutId: NodeJS.Timeout | null = null;
	let resultPromise: Promise<TestResult>;
	let okCount = 0;
	let expectedRunwayToken: string | undefined;
	// Whether a test currently owns this page. Uncaught errors are only charged
	// to a test while it's armed; see the `pageerror` handler below.
	let armed = false;

	const resetPromise = () => {
		resultPromise = new Promise<TestResult>((resolve) => {
			resolveResult = resolve;
		});
		okCount = 0;
	};
	resetPromise();

	const settle = (result: TestResult) => {
		if (timeoutId) clearTimeout(timeoutId);
		armed = false;
		resolveResult(result);
		resetPromise();
	};

	const onBindingCalled = (event: { name: string; payload: string }) => {
		const { name, payload } = event;
		if (!payload) return;
		let data: any;
		try {
			data = JSON.parse(payload);
		} catch {
			data = { message: payload, label: "default", value: payload };
		}
		if (
			expectedRunwayToken &&
			"__runwayToken" in data &&
			data.__runwayToken !== expectedRunwayToken
		) {
			return;
		}

		if (name === "__testPass") {
			settle({
				status: "pass",
				message: data.message,
				details: data.details,
			});
		} else if (name === "__testFail") {
			settle({
				status: "fail",
				message: data.message,
				details: data.details,
			});
		} else if (name === "__testConsistent") {
			if (options.onConsistent) {
				options.onConsistent(options.name, data.label, data.value);
			}
		} else if (name === "__testOk") {
			okCount++;
		}
	};

	const bindingHandle =
		options.installBindings === false
			? { dispose: () => {} }
			: await setupRunwayPageBindings(page, onBindingCalled);

	if (options.installBindings !== false) {
		page.on("pageerror", (error) => {
			// `pageerror` carries no frame attribution, so an error can only be
			// blamed on a test that currently owns the page. Anything raised
			// between tests belongs to a document we've already torn down.
			if (!armed) return;
			settle({
				status: "fail",
				message: `Uncaught error: ${error.message}`,
				details: error.stack,
			});
		});
	}

	return {
		page,
		context,
		waitForResult: (timeout: number, runwayToken?: string) => {
			expectedRunwayToken = runwayToken;
			armed = true;
			timeoutId = setTimeout(() => {
				settle({
					status: "fail",
					message: `Test timed out after ${timeout}ms`,
				});
			}, timeout);
			return resultPromise;
		},
		cancelWaitForResult: () => {
			if (timeoutId) {
				clearTimeout(timeoutId);
				timeoutId = null;
			}
			expectedRunwayToken = undefined;
			armed = false;
			resetPromise();
		},
		getOkCount: () => okCount,
		watchPage: (otherPage: Page) => {
			if (options.installBindings === false) {
				return () => {};
			}
			const onPageError = (error: Error) => {
				if (!armed) return;
				settle({
					status: "fail",
					message: `Uncaught error: ${error.message}`,
					details: error.stack,
				});
			};
			otherPage.on("pageerror", onPageError);
			return () => otherPage.off("pageerror", onPageError);
		},
		cleanup: async () => {
			if (timeoutId) clearTimeout(timeoutId);
			armed = false;
			bindingHandle.dispose();
			await context.close().catch(() => {});
		},
	};
}

/**
 * Blank the harness test iframe, destroying whatever document the previous
 * test left behind.
 *
 * Tearing a document down can raise late, asynchronous errors that have
 * nothing to do with the next test — a real site with an in-flight view
 * transition rejects it with "Transition was skipped" on unload, for
 * instance. Playwright reports those through `pageerror`, which carries no
 * frame attribution, so whichever test happened to be armed at that moment
 * got blamed. Unloading here means the teardown lands while the page is
 * unarmed and the errors are dropped.
 */
async function resetTestFrame(page: Page) {
	if (page.isClosed()) return;
	await page
		.evaluate(
			() =>
				new Promise<void>((resolve) => {
					const iframe = document.getElementById(
						"testframe"
					) as HTMLIFrameElement | null;
					// No previous document to tear down.
					if (!iframe || iframe.getAttribute("src") === "about:blank") {
						resolve();
						return;
					}
					let settled = false;
					const finish = () => {
						if (settled) return;
						settled = true;
						// Yield a task so that an unhandled rejection queued by the
						// outgoing document is reported before we hand the page to
						// the next test.
						setTimeout(resolve, 0);
					};
					iframe.addEventListener("load", finish, { once: true });
					// Never let a frame that won't fire `load` stall the run.
					setTimeout(finish, 2000);
					iframe.src = "about:blank";
				})
		)
		.catch(() => {});
}

async function syncRunwayCleartextHarness(page: Page, test: Test) {
	const hosts = runwayCleartextHttpsHostList(test);
	const site = runwayCleartextSiteForHarness(test);
	await page.evaluate(
		(payload: {
			hosts: string[];
			site: { roots: string[]; httpPort: number } | null;
		}) => {
			(window as any).__runwayCleartextHttpsHosts = payload.hosts;
			(window as any).__runwayCleartextSite = payload.site;
		},
		{ hosts, site }
	);
}

async function runTestOnHarness(
	page: Page,
	context: BrowserContext,
	waitForResult: (timeout: number, runwayToken?: string) => Promise<TestResult>,
	cancelWaitForResult: () => void,
	getOkCount: () => number,
	watchPage: (otherPage: Page) => () => void,
	test: Test,
	serverResult: Promise<TestResult> | null,
	timeout: number = 30000
): Promise<TestResult> {
	// Must happen before this test arms the page, so that anything the previous
	// document emits on the way out isn't charged to this test.
	await resetTestFrame(page);
	await syncRunwayCleartextHarness(page, test);
	await page.evaluate(
		({ mode, debugTrampolines }) => {
			const harness = window as any;
			const config = harness.__runwayController?.scramjetConfig;
			if (!config) return;
			if (!harness.__runwayIncumbencyDefaults) {
				harness.__runwayIncumbencyDefaults = {
					mode: config.flags.incumbency,
					debugTrampolines: config.flags.debugTrampolines,
				};
			}
			const defaults = harness.__runwayIncumbencyDefaults;
			config.flags.incumbency = mode ?? defaults.mode;
			config.flags.debugTrampolines =
				debugTrampolines ?? defaults.debugTrampolines;
		},
		{
			mode: test.incumbencyMode,
			debugTrampolines: test.debugTrampolines,
		}
	);

	try {
		const warmProxiedUrl = async (url: string) => {
			const proxiedUrl = await page.evaluate((targetUrl) => {
				if (typeof (window as any).__runwayGetProxiedUrl === "function") {
					return (window as any).__runwayGetProxiedUrl(targetUrl);
				}
				return "";
			}, url);

			if (!proxiedUrl) return;

			await page.evaluate(
				async ({ url, timeout }) => {
					const controller = new AbortController();
					const timeoutId = setTimeout(() => controller.abort(), timeout);
					try {
						const response = await fetch(url, {
							signal: controller.signal,
						});
						if (!response.ok) {
							throw new Error(`Warm fetch failed with ${response.status}`);
						}
						await response.body?.cancel().catch(() => {});
					} catch (error) {
						if (error instanceof DOMException && error.name === "AbortError") {
							return;
						}
						throw error;
					} finally {
						clearTimeout(timeoutId);
					}
				},
				{ url: proxiedUrl, timeout: Math.min(timeout, 5000) }
			);
		};

		// Handle playwright tests (tests that control the browser directly)
		if (test.playwrightFn) {
			const frame = page.frameLocator("#testframe");
			const navigate = async (url: string) => {
				await page.evaluate((u) => {
					(window as any).__runwayNavigate(u);
				}, url);
			};

			try {
				await test.playwrightFn({ page, frame, navigate });
				return { status: "pass" };
			} catch (error) {
				return {
					status: "fail",
					message: error instanceof Error ? error.message : String(error),
					details: error instanceof Error ? error.stack : undefined,
				};
			}
		}

		const runwayToken = crypto.randomUUID();
		const testUrl = test.topLevelScramjet
			? runwayTestTargetUrl(test)
			: appendRunwayToken(
					runwayTestTargetUrl(test),
					runwayToken,
					test.name.startsWith("wpt-")
				);
		const harnessResultPromise = waitForResult(
			timeout,
			test.topLevelScramjet ? undefined : runwayToken
		);
		let result: TestResult;
		let topLevelPage: Page | null = null;
		let stopWatchingTopLevelPage: (() => void) | null = null;
		let topLevelNavigationPromise: Promise<void> | null = null;
		if (test.topLevelScramjet) {
			const proxiedUrl = await page.evaluate((url) => {
				if (typeof (window as any).__runwayGetProxiedUrl === "function") {
					return (window as any).__runwayGetProxiedUrl(url);
				}
				(window as any).__runwayNavigate(url);
				const iframe = document.getElementById(
					"testframe"
				) as HTMLIFrameElement | null;
				return iframe?.src || "";
			}, testUrl);
			await page.evaluate(
				async ({ url, timeout }) => {
					const controller = new AbortController();
					const timeoutId = setTimeout(() => controller.abort(), timeout);
					try {
						const response = await fetch(url, {
							signal: controller.signal,
						});
						if (!response.ok) {
							throw new Error(`Warm fetch failed with ${response.status}`);
						}
						await response.body?.cancel().catch(() => {});
					} catch (error) {
						if (error instanceof DOMException && error.name === "AbortError") {
							return;
						}
						throw error;
					} finally {
						clearTimeout(timeoutId);
					}
				},
				{ url: proxiedUrl, timeout: Math.min(timeout, 5000) }
			);
			topLevelPage = await context.newPage();
			stopWatchingTopLevelPage = watchPage(topLevelPage);
			topLevelNavigationPromise = topLevelPage
				.goto(proxiedUrl, { waitUntil: "commit" })
				.then(() => {});
		} else {
			if (test.warmProxiedNavigation) {
				await warmProxiedUrl(testUrl);
			}
			await page.evaluate((url) => {
				// This function should be defined by the harness
				(window as any).__runwayNavigate(url);
			}, testUrl);
		}

		if (serverResult) {
			const raced = await Promise.race([
				harnessResultPromise.then((value) => ({
					source: "harness" as const,
					value,
				})),
				serverResult.then((value) => ({ source: "server" as const, value })),
				...(topLevelNavigationPromise
					? [
							topLevelNavigationPromise.then(
								() =>
									new Promise<never>(() => {
										// keep the race pending; completion is driven by pass/fail
									}),
								(error) => ({
									source: "navigation" as const,
									value: {
										status: "fail" as const,
										message:
											error instanceof Error ? error.message : String(error),
									},
								})
							),
						]
					: []),
			]);
			if (raced.source === "server") {
				cancelWaitForResult();
			}
			result = raced.value;
		} else {
			if (topLevelNavigationPromise) {
				const raced = await Promise.race([
					harnessResultPromise,
					topLevelNavigationPromise.then(
						() =>
							new Promise<never>(() => {
								// keep pending; pass/fail will resolve separately
							}),
						(error) => ({
							status: "fail" as const,
							message: error instanceof Error ? error.message : String(error),
						})
					),
				]);
				result = raced;
			} else {
				result = await harnessResultPromise;
			}
		}
		if (stopWatchingTopLevelPage) {
			stopWatchingTopLevelPage();
		}
		if (topLevelPage) {
			await topLevelPage.close().catch(() => {});
		}

		// Validate okCount if expectedOkCount is set
		if (result.status === "pass" && test.expectedOkCount !== undefined) {
			const actualOkCount = getOkCount();
			if (actualOkCount !== test.expectedOkCount) {
				return {
					status: "fail",
					message: `Expected ${test.expectedOkCount} ok() calls, but got ${actualOkCount}`,
					details: { expected: test.expectedOkCount, actual: actualOkCount },
				};
			}
		}

		return result;
	} finally {
		if (!page.isClosed())
			await page.evaluate(() => {
				const harness = window as any;
				const config = harness.__runwayController?.scramjetConfig;
				const defaults = harness.__runwayIncumbencyDefaults;
				if (!config || !defaults) return;
				config.flags.incumbency = defaults.mode;
				config.flags.debugTrampolines = defaults.debugTrampolines;
			});
	}
}

function appendRunwayToken(url: string, token: string, useQuery: boolean) {
	const parsed = new URL(url);
	if (useQuery) {
		parsed.searchParams.set("runway_token", token);
		return parsed.toString();
	}
	const hashParams = new URLSearchParams(
		parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash
	);
	hashParams.set("runway_token", token);
	parsed.hash = hashParams.toString();
	return parsed.toString();
}

// Main runner
async function main() {
	console.log("🚀 Starting Runway test runner\n");

	const args = process.argv.slice(2);
	const testFilters: string[] = [];
	let parallelArg: number | undefined;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (arg === "--parallel" || arg === "--parallelism" || arg === "-p") {
			const next = args[i + 1];
			if (next) {
				parallelArg = Number(next);
				i += 1;
			}
			continue;
		}
		if (arg.startsWith("--parallel=")) {
			parallelArg = Number(arg.split("=")[1]);
			continue;
		}
		// several filters select every test matching any of them
		testFilters.push(arg);
	}

	const allTests = await discoverTests();

	// Filter tests if a pattern is provided
	const testFilter = testFilters.length ? testFilters.join('", "') : undefined;
	const tests = testFilters.length
		? allTests.filter((t) => testFilters.some((f) => t.name.includes(f)))
		: allTests;
	const parallelism = Math.max(
		1,
		Number(process.env.RUNWAY_PARALLEL ?? parallelArg ?? 1)
	);
	const fastMode = process.env.RUNWAY_FAST === "1";
	const omitWpt = process.env.OMIT_WPT === "1";
	const updateFailingTests = process.env.RUNWAY_UPDATE_FAILING === "1";
	const failingTestsPath = path.join(__dirname, "..", "failing_tests.json");
	const runBareTests = !fastMode;

	if (testFilter) {
		console.log(`� Filter: "${testFilter}"`);
	}
	console.log(
		`�📋 Found ${tests.length} test(s)${testFilter ? ` (${allTests.length} total)` : ""}\n`
	);
	if (parallelism > 1) {
		console.log(`🧵 Parallel workers: ${parallelism}\n`);
	}
	if (fastMode) {
		console.log(
			"⚡ Fast mode: reusing one scramjet harness instance per worker and skipping bare tests\n"
		);
	}
	if (updateFailingTests) {
		console.log("📝 Updating failing_tests.json from current run\n");
	}
	if (omitWpt) {
		console.log("🚫 WPT tests omitted via OMIT_WPT=1\n");
	}

	if (tests.length === 0) {
		console.log(
			`❌ No tests found${testFilter ? ` matching "${testFilter}"` : ""}`
		);
		await exit(1);
	}

	const needsHarness = tests.some((test) => !test.directFn);
	const needsBareHarness =
		runBareTests && tests.some((test) => !test.directFn && !test.scramjetOnly);
	let scramjetUrl = "";
	let bareUrl = "";
	let browser: Browser | null = null;
	if (needsHarness) {
		// Start the harness servers
		const { startHarness, PORT: HARNESS_PORT } =
			await import("./harness/scramjet/index.ts");
		await startHarness();
		scramjetUrl = `http://localhost:${HARNESS_PORT}`;
		console.log(`📡 Scramjet harness running at ${scramjetUrl}`);
		if (needsBareHarness) {
			const { startBareHarness, BARE_PORT } =
				await import("./harness/bare/index.ts");
			await startBareHarness();
			bareUrl = `http://localhost:${BARE_PORT}`;
			console.log(`📡 Bare harness running at ${bareUrl}`);
		}
		console.log();

		browser = await chromium.launch({
			headless: process.env.HEADED !== "1",
			// a Chromium other than playwright's pinned one, for what only a
			// newer (or older) engine shows - e.g. RUNWAY_CHROMIUM=/usr/bin/chromium
			executablePath: process.env.RUNWAY_CHROMIUM || undefined,
		});
	} else {
		console.log("🧪 Direct tests only: skipping harness/browser startup\n");
	}

	// From here on, a test's own server throwing (a handler bug, a missing
	// fixture) would end the whole run; that test times out and fails
	// instead. The harness has had its chance to fail to listen by now.
	process.on("uncaughtException", (error) => {
		console.error("💥 uncaught exception in a test server:", error);
	});

	const coverageEnabled = process.env.SCRAMJET_COVERAGE === "1";
	const coverageEntries: Array<{
		url: string;
		functions: any;
		source?: string;
	}> = [];
	const flushCoverage = async (page: Page | null | undefined) => {
		if (!coverageEnabled || !page || page.isClosed()) return;
		try {
			const entries = await page.coverage.stopJSCoverage();
			coverageEntries.push(...entries);
		} catch {
			// ignore
		}
	};

	const results: TestRunResult[] = [];

	const ensureHarnessReady = async (page: Page, url: string, label: string) => {
		await page.goto(url);
		try {
			await page.waitForFunction(
				() => typeof (window as any).__runwayNavigate === "function",
				{ timeout: 30000 }
			);
		} catch {
			const statusText = await page.evaluate(() => {
				const el = document.getElementById("status");
				return el?.textContent || "";
			});
			writeBlock(
				[
					`\n💥 FATAL: ${label} harness failed to initialize: ${statusText}`,
					"   Check that scramjet is built and all dependencies are available.\n",
					ghaError(`Harness failed to initialize: ${label}: ${statusText}`),
				],
				process.stderr
			);
			await browser?.close();
			await exit(1);
		}
	};

	const queue = tests.slice();
	const takeTests = function* () {
		let test: Test | undefined;
		while ((test = queue.shift())) yield test;
	};

	const runTestsForWorker = async (workerId: number) => {
		let consistencyHandler: (
			source: HarnessKind,
			label: string,
			value: any
		) => Promise<void> = async () => {};
		const workerNeedsBare = needsBareHarness;
		const createPages = async (installScramjetBindings: boolean) => {
			if (!browser) {
				throw new Error("Browser is unavailable for harness-based tests");
			}
			return {
				scramjet: await createTestPage(browser, {
					name: "scramjet",
					onConsistent: (source, label, value) =>
						consistencyHandler(source, label, value),
					collectCoverage: coverageEnabled,
					installBindings: installScramjetBindings,
				}),
				bare: workerNeedsBare
					? await createTestPage(browser, {
							name: "bare",
							onConsistent: (source, label, value) =>
								consistencyHandler(source, label, value),
						})
					: null,
			};
		};
		let scramjetBindingsInstalled = true;
		let testPages = null as Awaited<ReturnType<typeof createPages>> | null;
		let needsReload = true;

		for (const test of takeTests()) {
			const runBareForTest = runBareTests && !test.scramjetOnly;
			const consistencyTracker = createConsistencyTracker(runBareForTest);
			consistencyHandler = consistencyTracker.handle;
			if (!test.directFn && !fastMode && test.reloadHarness) {
				needsReload = true;
			}

			const start = Date.now();
			const output: string[] = [];
			const running = testOutput.run(output, async () => {
				let result: TestResult | { status: "error"; message: string } | null =
					null;
				let started = false;
				try {
					if (test.directFn) {
						await test.directFn();
						result = { status: "pass" };
					} else {
						// Reload pages if needed (first run or after failure)
						const desiredScramjetBindings = fastMode
							? true
							: !test.topLevelScramjet;
						if (
							!testPages ||
							needsReload ||
							desiredScramjetBindings !== scramjetBindingsInstalled
						) {
							if (testPages) {
								if (!testPages.scramjet.page.isClosed()) {
									await flushCoverage(testPages.scramjet.page);
								}
								await Promise.all([
									testPages.scramjet.cleanup(),
									testPages.bare?.cleanup(),
								]);
							}
							scramjetBindingsInstalled = desiredScramjetBindings;
							testPages = await createPages(scramjetBindingsInstalled);
							await ensureHarnessReady(
								testPages.scramjet.page,
								scramjetUrl,
								"Scramjet"
							);
							if (testPages.bare) {
								await ensureHarnessReady(testPages.bare.page, bareUrl, "Bare");
							}
							needsReload = false;
						}

						let serverResult: Promise<TestResult> | null = null;
						let serverResultResolve: (result: TestResult) => void = () => {};

						if (!test.playwrightFn) {
							serverResult = new Promise<TestResult>((resolve) => {
								serverResultResolve = resolve;
							});
							await test.start({
								pass: async (message?: string, details?: any) =>
									serverResultResolve({ status: "pass", message, details }),
								fail: async (message?: string, details?: any) =>
									serverResultResolve({ status: "fail", message, details }),
							});
							started = true;
						}

						const scramjetPromise = runTestOnHarness(
							testPages.scramjet.page,
							testPages.scramjet.context,
							testPages.scramjet.waitForResult,
							testPages.scramjet.cancelWaitForResult,
							testPages.scramjet.getOkCount,
							testPages.scramjet.watchPage,
							test,
							serverResult,
							test.timeoutMs
						);
						const barePromise = runBareForTest
							? runTestOnHarness(
									testPages.bare!.page,
									testPages.bare!.context,
									testPages.bare!.waitForResult,
									testPages.bare!.cancelWaitForResult,
									testPages.bare!.getOkCount,
									testPages.bare!.watchPage,
									test,
									serverResult,
									test.timeoutMs
								)
							: null;

						const [scramjetResult, bareResult] = runBareForTest
							? await Promise.all([scramjetPromise, barePromise!])
							: [await scramjetPromise, null];

						let computedResult: TestResult;
						if (!runBareForTest) {
							computedResult = scramjetResult;
						} else if (
							scramjetResult.status !== "pass" ||
							bareResult!.status !== "pass"
						) {
							const failures: string[] = [];
							if (scramjetResult.status !== "pass") {
								failures.push(
									`scramjet: ${scramjetResult.message || scramjetResult.status}`
								);
							}
							if (bareResult!.status !== "pass") {
								failures.push(
									`bare: ${bareResult!.message || bareResult!.status}`
								);
							}
							computedResult = {
								status: "fail",
								message: failures.join(" | "),
								details: { scramjet: scramjetResult, bare: bareResult },
							};
						} else {
							// Both sides have finished, so every value either will send is
							// already in; the grace only covers bindings still in flight.
							const consistencyResult = await consistencyTracker.finalize(2000);
							computedResult =
								consistencyResult.status === "fail"
									? {
											status: "fail",
											message: consistencyResult.message,
											details: consistencyResult.details,
										}
									: { status: "pass" };
						}
						result = computedResult;
					}
				} catch (error) {
					result = {
						status: "error",
						message: error instanceof Error ? error.message : String(error),
					};
				} finally {
					if (!test.directFn && !test.playwrightFn && started) {
						try {
							await test.stop();
						} catch (error) {
							result = {
								status: "error",
								message: error instanceof Error ? error.message : String(error),
							};
						}
					}
				}
				return result;
			});

			// The harness has its own limit and reports first; this one is for a
			// test that hangs anywhere else.
			const limit = (test.timeoutMs ?? 30000) + 90000;
			let result = await within(running, limit);
			if (result === "timeout") {
				result = {
					status: "fail",
					message: `Test timed out after ${limit}ms`,
				};
				// Without its pages the test's pending browser calls reject, so
				// that its own cleanup runs
				const pages = testPages;
				testPages = null;
				await within(
					Promise.all([pages?.scramjet.cleanup(), pages?.bare?.cleanup()]),
					5000
				);
				await within(running, 5000);
			}

			const duration = Date.now() - start;
			const finalResult =
				result ?? ({ status: "error", message: "Unknown error" } as const);
			results.push({
				test,
				result: finalResult,
				duration,
			});

			const outputLines = output.length
				? output
						.join("\n")
						.split("\n")
						.map((line) => `     | ${line}`)
				: [];
			if (finalResult.status === "pass") {
				writeBlock([
					`Test: ${test.name} ... ✅ passed (${duration}ms)`,
					...outputLines,
				]);
			} else if (finalResult.status === "fail") {
				writeBlock([
					ghaGroup(`Test: ${test.name} ... ❌ failed (${duration}ms)`),
					finalResult.message ? `     ${finalResult.message}` : null,
					(finalResult as any).details
						? `     details: ${JSON.stringify((finalResult as any).details, null, 2)}`
						: null,
					...outputLines,
					ghaEndGroup(),
				]);
				if (!test.directFn) {
					needsReload = !fastMode; // Reload after failure unless fast mode is reusing harnesses
				}
			} else {
				writeBlock([
					ghaGroup(`Test: ${test.name} ... 💥 error (${duration}ms)`),
					finalResult.message ? `     ${finalResult.message}` : null,
					...outputLines,
					ghaEndGroup(),
					ghaError(
						`Test "${test.name}" error: ${finalResult.message || "Unknown error"}`
					),
				]);
				if (!test.directFn) {
					needsReload = !fastMode; // Reload after error unless fast mode is reusing harnesses
				}
			}
		}

		if (testPages) {
			await Promise.all([
				testPages.scramjet.cleanup(),
				testPages.bare?.cleanup(),
			]);
			await flushCoverage(testPages.scramjet.page);
		}
	};

	const workerCount = Math.min(parallelism, tests.length);
	await Promise.all(
		Array.from({ length: workerCount }, (_, index) =>
			runTestsForWorker(index + 1)
		)
	);

	// a failure nobody expected is run again, alone, before it counts: under
	// parallel load the timing-sensitive tests flake. Not when there are many,
	// which is something actually broken, and not while writing the list
	if (process.env.RUNWAY_NO_RETRY !== "1" && !updateFailingTests) {
		const expected = await loadExpectedFailingTests(failingTestsPath);
		const retry = results
			.filter((r) => r.result.status !== "pass" && !expected.has(r.test.name))
			.map((r) => r.test);
		if (retry.length > 0 && retry.length <= 20) {
			writeBlock([
				`\n🔁 Running ${retry.length} unexpected failure(s) again, alone`,
			]);
			for (const test of retry) {
				results.splice(
					results.findIndex((r) => r.test === test),
					1
				);
			}
			queue.push(...retry);
			await runTestsForWorker(workerCount + 1);
		}
	}
	await browser?.close();

	if (coverageEnabled && needsHarness) {
		const scramjetEntries = coverageEntries.filter((entry) =>
			entry.url?.includes("/scramjet/scramjet.js")
		);
		const scramjetRoot = path.resolve(__dirname, "..", "..", "..");
		const coreRoot = path.join(scramjetRoot, "packages", "core");
		const allowedRoots = [
			path.join(coreRoot, "src"),
			path.join(coreRoot, "rewriter", "src"),
			path.join(coreRoot, "packages"),
		];
		const coverageDir = path.join(__dirname, "..", "coverage");
		await mkdir(coverageDir, { recursive: true });
		const { createCoverageMap } = istanbulCoverage as typeof istanbulCoverage;
		const coverageMap = createCoverageMap({});

		if (scramjetEntries.length > 0) {
			const scramjetBundlePath = path.join(
				__dirname,
				"..",
				"node_modules",
				"@mercuryworkshop",
				"scramjet",
				"dist",
				"scramjet.js"
			);
			const mapPath = `${scramjetBundlePath}.map`;
			const bundleSource = await readFile(scramjetBundlePath, "utf-8");
			const rawMap = JSON.parse(await readFile(mapPath, "utf-8"));
			rawMap.sourceRoot = "";
			rawMap.sources = rawMap.sources.map((source: string) => {
				const normalized = source
					.replace(/^webpack:\/\/\$?[^/]*\//, "")
					.replace(/^\.?\//, "");
				if (normalized.startsWith("packages/")) {
					return path.join(scramjetRoot, normalized);
				}
				return normalized;
			});
			for (const entry of scramjetEntries) {
				const converter = v8toIstanbul(scramjetBundlePath, 0, {
					source: bundleSource,
					originalSource: bundleSource,
					sourceMap: { sourcemap: rawMap },
				});
				await converter.load();
				converter.applyCoverage(entry.functions as any);
				coverageMap.merge(converter.toIstanbul());
			}
		}

		const filteredCoverage: Record<string, any> = {};
		for (const [filePath, data] of Object.entries(coverageMap.toJSON())) {
			const normalized = filePath
				.replace(/^webpack:\/\/\$?[^/]*\//, "")
				.replace(/^webpack:\/\//, "")
				.replace(/^\.?\//, "");
			const normalizedPosix = normalized.replace(/\\/g, "/");
			if (normalizedPosix.includes("node_modules/")) continue;
			if (!normalizedPosix.includes("packages/core/")) continue;
			const resolved = normalizedPosix.startsWith("packages/")
				? path.join(scramjetRoot, normalizedPosix)
				: filePath;
			if (allowedRoots.some((root) => resolved.startsWith(root))) {
				filteredCoverage[resolved] = data;
			}
		}

		await writeFile(
			path.join(coverageDir, "scramjet-coverage.json"),
			JSON.stringify(filteredCoverage, null, 2),
			"utf-8"
		);
		const filteredCoverageMap = createCoverageMap(filteredCoverage);
		const summary = filteredCoverageMap.getCoverageSummary();
		const formatSummary = (item: typeof summary.lines) =>
			`${item.pct.toFixed(1)}% (${item.covered}/${item.total})`;
		console.log(
			`\n📊 Scramjet TS coverage written to coverage/scramjet-coverage.json (${Object.keys(filteredCoverage).length} files)`
		);
		console.log(
			`📈 Coverage summary: lines ${formatSummary(summary.lines)}, statements ${formatSummary(summary.statements)}, functions ${formatSummary(summary.functions)}, branches ${formatSummary(summary.branches)}`
		);

		const uncoveredFunctions: Array<{
			file: string;
			name: string;
			loc: {
				start: { line: number; column: number };
				end: { line: number; column: number };
			};
		}> = [];
		for (const [filePath, data] of Object.entries(filteredCoverage)) {
			const fnMap = (data as any).fnMap as Record<
				string,
				{
					name: string;
					loc: {
						start: { line: number; column: number };
						end: { line: number; column: number };
					};
				}
			>;
			const f = (data as any).f as Record<string, number>;
			for (const [key, count] of Object.entries(f)) {
				if (count === 0 && fnMap?.[key]) {
					const fn = fnMap[key];
					uncoveredFunctions.push({
						file: filePath,
						name: fn.name || "(anonymous)",
						loc: fn.loc,
					});
				}
			}
		}

		await writeFile(
			path.join(coverageDir, "scramjet-uncovered-functions.json"),
			JSON.stringify(uncoveredFunctions, null, 2),
			"utf-8"
		);
		console.log(
			`🧭 Uncovered functions written to coverage/scramjet-uncovered-functions.json (${uncoveredFunctions.length} entries)`
		);
	} else if (coverageEnabled) {
		console.log(
			"📊 Coverage requested, but no harness/browser tests ran. Skipping coverage output."
		);
	}

	// Summary
	console.log("\n" + "─".repeat(50));
	const passed = results.filter((r) => r.result.status === "pass").length;
	const failed = results.filter((r) => r.result.status === "fail").length;
	const errors = results.filter((r) => r.result.status === "error").length;

	console.log(
		`\n✅ ${passed} passed | ❌ ${failed} failed | 💥 ${errors} errors\n`
	);
	const selectedTestNames = new Set(tests.map((test) => test.name));
	// RUNWAY_RESULTS_JSON=<path> saves every result, for diffing two builds
	if (process.env.RUNWAY_RESULTS_JSON) {
		const side = (r: any) =>
			r ? { status: r.status, message: r.message } : null;
		await writeFile(
			process.env.RUNWAY_RESULTS_JSON,
			JSON.stringify(
				results.map((r) => ({
					name: r.test.name,
					status: r.result.status,
					message: r.result.message,
					scramjet: side((r.result as any).details?.scramjet),
					bare: side((r.result as any).details?.bare),
					duration: r.duration,
				})),
				null,
				1
			) + "\n",
			"utf-8"
		);
	}
	const actualFailing = results
		.filter((r) => r.result.status !== "pass")
		.map((r) => r.test.name)
		.sort();

	if (updateFailingTests) {
		await writeExpectedFailingTests(failingTestsPath, actualFailing);
		console.log(
			`📝 Wrote ${actualFailing.length} failing test(s) to ${path.relative(process.cwd(), failingTestsPath)}`
		);
		await exit(0);
	}

	const allExpectedFailing = await loadExpectedFailingTests(failingTestsPath);
	const expectedFailing = new Set(
		[...allExpectedFailing].filter((name) => selectedTestNames.has(name))
	);
	const unexpectedFailing = actualFailing.filter(
		(name) => !expectedFailing.has(name)
	);
	const noLongerFailing = [...expectedFailing]
		.filter((name) => !actualFailing.includes(name))
		.sort();

	console.log("Expected failing diff:");
	console.log(
		`  expected=${expectedFailing.size} actual=${actualFailing.length} unexpected=${unexpectedFailing.length} fixed=${noLongerFailing.length}`
	);
	if (unexpectedFailing.length > 0) {
		console.log("  unexpected failures:");
		for (const name of unexpectedFailing) {
			console.log(`    - ${name}`);
		}
	}
	if (noLongerFailing.length > 0) {
		console.log("  no longer failing:");
		for (const name of noLongerFailing) {
			console.log(`    - ${name}`);
		}
	}

	await exit(unexpectedFailing.length > 0 ? 1 : 0);
}

main().catch(async (err) => {
	console.error("Fatal error:", err);
	await exit(1);
});
