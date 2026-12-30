import { expect, it, vi } from "vitest";
import type { ScramjetConfig, ScramjetOptions } from "../src/types";

// a V8 without script hashes
vi.mock("../src/shared/incumbency", () => ({
	pstAvailable: () => false,
	prepareStackTraceAvailable: () => true,
}));

import { settleConfig } from "../src/shared/config";

const base = {
	strategies: { incumbency: "lazystamp", stackLeaks: "pst" },
	debug: { debugSourceURL: false, logRewrites: true },
	globals: { wrapfn: "a", callfn: "b" },
	maskedfiles: ["inject.js"],
} as ScramjetConfig;
const settle = (options: ScramjetOptions) => settleConfig(options, base);

it("puts the options over the base, key by key", () => {
	expect(settle({})).toEqual(base);
	expect(
		settle({
			strategies: { incumbency: "stamp", stackLeaks: undefined },
			debug: { debugSourceURL: true },
			globals: { callfn: "c" },
			maskedfiles: ["own.js"],
		})
	).toEqual({
		strategies: { incumbency: "stamp", stackLeaks: "pst" },
		debug: { debugSourceURL: true, logRewrites: true },
		globals: { wrapfn: "a", callfn: "c" },
		maskedfiles: ["inject.js", "own.js"],
	});
});

it("takes the first of a list that works here", () => {
	const { strategies } = settle({
		strategies: { incumbency: ["pst", "stamp", "none"] },
	});
	expect(strategies.incumbency).toBe("stamp");
});

it("picks from the base's lists too, and takes a settled base", () => {
	const lists = { incumbency: ["pst", "lazystamp"], stackLeaks: ["pst"] };
	const settled = settleConfig({}, { ...base, strategies: lists } as any);
	expect(settled).toEqual(base);
	expect(settleConfig({}, settled)).toEqual(base);
});

it.each([
	{ incumbency: "pst" },
	{ incumbency: [] },
	{ incumbency: "typo" },
	{ typo: "pst" },
])("throws for %j", (strategies: any) => {
	expect(() => settle({ strategies })).toThrow(Object.keys(strategies)[0]);
});
