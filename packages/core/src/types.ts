/**
 * Version information for the current Scramjet build.
 * Contains both the semantic version string and the git commit hash for build identification.
 */
export interface ScramjetVersionInfo {
	/** The semantic version */
	version: string;
	/** The git commit hash that this build was created from */
	build: string;
	/** The date of the build */
	date: string;
}

/**
 * What scramjet does where there's more than one way to do it. Each trades
 * speed, correctness and security in its own way.
 */
export type Strategies = {
	/**
	 * How scramjet finds out which window's script called `postMessage`, for the
	 * message's `origin` and `source`. A wrong answer is a security problem for
	 * sites that check `origin`.
	 *
	 * - `"pst"` reads the call stack when a message is posted, and no other call
	 *   gets slower. V8 only.
	 * - `"lazystamp"` puts calls written as `postMessage` through a function that
	 *   notes the caller. A call by another name (`const p = postMessage; p(…)`)
	 *   gets the window that was noted last, which can be the wrong one.
	 * - `"stamp"` does so for every call in the page's scripts. It misses fewer,
	 *   but scripts get 1.5 to 3 times as large, and a call takes 1 to 40 ns
	 *   longer: a page with a lot of script starts about 15% later.
	 * - `"none"` doesn't find out, and goes by the message: right if it is an
	 *   object made by the caller, otherwise it's the window that receives it.
	 */
	incumbency: "pst" | "lazystamp" | "stamp" | "none";
	/**
	 * What `a[b]` does in a page's script, where `b` may be `"location"`.
	 *
	 * - `"checked"` looks at the key first: with a string for `b`, `a[b]` takes
	 *   about twice as long. An array's index costs nothing.
	 * - `"unchecked"` leaves it alone. `window["location"]` is then the proxy's
	 *   own: sites get wrong URLs, and can see the proxy and leave it.
	 */
	computedKeys: "checked" | "unchecked";
	/**
	 * How a function's `toString()` gives what the site wrote.
	 *
	 * - `"scramtags"` puts a comment in every function, and a list of its changes
	 *   in every script, to undo them with. Scripts get 10 to 50% larger.
	 * - `"none"` gives what runs. Sites can see that they were rewritten, and one
	 *   that evaluates a function's source has it rewritten twice.
	 */
	functionSource: "scramtags" | "none";
	/**
	 * How scramjet's frames and the proxy's URLs are kept out of the stack traces
	 * a page reads.
	 *
	 * - `"pst"` writes the trace itself, with `Error.prepareStackTrace`. A site
	 *   that sets its own is ignored. Only where the browser has it: V8.
	 * - `"none"` hides nothing. Sites can see the proxy in any error's `stack`.
	 */
	stackLeaks: "pst" | "none";
	/**
	 * What happens to a script that scramjet can't parse.
	 *
	 * - `"run"` runs it as it is. That does no harm if the browser can't parse it
	 *   either. If it can, the script sees the proxy and can leave it.
	 * - `"block"` doesn't run it. If it's inline, in a script element or an event
	 *   handler, the whole document fails to load.
	 */
	invalidScripts: "run" | "block";
};

/** For finding out what goes wrong. All of it is off unless you turn it on. */
export type DebugSwitches = {
	/** Name the API that was called in stack traces. */
	debugTrampolines: boolean;
	/** Give external scripts a `sourceURL`: their real URL. */
	debugSourceURL: boolean;
	/** Keep pages from clearing the console and from replacing `console.log`. */
	antiAntiDebugger: boolean;
	/** Log how long rewrites take, and parse errors. */
	logRewrites: boolean;
	/** Log each error a page's script catches. Changes the rewritten scripts. */
	interceptHiddenErrors: boolean;
};

/**
 * The names that rewritten scripts and the client find each other by, on the
 * page's global object. Each is an identifier of its own.
 */
export type Globals = {
	wrapfn: string;
	wrappropertybase: string;
	wrappropertyfn: string;
	callfn: string;
	cleanrestfn: string;
	importfn: string;
	rewritefn: string;
	metafn: string;
	pushsourcemapfn: string;
	registerrealmfn: string;
	standinfn: string;
	trysetfn: string;
	templocid: string;
	tempreceiverid: string;
	tempcalleeid: string;
	tempunusedid: string;
};

/** What an embedder writes. Whatever is left out, scramjet decides. */
export type ScramjetOptions = {
	/**
	 * One value, which has to work in this browser, or a list, of which the first
	 * that works is used.
	 */
	strategies?: {
		[K in keyof Strategies]?: Strategies[K] | readonly Strategies[K][];
	};
	debug?: Partial<DebugSwitches>;
	globals?: Partial<Globals>;
	/**
	 * The ends of the URLs of your own scripts in the page, to keep them out of
	 * its stack traces and resource timing. They are added to the ones already
	 * there.
	 */
	maskedfiles?: string[];
};

/** Options with nothing left out. A settled {@link ScramjetConfig} is that too. */
export type CompleteOptions = {
	readonly [K in keyof ScramjetOptions]-?: Required<
		NonNullable<ScramjetOptions[K]>
	>;
};

/** What core works with. `settleConfig` makes it from {@link ScramjetOptions}. */
export type ScramjetConfig = {
	readonly strategies: Readonly<Strategies>;
	readonly debug: Readonly<DebugSwitches>;
	readonly globals: Readonly<Globals>;
	readonly maskedfiles: string[];
};

//eslint-disable-next-line
export type AnyFunction = Function;
