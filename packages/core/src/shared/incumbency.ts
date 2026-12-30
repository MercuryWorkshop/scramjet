import {
	Array_isArray,
	Error,
	Object_defineProperty,
	Object_getOwnPropertyDescriptor,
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
 * A frame of the bundle's own. A page can't change V8's methods, but it can put
 * others in their place on a frame it gets hold of, so every frame is asked
 * through this one's: they throw for anything that isn't a CallSite. Undefined
 * off V8.
 */
export let ownFrame: CallSite | undefined;

/**
 * Called by every client. The first is created before the page runs, and its
 * frame is kept. Not taken when the bundle is evaluated, because V8 parses all
 * of it again for an error built then.
 */
export function takeOwnFrame(): void {
	ownFrame ??= rawCallSites(1)?.[0];
}

/** V8's own `name` called on `site`, or undefined when it is not a CallSite */
export function siteCall(site: unknown, name: keyof CallSite): any {
	if (!ownFrame) return undefined;
	try {
		return Reflect_apply(ownFrame[name]!, site, []);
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
			return Reflect_apply(ownFrame[name]!, site, []);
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

/** Whether an error's stack is what `Error.prepareStackTrace` makes of it. */
export function prepareStackTraceAvailable(): boolean {
	return !!rawCallSites(1);
}

/**
 * Whether this engine can do `pst`: `Error.prepareStackTrace` handing back
 * CallSites, and `getScriptHash` populated on them.
 *
 * It measures the bundle's own script, so a deployment that injects scramjet
 * somewhere a hash is not computed for - CDP evaluation, where the hash comes
 * back empty - reads as unavailable even though the page's own scripts would
 * have had one. The defaults select `lazystamp` when this probe fails.
 *
 * V8 hashes the whole bundle the first time, and keeps the hash.
 */
export function pstAvailable(): boolean {
	return !!rawCallSites(1)?.[0]?.getScriptHash?.();
}
