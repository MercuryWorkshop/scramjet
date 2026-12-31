import { Error, Object_keys } from "@/shared/snapshot";
import { prepareStackTraceAvailable, pstAvailable } from "@/shared/incumbency";
import type {
	CompleteOptions,
	ScramjetConfig,
	ScramjetOptions,
	Strategies,
} from "@/types";

/** The values of each strategy, and whether they work in this browser. */
const strategyValues: {
	[K in keyof Strategies]: Record<Strategies[K], true | (() => boolean)>;
} = {
	incumbency: { pst: pstAvailable, lazystamp: true, stamp: true, none: true },
	computedKeys: { checked: true, unchecked: true },
	functionSource: { scramtags: true, none: true },
	stackLeaks: { pst: prepareStackTraceAvailable, none: true },
	invalidScripts: { run: true, block: true },
};

/**
 * Puts what an embedder wrote over `base`. Throws if a strategy can't be used
 * in this browser.
 *
 * Call it in the page that rewrites, and hand the result to the clients: the
 * two have to agree.
 */
export function settleConfig(
	options: ScramjetOptions,
	base: CompleteOptions
): ScramjetConfig {
	const strategies: Record<string, string> = {};
	const defaults: Record<string, string | readonly string[]> = base.strategies;
	const wanted: Record<string, string | readonly string[] | undefined> =
		options.strategies ?? {};
	for (const name of Object_keys({ ...defaults, ...wanted })) {
		strategies[name] = firstThatWorks(name, wanted[name] ?? defaults[name]);
	}

	return {
		strategies: strategies as Strategies,
		debug: { ...base.debug, ...options.debug },
		globals: { ...base.globals, ...options.globals },
		maskedfiles: [...base.maskedfiles, ...(options.maskedfiles ?? [])],
	};
}

function firstThatWorks(name: string, wanted: string | readonly string[]) {
	const values: Record<string, true | (() => boolean)> | undefined =
		strategyValues[name as keyof Strategies];
	for (const value of typeof wanted === "string" ? [wanted] : wanted) {
		const works = values?.[value];
		if (works === true || works?.() === true) return value;
	}
	throw new Error(`strategies.${name} can't be "${wanted}" in this browser`);
}
