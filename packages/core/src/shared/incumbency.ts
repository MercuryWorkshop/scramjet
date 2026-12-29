import { flagValue, ScramjetContext } from "@/shared";
import {
	IncumbencyMode,
	ScramjetFlags,
	UnresolvedScramjetFlags,
} from "@/types";
import {
	Array_isArray,
	Error,
	Object_defineProperty,
	Object_getOwnPropertyDescriptor,
	Object_getPrototypeOf,
	Reflect_apply,
	Reflect_deleteProperty,
} from "@/shared/snapshot";
import { RAWFRAMES } from "@/symbols";

/** V8's CallSite, of which only what is needed here is named */
export type CallSite = {
	getScriptHash?: () => string;
	getScriptNameOrSourceURL?: () => string | undefined;
	getFileName?: () => string | undefined;
	getFunctionName?: () => string | null;
	isEval?: () => boolean;
	isToplevel?: () => boolean;
};

/**
 * Set `Error.stackTraceLimit` to `frames` for as long as it takes to construct
 * an error, and hand back what puts the page's own back.
 *
 * The limit is the page's to set, and one of 0 - or none at all - leaves an
 * error with no frames to read the caller from. It is swapped by descriptor,
 * so a page that made it an accessor does not see it read or written.
 */
function raiseStackLimit(frames: number): () => void {
	const saved = Object_getOwnPropertyDescriptor(Error, "stackTraceLimit");
	const raised = {
		value: frames,
		writable: true,
		configurable: true,
		enumerable: saved ? saved.enumerable : false,
	};

	if (!saved) {
		Object_defineProperty(Error, "stackTraceLimit", raised);

		return () => {
			Reflect_deleteProperty(Error, "stackTraceLimit");
		};
	}
	if (saved.configurable) {
		Object_defineProperty(Error, "stackTraceLimit", raised);

		return () => {
			Object_defineProperty(Error, "stackTraceLimit", saved);
		};
	}
	if ("value" in saved && saved.writable) {
		(Error as any).stackTraceLimit = frames;

		return () => {
			(Error as any).stackTraceLimit = saved.value;
		};
	}

	// frozen by the page: whatever it allows is all there is
	return () => {};
}

/**
 * The CallSites for the current stack, past the formatter a page sees - at
 * least `frames` of them, counting this function's own, where the stack is
 * that deep.
 *
 * Null off V8, or when neither route to raw frames is open: `shared/error.ts`
 * honouring {@link RAWFRAMES}, or - if that formatter is not installed -
 * setting one for the length of the call and putting the old one back.
 */
export function rawCallSites(frames: number): CallSite[] | null {
	// constructed here rather than in a helper, which would be a frame of its
	// own at the top of every stack
	let restore = raiseStackLimit(frames);
	let err: Error;
	try {
		err = new Error();
	} finally {
		restore();
	}
	err[RAWFRAMES] = true;

	try {
		const asis = err.stack as unknown;
		if (Array_isArray(asis)) return asis as CallSite[];
	} catch {
		// a formatter that throws is not one to keep asking
	}

	try {
		const saved = (Error as any).prepareStackTrace;
		try {
			(Error as any).prepareStackTrace = (_e: Error, frames: CallSite[]) =>
				frames;
			restore = raiseStackLimit(frames);
			let stack: unknown;
			try {
				stack = new Error().stack;
			} finally {
				restore();
			}

			return Array_isArray(stack) ? (stack as CallSite[]) : null;
		} finally {
			(Error as any).prepareStackTrace = saved;
		}
	} catch {
		return null;
	}
}

/**
 * What a frame of the bundle's own says, taken before the page has run. Null
 * off V8, and until {@link captureOwnFrame} has run.
 */
export let ownFrame: {
	site: CallSite;
	/**
	 * V8's own CallSite methods. A page's `Error.prepareStackTrace` can hand
	 * back anything in place of a frame, and can shadow a real frame's methods,
	 * so these are what a frame is asked through - and they throw for anything
	 * that isn't one.
	 */
	methods: Required<CallSite>;
	/**
	 * Scramjet's own script URL, from a frame that is ours by construction: it
	 * is {@link rawCallSites}' own, whoever called it.
	 *
	 * `maskedfiles` is the embedder's list and is matched by filename suffix.
	 * That covers the client wherever it is compiled into a file the embedder
	 * already names - browser.js bundles it into `inject.js` and masks that -
	 * but not a deployment that serves it on its own, and a suffix cannot name
	 * it without also matching any page script that happens to share the
	 * filename. A frame captured here is unambiguous and needs no configuration
	 * to be right.
	 */
	url: string | undefined;
} | null = null;
let captured = false;

/**
 * Take a frame of the bundle's own, and from it all of the above. Only the
 * first call does anything, and that one has to come before the page has run
 * and before `shared/error.ts` traps `Error.prepareStackTrace`.
 *
 * Not while the bundle is evaluated: for an error built then, V8 parses the
 * whole bundle again (25ms, and a worker has no code cache to spare it the
 * rest). Once the bundle's top level is off the stack it costs next to
 * nothing. So it runs in a microtask, which in a document comes before any
 * other script can touch this realm - a parent page's included - and when a
 * client is created, for where that is sooner: `importScripts` returns with
 * the worker's script still on the stack, and an embedder can bundle core
 * into the file that creates the client.
 */
export function captureOwnFrame(): void {
	if (captured) return;
	captured = true;
	const site = rawCallSites(1)?.[0];
	if (!site) return;

	try {
		const proto = Object_getPrototypeOf(site);
		ownFrame = {
			site,
			methods: {
				getScriptHash: proto.getScriptHash,
				getScriptNameOrSourceURL: proto.getScriptNameOrSourceURL,
				getFileName: proto.getFileName,
				getFunctionName: proto.getFunctionName,
				isEval: proto.isEval,
				isToplevel: proto.isToplevel,
			},
			url: Reflect_apply(proto.getFileName, site, []),
		};
	} catch {
		// not a V8 CallSite
	}
}

// eslint-disable-next-line scramjet-core/no-globals -- evaluated at load
queueMicrotask(captureOwnFrame);

/** V8's own `name` called on `site`, or undefined when it is not a CallSite */
export function siteCall(site: unknown, name: keyof CallSite): any {
	if (!ownFrame) return undefined;
	try {
		return Reflect_apply(ownFrame.methods[name], site, []);
	} catch {
		return undefined;
	}
}

/**
 * What `site` answers for `name`: V8's own answer for a real CallSite, and for
 * a frame a page's formatter made in its place (a wrapper that forwards to
 * one, say) whatever its own method returns - which is what was always asked
 * before the methods were snapshotted. Undefined if that throws.
 */
export function siteRead(site: any, name: keyof CallSite): any {
	if (ownFrame) {
		try {
			return Reflect_apply(ownFrame.methods[name], site, []);
		} catch {
			// not a CallSite: ask it
		}
	}
	try {
		const own = site?.[name];
		return typeof own === "function" ? Reflect_apply(own, site, []) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether this engine can do `pst`: `Error.prepareStackTrace` handing back
 * CallSites, and `getScriptHash` populated on them.
 *
 * It measures the bundle's own script, so a deployment that injects scramjet
 * somewhere a hash is not computed for - CDP evaluation, where the hash comes
 * back empty - reads as unavailable even though the page's own scripts would
 * have had one. `"auto"` becomes `lazystamp` when this probe fails.
 *
 * V8 hashes the whole bundle the first time (10ms), and keeps the hash.
 */
function pstAvailable(): boolean {
	captureOwnFrame();
	const hash = siteCall(ownFrame?.site, "getScriptHash");

	return typeof hash === "string" && hash.length > 0;
}

/**
 * `flags` with an `incumbency` of `"auto"` replaced by the best mode this
 * engine can do; one that was chosen is left alone. For whoever builds a
 * config, before anything is made with it: the controller does it for its own
 * and its frames' flags, an embedder without one calls this.
 */
export function resolveFlags(flags: UnresolvedScramjetFlags): ScramjetFlags {
	let incumbency = flags.incumbency;
	if (incumbency === "auto") incumbency = pstAvailable() ? "pst" : "lazystamp";

	return { ...flags, incumbency };
}

/**
 * The configured mode, as configured. Nothing is substituted for anything:
 * which mode an engine can actually do is decided once, before the config is
 * used ({@link resolveFlags}), and a `pst` handed to an engine without the
 * two V8-only pieces it needs simply does not attribute anything.
 */
export function incumbencyMode(context: ScramjetContext): IncumbencyMode {
	return flagValue("incumbency", context);
}
