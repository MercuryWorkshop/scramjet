import type { ScramjetOptions } from "@mercuryworkshop/scramjet";
import { basicTest } from "../testcommon.ts";

// Runs in a page and in a worker: what the rewriter makes of a script there, and
// what the client does.
const look = `() => {
	let stack;
	new BroadcastChannel("").postMessage({ get key() { stack = new Error().stack; } });
	console.log = 1;
	let invalid = "runs";
	try { $scramjet$rewrite("not js("); } catch { invalid = "is blocked"; }
	return [
		$scramjet$rewrite("f(a[b]); postMessage(1); try {} catch (e) {} function g() {}"),
		stack,
		"console.log is a " + typeof console.log,
		"invalid " + invalid,
		JSON.stringify(globalThis[Symbol.for("scramjet client global")].config.debug),
	].join("\\n");
}`;

// what is only seen with each option
const options: [name: string, ScramjetOptions, RegExp][] = [
	[
		"lazystamp",
		{ strategies: { incumbency: "lazystamp" } },
		/^(?!.*\$call\(void 0,f).*\$call\(/,
	],
	["stamp", { strategies: { incumbency: "stamp" } }, /\$call\(void 0,f/],
	["unchecked", { strategies: { computedKeys: "unchecked" } }, /a\[b\]/],
	[
		"no-scramtags",
		{ strategies: { functionSource: "none" } },
		/^(?!.*scramtag).*function g/,
	],
	["stack-leaks", { strategies: { stackLeaks: "none" } }, /scramjet\.js/],
	["block", { strategies: { invalidScripts: "block" } }, /invalid is blocked/],
	[
		"debugTrampolines",
		{ strategies: { stackLeaks: "none" }, debug: { debugTrampolines: true } },
		/postMessage\.sj/,
	],
	[
		"antiAntiDebugger",
		{ debug: { antiAntiDebugger: true } },
		/console\.log is a function/,
	],
	[
		"interceptHiddenErrors",
		{ debug: { interceptHiddenErrors: true } },
		/\$scramerr\(/,
	],
	// these two work where scripts are fetched and rewritten
	[
		"debugSourceURL",
		{ debug: { debugSourceURL: true } },
		/"debugSourceURL":true/,
	],
	["logRewrites", { debug: { logRewrites: true } }, /"logRewrites":true/],
	["globals", { globals: { wrappropertyfn: "renamed" } }, /renamed\(/],
];

const test = (name: string, scramjet: ScramjetOptions, js: string) =>
	Object.assign(
		basicTest({
			name: `scramjet-options-${name}`,
			scramjetOnly: true,
			js: `
				const look = ${look};
				const worker = new Worker(URL.createObjectURL(new Blob(["postMessage((" + look + ")())"])));
				const seen = {
					worker: await new Promise((resolve) => { worker.onmessage = (e) => resolve(e.data); }),
					page: look(),
				};
				${js}
			`,
		}),
		{ scramjet }
	);

export default [
	...options.map(([name, scramjet, mark]) =>
		test(
			name,
			scramjet,
			`for (const realm in seen) assert(${mark}.test(seen[realm]), realm + " sees " + seen[realm]);`
		)
	),
	test(
		"none",
		{},
		`for (const realm in seen) for (const mark of [${options.map(([, , mark]) => mark)}])
			assert(!mark.test(seen[realm]), realm + " sees " + mark + " in " + seen[realm]);`
	),
];
