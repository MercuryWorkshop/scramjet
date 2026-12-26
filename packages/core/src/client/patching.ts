/**
 * How a page's member is replaced.
 *
 * Every interceptor - `client.Proxy`, `client.Trap`, `client.Intercept` and the
 * raw forms - installs through the client's {@link Patcher}, which keeps one
 * {@link Slot} per patched member and dispatches each call through the layers
 * on it. `Slot` is where the layering is explained.
 */

// type-only: `client.ts` imports from here, and a value import would close the
// cycle at runtime
import type { ScramjetClient } from "./client";
import { IFACE_NAME } from "@client/iface";
import { getOwnPropertyDescriptorHandler } from "@client/helpers";
import { AnyFunction } from "@/types";
import {
	AsyncFunction_prototype,
	Error,
	String,
	String_charCodeAt,
	String_fromCharCode,
	Reflect_ownKeys,
	Reflect_apply,
	Reflect_construct,
	Object_getOwnPropertyDescriptor,
	Object_defineProperty,
	Object_defineProperties,
	_Map,
	_WeakMap,
	Object_create,
	Object_getOwnPropertyDescriptors,
	Object_getPrototypeOf,
	Object_setPrototypeOf,
	drain,
	String_startsWith,
	String_trim,
	String_split,
	Array_includes,
	Array_isArray,
} from "@/shared/snapshot";
import {
	isConstructorMember,
	idlSignature,
	memberValidator,
	type IDLValidator,
} from "./webidl";

// https://github.com/Microsoft/TypeScript/issues/27024#issuecomment-421529650
type IfEquals<T, U, Y = unknown, N = never> =
	(<G>() => G extends T ? 1 : 2) extends <G>() => G extends U ? 1 : 2 ? Y : N;
// thank you psm (https://github.com/psmpm) <3
type Traverse<
	O extends Record<any, any>,
	P extends string,
> = P extends `${infer K}.${infer R}` ? Traverse<O[K], R> : O[P];
type GlobalTraverse<P extends string> = Traverse<
	GlobalThis & Record<string, any>,
	P
>;
type ProxyApplyThis<T extends string> =
	unknown extends ThisParameterType<Extract<GlobalTraverse<T>, AnyFunction>>
		? T extends `${infer ClassName}.prototype.${string}`
			? GlobalTraverse<ClassName> extends { prototype: infer Proto }
				? Proto
				: unknown
			: unknown
		: ThisParameterType<Extract<GlobalTraverse<T>, AnyFunction>>;

export type ProxyCtx<
	T extends string = string,
	U extends "construct" | "apply" = "apply",
> = {
	/**
	 * The native member, as the engine had it - past every other layer and
	 * past `Intercept`'s implementation. For the layer that needs the real
	 * thing; {@link next} is the member as the layers under this one see it.
	 */
	fn: GlobalTraverse<T>;
	/**
	 * Run the rest of the chain under this layer - the next wrapper inward,
	 * then `Intercept`'s implementation, then the native - with a receiver and
	 * arguments of the handler's choosing. Unlike {@link call} it leaves
	 * `ctx.this` / `ctx.args` alone and does not decide the return value, so
	 * it can run more than once, or not be the answer.
	 */
	next: IfEquals<
		U,
		"construct",
		(
			args: ConstructorParameters<GlobalTraverse<T>>,
			newTarget?: any
		) => InstanceType<GlobalTraverse<T>>,
		(
			that: ProxyApplyThis<T>,
			args: Parameters<GlobalTraverse<T>>
		) => ReturnType<GlobalTraverse<T>>
	>;
	this: IfEquals<U, "construct", null, ProxyApplyThis<T>>;
	args: IfEquals<
		U,
		"construct",
		ConstructorParameters<GlobalTraverse<T>>,
		Parameters<GlobalTraverse<T>>
	>;
	newTarget: IfEquals<U, "construct", GlobalTraverse<T>, null>;
	return: (
		r: IfEquals<
			U,
			"construct",
			InstanceType<GlobalTraverse<T>>,
			ReturnType<GlobalTraverse<T>>
		>
	) => void;
	call: () => IfEquals<
		U,
		"construct",
		InstanceType<GlobalTraverse<T>>,
		ReturnType<GlobalTraverse<T>>
	>;
};
export type Proxy<T extends string = string> = {
	construct?(ctx: ProxyCtx<T, "construct">): any;
	apply?(ctx: ProxyCtx<T, "apply">): any;
};

export type TrapCtx<T extends string> = {
	this: any;
	get: () => GlobalTraverse<T>;
	set: (v: GlobalTraverse<T>) => void;
};
export type Trap<T extends string> = {
	get?: (ctx: TrapCtx<T>) => GlobalTraverse<T>;
	set?: (ctx: TrapCtx<T>, v: GlobalTraverse<T>) => void;
};

/**
 * The pair of call helpers every crossing into or out of an interceptor goes
 * through. See {@link Patcher.trampoline}.
 */
export type Trampoline = {
	apply: typeof Reflect_apply;
	construct: typeof Reflect_construct;
};

/** What a trampoline is with `debugTrampolines` off: no frame of its own. */
const UNLABELLED: Trampoline = {
	apply: Reflect_apply,
	construct: Reflect_construct,
};

/**
 * The target for a half `Intercept` adds that the native attribute does not
 * have. Never reached by anything we ship, but `new Proxy(undefined)` throws,
 * so the half has to exist.
 */
const missingHalf = () => undefined;

/** One place a member is installed: the object that owns it, and how. */
type SlotSite = {
	owner: any;
	key: string | symbol;
	/** the descriptor the engine had there, whose attributes we keep */
	descriptor: PropertyDescriptor;
	/** what the last render put there */
	installed?: PropertyDescriptor;
};

/**
 * `Intercept`'s implementation of one half of a member - the innermost layer.
 *
 * `enter` is the binding's own steps (the `this` substitution, argument
 * conversion, and a promise for an async operation), which run once, on the
 * way in, before any wrapper. `next` is the rest of the chain: every wrapper,
 * then `body`. A rejected argument list goes straight to the native instead,
 * so the native raises the error it would have.
 */
type SlotBase = {
	enter(that: any, args: any[], next: (that: any, args: any[]) => any): any;
	body(that: any, args: any[]): any;
};

/** The same, for a constructor: `newTarget` in place of `this`. */
type SlotConstructBase = {
	enter(
		args: any[],
		newTarget: any,
		next: (args: any[], newTarget: any) => any
	): any;
	body(args: any[], newTarget: any): any;
};

/**
 * One patched member, and everything layered on it.
 *
 * A member is patched once, with objects that never change afterwards: a
 * proxy over the native function for a method, and a proxy over each native
 * accessor half for an attribute. Those dispatch through the layers at call
 * time. So a page sees exactly one object where it would see the native, no
 * matter how many layers there are - one `box.unproxy` hop reaches the
 * native, one trampoline frame appears in a trace - and a layer added later
 * reaches a reference taken earlier.
 *
 * `Intercept` supplies the innermost layer and there is only ever one.
 * `Proxy` and `Trap` wrap outside it, the latest outermost. The same handler
 * object twice on one slot is one layer: two names can reach one member
 * (`HTMLScriptElement.prototype.textContent` *is* `Node.prototype
 * .textContent`), and stacking it would run the handler twice per call.
 */
type Slot = {
	/** the first name it was reached by, for errors and trampolines */
	member: string;
	/**
	 * Every place it is installed. More than one when the native is a
	 * function reachable under several names - `Function` and
	 * `Function.prototype.constructor`, `Set.prototype.keys` and `values` -
	 * which natively are one object, and so have to stay one after patching
	 */
	sites: SlotSite[];
	/** the native as the first site had it */
	native: PropertyDescriptor;
	tramp: Trampoline;
	base: {
		value?: SlotBase;
		get?: SlotBase;
		set?: SlotBase;
		construct?: SlotConstructBase;
	} | null;
	/** `Proxy` / `RawProxy` handlers, innermost first */
	calls: Proxy<any>[];
	/** `Trap` / `RawTrap` handlers, innermost first */
	traps: Trap<any>[];
	/** what the page sees, each made the first time it is needed */
	callable?: any;
	getter?: any;
	setter?: any;
	/** `Intercept` declared a half the native attribute does not have */
	addsGet?: boolean;
	addsSet?: boolean;
};

/**
 * Stands in for the global scope's own interface in an interceptor's heritage.
 *
 * A global member like `fetch` belongs to `Window` in a document and to
 * `WorkerGlobalScope` in a worker, and neither name exists in the other realm —
 * so naming either one directly is a ReferenceError half the time, and picking
 * between them means feature-detecting at class-evaluation time. Extend this
 * instead: it exists everywhere, and `Intercept` resolves it to the global
 * object itself, which is where both engines actually keep those members.
 *
 * Typed as `typeof Window` so members still check against lib.dom.
 *
 * Reach a native through `new client.native.window(this)`, not `super.x`. The
 * members have to be `static` (see `Intercept`: a global has no `.prototype`
 * for the instance half to be written to), and `super` in a static resolves
 * against the base's *static* side. That is `typeof Window`, which carries
 * `prototype` and a construct signature and none of Window's IDL members - so
 * `super.origin` is a type error. `Document.parseHTMLUnsafe` reads fine as
 * `super.parseHTMLUnsafe` because it genuinely is a static in lib.dom; nothing
 * on the global is.
 *
 * `client.native.window` is built by walking the global's whole prototype
 * chain - a worker's members are on `WorkerGlobalScope.prototype`, not the
 * global - and passing `this` keeps the receiver the page used, so the
 * native's own brand check still runs.
 */
export const GlobalScope = class {} as unknown as typeof Window;

export class Patcher {
	/** The members patched in this realm, keyed on the object that owns them. */
	private slots = new _WeakMap<object, _Map<string | symbol, Slot>>();
	/** The same slots, keyed on the native function a method slot replaced. */
	private slotsByNative = new _WeakMap<object, Slot>();
	/** Set by {@link closeIntercept}. */
	private interceptClosed = false;
	private fakePrototypes = new _Map<object, object>();

	constructor(private readonly client: ScramjetClient) {}

	/** Refuse every {@link intercept} from here on. */
	closeIntercept(): void {
		this.interceptClosed = true;
	}

	/**
	 * An object answering a native table's members as the prototype would,
	 * chained like the table. Shared by every handler of an interface, and by
	 * every interface below it.
	 */
	private fakePrototype(table: Record<string, PropertyDescriptor>): object {
		let fake = this.fakePrototypes.get(table);
		if (fake) return fake;
		const parent = Object_getPrototypeOf(table);
		fake = parent ? Object_create(this.fakePrototype(parent)) : {};
		Object_defineProperties(fake, table);
		this.fakePrototypes.set(table, fake!);
		return fake!;
	}

	/**
	 * `"Element.prototype.innerHTML"` as the object that owns the last name
	 * and that name, walked from this client's global. Null when a step along
	 * the way is missing from this realm.
	 */
	private resolvePath(name: string): { owner: any; prop: string } | null {
		const path = String_split(name, ".");
		const prop = path[path.length - 1];
		let owner: any = this.client.global;
		for (let i = 0; i < path.length - 1; i++) {
			owner = owner?.[path[i]];
		}

		return owner && prop ? { owner, prop } : null;
	}

	// below are the utilities for proxying and trapping dom APIs. They all
	// install through a `Slot`, which is where the layering is explained

	/**
	 * Wrap a method or constructor, named from this client's global.
	 *
	 * Goes outside whatever already wraps the member - and outside
	 * `Intercept`'s implementation of it, if it has one, whose argument
	 * conversion has then already run by the time the handler sees `ctx.args`.
	 */
	Proxy<T extends string>(name: T | readonly T[], handler: Proxy<T>): void {
		if (Array_isArray(name)) {
			for (let i = 0; i < name.length; i++) this.Proxy(name[i], handler);

			return;
		}
		const target = this.resolvePath(name as T);
		if (!target) return;

		this.RawProxy(target.owner, target.prop, handler, name);
	}
	/**
	 * A named `apply`/`construct` pair for one intercepted member.
	 *
	 * With `debugTrampolines` off these are `Reflect.apply` and
	 * `Reflect.construct`, which add no frame and cost nothing. With it on they
	 * are built by `Function` in the page's own realm behind a
	 * `//# sourceURL`, so a stack trace names the member it passed through
	 * instead of showing an anonymous frame inside the client bundle.
	 *
	 * Every crossing goes through the pair - into the interceptor body and back
	 * out to the native - so a member reads the same in a trace whether `Proxy`,
	 * `Trap` or `Intercept` installed it, and an interceptor that returns early
	 * is as visible as one that calls through.
	 *
	 * One `Function` evaluation per member, which with the flag on is every
	 * member `Intercept` installs. That is the price of the flag.
	 */
	private trampoline(member: string): Trampoline {
		if (!this.client.flagEnabled("debugTrampolines")) return UNLABELLED;

		/**
		 * These are interpolated into `//` comments and a `//# sourceURL`, and
		 * a line comment ends at any LineTerminator - LF and CR, but also
		 * U+2028 and U+2029 - and a page can put any of them in `window.name`.
		 * Left in, they close the comment and the rest of the value is
		 * evaluated as source in the page's realm.
		 */
		const line = (value: string) => {
			const raw = String(value);
			let out = "";
			for (let i = 0; i < raw.length; i++) {
				const c = String_charCodeAt(raw, i);
				out +=
					c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029
						? " "
						: String_fromCharCode(c);
			}

			return out;
		};

		const nGlobal = new this.client.native.window(this.client.global);

		let frame: string;
		try {
			// a service worker global has no `name` at all
			frame = line(nGlobal.name) || "<unnamed>";
		} catch {
			frame = "<no frame>";
		}

		try {
			// the snapshots are passed in rather than named in the source: this
			// is the page's realm, so a bare `Reflect.apply` would be looked up
			// on the page's `Reflect` at call time, and replacing it would hand
			// the page a hook into every intercepted call
			return nGlobal.Function(
				"reflectApply",
				"reflectConstruct",
				`"use strict";

// SCRAMJET INTERCEPT
// member: ${line(member)}
// frame: ${frame}
// location: ${line(this.client.url.href)}

function apply(fn, that, args) {
	return reflectApply(fn, that, args);
}

function construct(fn, args, newTarget) {
	return reflectConstruct(fn, args, newTarget);
}

return { apply, construct };

//# sourceURL=${line(member)}.sj`
			)(Reflect_apply, Reflect_construct);
		} catch (err) {
			// a CSP that forbids `Function` is not a reason to lose the member
			dbg.error(`could not build a debug trampoline for ${member}`, err);

			return UNLABELLED;
		}
	}

	/**
	 * The slot for `key` as reached from `target`, made on the first patch to
	 * reach it.
	 *
	 * Null - loudly for a member that cannot be replaced, silently for one this
	 * engine does not have - when there is nothing to patch. Adding a member
	 * that isn't there advertises the patch rather than hiding it.
	 */
	private slotFor(
		target: any,
		key: string | symbol,
		member: string
	): Slot | null {
		// walked rather than read straight off `target`, because where an engine
		// puts an interface's members is not fixed. Blink installs the global
		// scope's own onto the window instance but a worker's onto
		// `WorkerGlobalScope.prototype`, and an own-property-only lookup finds
		// nothing there - so the patch lands on `target` as a *shadowing own
		// property*, which the native does not have and a page can see
		let owner = target;
		while (owner) {
			const existing = this.slots.get(owner)?.get(key);
			if (existing) return existing;

			const descriptor = Object_getOwnPropertyDescriptor(owner, key);
			if (descriptor) {
				if (!descriptor.configurable) {
					dbg.error(`cannot intercept non-configurable ${member}`);

					return null;
				}

				const site: SlotSite = { owner, key, descriptor };
				const value = descriptor.value;

				// the same function under another name. It is one object
				// natively, so it is one slot here, and the next render puts the
				// slot's object in this place too
				const shared =
					typeof value === "function"
						? this.slotsByNative.get(value)
						: undefined;
				if (shared) {
					shared.sites[shared.sites.length] = site;
					this.registerSite(shared, site);
					this.render(shared);

					return shared;
				}

				const slot: Slot = {
					member,
					sites: [site],
					native: descriptor,
					tramp: this.trampoline(member),
					base: null,
					calls: [],
					traps: [],
				};
				this.registerSite(slot, site);
				if (typeof value === "function") this.slotsByNative.set(value, slot);

				return slot;
			}
			owner = Object_getPrototypeOf(owner);
		}

		return null;
	}

	private registerSite(slot: Slot, site: SlotSite): void {
		let keys = this.slots.get(site.owner);
		if (!keys) {
			keys = new _Map<string | symbol, Slot>();
			this.slots.set(site.owner, keys);
		}
		keys.set(site.key, slot);
	}

	/**
	 * Put a slot's objects where the native was, at every site.
	 *
	 * The single place `Proxy`, `Trap` and `Intercept` all install through, so
	 * that a page cannot tell from the *shape* of a member which of the three
	 * touched it - or that any of them did:
	 *
	 *   - onto whichever object owns the member, never as a shadow on the
	 *     object the call site happened to name
	 *   - defined over the top, never `delete`d first, because `delete` moves
	 *     the key to the end of the owner's key order and that ordering is
	 *     observable through `Object.getOwnPropertyNames`
	 *   - carrying the native's own enumerable / configurable / writable rather
	 *     than a guess at them
	 *
	 * Run again on every change. The objects themselves are made once, so this
	 * only ever changes the descriptor's shape - a data property becoming an
	 * accessor when a trap is put over it - and which halves are ours.
	 */
	private render(slot: Slot): void {
		const native = slot.native;
		const isData = !native.get && !native.set;
		const base = slot.base;
		let trapsGet = false;
		let trapsSet = false;
		for (let i = 0; i < slot.traps.length; i++) {
			if (slot.traps[i].get) trapsGet = true;
			if (slot.traps[i].set) trapsSet = true;
		}

		if (slot.calls.length > 0 || base?.value || base?.construct) {
			this.callableFor(slot);
		}

		const next: PropertyDescriptor = {};
		if (isData && slot.traps.length === 0) {
			next.value = slot.callable ?? native.value;
		} else if (isData) {
			// a trap over a data property, which it turns into an accessor. It
			// has no native halves to stand behind, so these are plain
			// functions, and a setter only if some trap declared one - a write
			// nothing handles is dropped
			slot.getter ??= this.dataHalf(slot, "get");
			next.get = slot.getter;
			if (trapsSet) slot.setter ??= this.dataHalf(slot, "set");
			next.set = slot.setter;
		} else {
			// a trap's half with no native half behind it is ignored rather than
			// invented; only `Intercept` can add one
			if ((base?.get || trapsGet) && (native.get || slot.addsGet)) {
				slot.getter ??= this.accessorHalf(slot, "get");
			}
			if ((base?.set || trapsSet) && (native.set || slot.addsSet)) {
				slot.setter ??= this.accessorHalf(slot, "set");
			}
			// both keys, always: `defineProperty` merges a partial descriptor
			// into the one already there, which would keep a half we meant to
			// leave native pointing at whatever was installed before
			next.get = slot.getter ?? native.get;
			next.set = slot.setter ?? native.set;
		}

		for (let i = 0; i < slot.sites.length; i++) {
			const site = slot.sites[i];
			const descriptor: PropertyDescriptor = {
				enumerable: site.descriptor.enumerable,
				configurable: site.descriptor.configurable,
			};
			if ("value" in next) {
				descriptor.value = next.value;
				descriptor.writable = site.descriptor.writable;
			} else {
				descriptor.get = next.get;
				descriptor.set = next.set;
			}
			// the slot's objects are made once, so a new layer usually changes
			// nothing here. Writing them again anyway would drop whatever the
			// page has installed over them since: base, then embedders' layers,
			// then the page's, which still calls through to ours
			const last = site.installed;
			if (
				last &&
				last.value === descriptor.value &&
				last.get === descriptor.get &&
				last.set === descriptor.set
			) {
				continue;
			}
			Object_defineProperty(site.owner, site.key, descriptor);
			site.installed = descriptor;
		}
	}

	/** What the page sees for a method or constructor slot. */
	private callableFor(slot: Slot): any {
		if (slot.callable) return slot.callable;

		const fn = slot.native.value;
		const callable = new Proxy(fn, {
			apply: (_target, thisArg, args) =>
				this.dispatchApply(slot, thisArg, args),
			// only reachable when `fn` is a constructor: a proxy has
			// [[Construct]] exactly when its target does
			construct: (_target, args, newTarget) =>
				this.dispatchConstruct(slot, args, newTarget),
			getOwnPropertyDescriptor: getOwnPropertyDescriptorHandler,
		});
		slot.callable = callable;
		// `Function.prototype.toString` on a proxy renders `function () {
		// [native code] }` - no name - where the native it stands in for
		// renders `function fetch() { [native code] }`. `shared/sourcemaps.ts`
		// unwraps through this table so the real source text answers, and
		// there is only ever the one hop
		this.client.box.unproxy.set(callable, fn);
		// something that later reaches this object under another name is
		// reaching the same member
		this.slotsByNative.set(callable, slot);

		return callable;
	}

	/** One half of an accessor slot, as a proxy over the native half. */
	private accessorHalf(slot: Slot, half: "get" | "set"): any {
		const target = slot.native[half] ?? missingHalf;
		const proxy = new Proxy(target, {
			apply: (_target, thisArg, args) =>
				half === "get"
					? this.dispatchGet(slot, thisArg, args)
					: this.dispatchSet(slot, thisArg, args),
		});
		this.client.box.unproxy.set(proxy, target);

		return proxy;
	}

	/** One half of a data slot a trap has turned into an accessor. */
	private dataHalf(slot: Slot, half: "get" | "set"): any {
		// eslint-disable-next-line @typescript-eslint/no-this-alias
		const patcher = this;
		if (half === "get") {
			return function (this: any) {
				return patcher.dispatchGet(slot, this, []);
			};
		}

		return function (this: any, v: any) {
			patcher.dispatchSet(slot, this, [v]);
		};
	}

	private dispatchApply(slot: Slot, thisArg: any, args: any[]): any {
		const base = slot.base?.value;
		const run = (that: any, a: any[]) =>
			this.applyLayer(slot, slot.calls.length - 1, that, a);

		return base ? base.enter(thisArg, args, run) : run(thisArg, args);
	}

	/** Layer `i` of a method slot, counting inward from the outermost. */
	private applyLayer(slot: Slot, i: number, that: any, args: any[]): any {
		while (i >= 0 && !slot.calls[i].apply) i--;
		if (i < 0) {
			const base = slot.base?.value;

			return base
				? base.body(that, args)
				: slot.tramp.apply(slot.native.value, that, args);
		}

		const at = i;
		const handler = slot.calls[at];
		let returnValue: any = undefined;
		let earlyreturn = false;

		const ctx: ProxyCtx<any, "apply"> = {
			fn: slot.native.value,
			next: (t: any, a: any[]) => this.applyLayer(slot, at - 1, t, a),
			this: that,
			args,
			newTarget: null,
			return: (r: any) => {
				earlyreturn = true;
				returnValue = r;
			},
			call: () => {
				earlyreturn = true;
				returnValue = this.applyLayer(slot, at - 1, ctx.this, ctx.args);

				return returnValue;
			},
		};
		// Called bare, the way `constructLayer` and `Intercept` both do: nothing
		// a handler throws is caught here. An interceptor throwing is not an
		// interceptor broken - `client.errors` exists so members can throw the
		// DOMException the spec asks for, and those are built in scramjet code,
		// so nothing here could tell one from a bug.
		//
		// Catching only to report and rethrow is no better: the rethrow moves the
		// throw site into this file, which re-points the `filename` a page sees
		// on the resulting error at scramjet.js. Nor may this swap
		// `Error.prepareStackTrace` to look at the stack - it is global, and
		// `shared/error.ts` wants it for `cleanErrors`.
		slot.tramp.apply(handler.apply, handler, [ctx]);

		if (earlyreturn) return returnValue;

		return this.applyLayer(slot, at - 1, ctx.this, ctx.args);
	}

	private dispatchConstruct(slot: Slot, args: any[], newTarget: any): any {
		const base = slot.base?.construct;
		const run = (a: any[], nt: any) =>
			this.constructLayer(slot, slot.calls.length - 1, a, nt);

		return base ? base.enter(args, newTarget, run) : run(args, newTarget);
	}

	private constructLayer(
		slot: Slot,
		i: number,
		args: any[],
		newTarget: any
	): any {
		while (i >= 0 && !slot.calls[i].construct) i--;
		if (i < 0) {
			const base = slot.base?.construct;

			return base
				? base.body(args, newTarget)
				: slot.tramp.construct(slot.native.value, args, newTarget);
		}

		const at = i;
		const handler = slot.calls[at];
		let returnValue: any = undefined;
		let earlyreturn = false;

		const ctx: ProxyCtx<any, "construct"> = {
			fn: slot.native.value,
			next: (a: any[], nt: any = ctx.newTarget) =>
				this.constructLayer(slot, at - 1, a, nt),
			this: null,
			args,
			newTarget,
			return: (r: any) => {
				earlyreturn = true;
				returnValue = r;
			},
			call: () => {
				earlyreturn = true;
				returnValue = this.constructLayer(
					slot,
					at - 1,
					ctx.args,
					ctx.newTarget
				);

				return returnValue;
			},
		};

		slot.tramp.apply(handler.construct, handler, [ctx]);

		if (earlyreturn) return returnValue;

		return this.constructLayer(slot, at - 1, ctx.args, ctx.newTarget);
	}

	private dispatchGet(slot: Slot, thisArg: any, args: any[]): any {
		const base = slot.base?.get;
		const run = (that: any) => this.getLayer(slot, slot.traps.length - 1, that);

		return base ? base.enter(thisArg, args, run) : run(thisArg);
	}

	private getLayer(slot: Slot, i: number, that: any): any {
		while (i >= 0 && !slot.traps[i].get) i--;
		if (i < 0) {
			const base = slot.base?.get;
			if (base) return base.body(that, []);

			// `native` is the descriptor from the *owner*, so this answers with
			// the real value for an inherited member. Read off the object the
			// call site named it would have been undefined, and a trap that
			// falls through to `ctx.get()` would have silently erased the
			// member it was wrapping
			const native = slot.native;
			if (native.get) return slot.tramp.apply(native.get, that, []);

			return slot.callable ?? native.value;
		}

		const handler = slot.traps[i];

		return slot.tramp.apply(handler.get, handler, [
			this.trapCtx(slot, i, that),
		]);
	}

	private dispatchSet(slot: Slot, thisArg: any, args: any[]): any {
		const base = slot.base?.set;
		const run = (that: any, a: any[]) =>
			this.setLayer(slot, slot.traps.length - 1, that, a[0]);

		return base ? base.enter(thisArg, args, run) : run(thisArg, args);
	}

	private setLayer(slot: Slot, i: number, that: any, v: any): void {
		while (i >= 0 && !slot.traps[i].set) i--;
		if (i < 0) {
			const base = slot.base?.set;
			if (base) {
				base.body(that, [v]);
			} else if (slot.native.set) {
				slot.tramp.apply(slot.native.set, that, [v]);
			}

			return;
		}

		const handler = slot.traps[i];
		slot.tramp.apply(handler.set, handler, [this.trapCtx(slot, i, that), v]);
	}

	/** The context trap `i` runs with: one per access, so a re-entrant one keeps its own `this`. */
	private trapCtx(slot: Slot, i: number, that: any): TrapCtx<any> {
		const ctx: TrapCtx<any> = {
			this: that,
			get: () => this.getLayer(slot, i - 1, ctx.this),
			set: (v: any) => this.setLayer(slot, i - 1, ctx.this, v),
		};

		return ctx;
	}

	/**
	 * Wrap the method or constructor `prop` reached from `target`.
	 *
	 * `target` only says where the lookup starts: the member is patched on
	 * whichever object in its prototype chain owns it, so this wraps it for
	 * every object that inherits it, never for `target` alone.
	 */
	RawProxy(target: any, prop: string, handler: Proxy<any>, debugname?: string) {
		if (!target) return;
		if (!prop) return;

		const member = debugname ?? prop;
		const slot = this.slotFor(target, prop, member);
		if (!slot) return;

		if (typeof slot.native.value !== "function") {
			dbg.error(`cannot proxy ${member}: it is not a method`);

			return;
		}
		if (Array_includes(slot.calls, handler)) return;

		slot.calls[slot.calls.length] = handler;
		this.render(slot);
	}

	/** Wrap an attribute, named from this client's global. See `RawTrap`. */
	Trap<T extends string>(name: T | readonly T[], descriptor: Trap<T>): void {
		if (Array_isArray(name)) {
			for (let i = 0; i < name.length; i++) this.Trap(name[i], descriptor);

			return;
		}
		const target = this.resolvePath(name as T);
		if (!target) return;

		this.RawTrap(target.owner, target.prop, descriptor, name);
	}

	/**
	 * Wrap the attribute `prop` reached from `target`, outside whatever already
	 * wraps it. Found and patched the way `RawProxy` finds and patches.
	 */
	RawTrap(
		target: any,
		prop: string,
		descriptor: Trap<any>,
		debugname?: string
	) {
		if (!target) return;
		if (!prop) return;

		const slot = this.slotFor(target, prop, debugname ?? prop);
		if (!slot) return;

		// an accessor's halves are replaced, never invented: a readonly
		// attribute with a setter is a shape no browser has. A data property has
		// no halves to match, so a trap over one may declare whichever it needs
		const native = slot.native;
		const isAccessor = !!(native.get || native.set);
		const usable =
			(descriptor.get && (!isAccessor || native.get || slot.addsGet)) ||
			(descriptor.set && (!isAccessor || native.set || slot.addsSet));
		// a trap whose every declared half was refused - a setter-only trap
		// over a readonly attribute. Leave the member alone rather than
		// rewrite its descriptor with itself
		if (!usable) return;
		if (Array_includes(slot.traps, descriptor)) return;

		slot.traps[slot.traps.length] = descriptor;
		this.render(slot);
	}

	/**
	 * Install scramjet's own implementation of an interface's members:
	 * `handler` is a class extending the interface, and each member it declares
	 * becomes the innermost layer of that member's slot.
	 */
	intercept(handler: any): void {
		// the one implementation of a member is scramjet's, and every module
		// has installed its own by now. Anything after is layering on top of
		// it, which is what `Proxy` and `Trap` are for
		if (this.interceptClosed) {
			throw new Error(
				"client.Intercept() after client.hook() - wrap the member with client.Proxy() or client.Trap() instead"
			);
		}

		const client = this.client;
		const foreignbaseclass = Object_getPrototypeOf(handler);
		const globalname: string =
			foreignbaseclass[IFACE_NAME] ?? foreignbaseclass.name;
		const isglobal = foreignbaseclass === GlobalScope;
		const classname = isglobal ? "window" : globalname;
		const baseclass = isglobal ? client.global : client.global[classname];
		if (!baseclass) return;

		const prototypeDescs: Record<string | symbol, PropertyDescriptor> =
			Object_getOwnPropertyDescriptors(handler.prototype);
		const staticDescs: Record<string | symbol, PropertyDescriptor> =
			Object_getOwnPropertyDescriptors(handler);

		// create a fake parent prototype for the handler, so that `super.method()` calls resolve to the native store versions
		Object_setPrototypeOf(
			handler.prototype,
			this.fakePrototype(client.natives(classname)!)
		);

		// a static `super.x()` must reach the native, not whatever is installed
		// on the live constructor now: a layer put on a static before this
		// (an embedder's, before hook) is the slot's own callable, and calling
		// that from the slot's base would come straight back in
		if (isglobal) {
			// the global's statics are its own members, which its native table
			// already holds as they were before anything was installed - and
			// copying a thousand of them for each declaration is most of what
			// setting up a realm costs
			Object_setPrototypeOf(
				handler,
				this.fakePrototype(client.natives("window")!)
			);
		} else {
			const fakeStatics = {};
			const statics = Object_getOwnPropertyDescriptors(baseclass);
			const staticSlots = this.slots.get(baseclass);
			if (staticSlots) {
				for (const key of drain(Reflect_ownKeys(statics))) {
					const slot = staticSlots.get(key);
					if (slot) statics[key as any] = slot.native;
				}
			}
			Object_defineProperties(fakeStatics, statics);
			Object_setPrototypeOf(handler, fakeStatics);
		}

		/**
		 * One half of `Intercept`'s implementation of a member, as the
		 * innermost layer of its slot.
		 */
		const createBase = (
			body: (...args: any[]) => any,
			old: ((...args: any[]) => any) | undefined,
			validate: IDLValidator | undefined,
			tramp: Trampoline
		): SlotBase => {
			// settled once, at install time, rather than on every call
			const isAsync =
				Object_getPrototypeOf(body) === AsyncFunction_prototype ||
				String_startsWith(
					String_trim(idlSignature(body)?.returns ?? ""),
					"Promise<"
				);
			const target = old || missingHalf;

			return {
				enter: (thisArg, args, next) => {
					// https://webidl.spec.whatwg.org/#dfn-create-operation-function
					// step 2, and the identical step in "create an attribute
					// getter" and "create an attribute setter": "Let esValue be
					// the this value, if it is not null or undefined, or the
					// current realm's global object otherwise."
					//
					// This is what makes an unqualified `addEventListener(...)`
					// work. The reference resolves against the global environment
					// record, whose WithBaseObject is undefined, so the native is
					// called with a `this` of undefined and WebIDL substitutes the
					// global. An interceptor body is strict-mode code, so without
					// this it sees that undefined instead - and then either throws
					// where a browser does not, or keys per-target state on a
					// primitive, which a WeakMap refuses.
					//
					// For an interface the global does not implement, the body's
					// own `super.x()` brand-checks it and raises exactly the
					// TypeError the native would have.
					const that =
						thisArg === null || thisArg === undefined ? client.global : thisArg;

					const invoke = () => {
						// https://webidl.spec.whatwg.org/#dfn-create-operation-function
						// checks the receiver here. That is left to the native, so a
						// wrong one is refused only after `validate` has converted
						// the arguments, which can run page code. See #117
						//
						// rejected: the native raises the error it would have, on
						// the object it would have been called on natively
						if (validate && !validate(args)) {
							const receiver = client.box.receiverTargets.get(that) ?? that;

							return tramp.apply(target, receiver, args);
						}

						return next(that, args);
					};

					// Promise-returning operations reject for *all* binding
					// exceptions, including receiver checks, conversion, and the
					// native fallback - and for a wrapper's throw, which runs
					// inside the same operation
					return isAsync ? client.relevantPromise(that, invoke) : invoke();
				},
				body: (that, args) => tramp.apply(body, that, args),
			};
		};

		const writePrototypeField = (
			key: string | symbol,
			prototype: any,
			handlerDescriptor: PropertyDescriptor
		) => {
			const member = `${classname}.${String(key)}`;
			const slot = this.slotFor(prototype, key, member);
			if (!slot) return;
			if (slot.base) {
				dbg.error(
					`${member} was already intercepted - one member has one implementation, so the second is being skipped`
				);

				return;
			}

			const old = slot.native;
			const base: NonNullable<Slot["base"]> = {};

			if (old.get || old.set) {
				if (handlerDescriptor.get && !old.get) {
					dbg.warn(
						`Intercept(${member}) adds a getter absent from the native attribute`
					);
					slot.addsGet = true;
				}
				if (handlerDescriptor.set && !old.set) {
					dbg.warn(
						`Intercept(${member}) adds a setter absent from the native attribute`
					);
					slot.addsSet = true;
				}
				// a getter takes no arguments, so there is nothing to validate on one
				if (handlerDescriptor.get) {
					base.get = createBase(
						handlerDescriptor.get,
						old.get,
						undefined,
						slot.tramp
					);
				}
				if (handlerDescriptor.set) {
					base.set = createBase(
						handlerDescriptor.set,
						old.set,
						memberValidator(client.box, handlerDescriptor.set, true),
						slot.tramp
					);
				}
			} else if ("value" in handlerDescriptor) {
				base.value = createBase(
					handlerDescriptor.value,
					old.value,
					memberValidator(client.box, handlerDescriptor.value),
					slot.tramp
				);
			} else {
				return;
			}

			slot.base = base;
			this.render(slot);
		};

		/**
		 * Whether `key` is a property the class syntax generated rather than a
		 * member the interceptor declared.
		 */
		const isClassMetadata = (
			key: string | symbol,
			desc: PropertyDescriptor,
			isStatic: boolean
		): boolean => {
			if (key === "prototype") return true;
			// the only own property class evaluation puts on `.prototype`
			if (!isStatic) return key === "constructor";
			if (key !== "length" && key !== "name") return false;

			return "value" in desc && desc.writable === false;
		};

		for (const prop of drain(Reflect_ownKeys(prototypeDescs))) {
			const classDesc = prototypeDescs[prop];
			if (isClassMetadata(prop, classDesc, false)) continue;
			if (isConstructorMember(classDesc.value)) continue;
			writePrototypeField(prop, baseclass.prototype, classDesc);
		}
		for (const prop of drain(Reflect_ownKeys(staticDescs))) {
			const handlerDesc = staticDescs[prop];
			if (isClassMetadata(prop, handlerDesc, true)) continue;
			const value = handlerDesc.value;
			if (value && isConstructorMember(value)) {
				const member = `new ${globalname}`;
				// the interface object isn't a field of anything but the global,
				// so the class itself is the member
				const slot = this.slotFor(client.global, globalname, member);
				if (!slot) continue;
				if (slot.base) {
					dbg.error(
						`${member} was already intercepted - one member has one implementation, so the second is being skipped`
					);
					continue;
				}

				const nativeCtor = slot.native.value;
				const validate = memberValidator(client.box, value);
				const tramp = slot.tramp;

				slot.base = {
					construct: {
						enter: (args, newTarget, next) => {
							// a rejected argument list has to reach the native as a
							// *construction*, or the page sees "cannot be invoked
							// without 'new'" where it should see the arity TypeError
							if (validate && !validate(args)) {
								return tramp.construct(nativeCtor, args, newTarget);
							}

							return next(args, newTarget);
						},
						body: (args, newTarget) => {
							// `new this(...)` in a `@Constructor` body has to reach the
							// native with the *page's* newTarget. Were the body handed the
							// bare native constructor, `class Sub extends Request {}`
							// would produce an instance carrying `Request.prototype`, and
							// `new Sub() instanceof Sub` would be false. A plain
							// `new Request(...)` names the slot's object as its
							// newTarget and wants the native constructor itself, which
							// is both the common case and the one that allocates nothing
							const construct =
								newTarget === slot.callable
									? nativeCtor
									: new Proxy(nativeCtor, {
											construct: (_target, inner) =>
												tramp.construct(nativeCtor, inner, newTarget),
										});

							// `construct` is the body's `this`, which is what makes
							// the `new this()` syntax work
							const constructed = tramp.apply(value, construct, args);

							// a `@Constructor` body that returns nothing means
							// "construct normally with the arguments as coerced",
							// which is what `webidl.ts` documents it as. It cannot be
							// left to fall out of the trap: `undefined` out of
							// [[Construct]] is a hard "proxy [[Construct]] must return
							// an object" TypeError rather than a pass-through. The
							// rejection path above always hands back an object, so
							// this only ever catches a body that declined to build one
							if (constructed === undefined) {
								return tramp.construct(nativeCtor, args, newTarget);
							}

							return constructed;
						},
					},
				};
				this.render(slot);

				// https://webidl.spec.whatwg.org/#interface-prototype-object
				// "The interface prototype object must also have a property
				// named `constructor` [...] whose value is a reference to the
				// interface object."
				//
				// The page-visible interface object is now the slot's object, so
				// leaving the native one on the prototype makes
				// `X.prototype.constructor === X` false - an identity that holds
				// for every interface in every engine, and so a one-expression
				// enumeration of exactly which interfaces we construct through.
				// Reaching it is enough: it holds the same native function, so
				// `slotFor` puts it in the same slot, with the native's own
				// attributes (writable, not enumerable, configurable).
				//
				// Only when the prototype's `constructor` is the very function
				// being replaced. A legacy factory - `Audio`, `Image`, `Option` -
				// is not an interface object and does not own its `.prototype`:
				// `Audio.prototype` *is* `HTMLAudioElement.prototype`, whose
				// `constructor` correctly names `HTMLAudioElement`. Rewriting
				// that one would break the identity for the interface it really
				// belongs to, which is the same bug one interface over.
				const prototype = nativeCtor.prototype;
				const constructorDescriptor =
					prototype &&
					Object_getOwnPropertyDescriptor(prototype, "constructor");
				if (
					constructorDescriptor &&
					(constructorDescriptor.value === nativeCtor ||
						constructorDescriptor.value === slot.callable)
				) {
					this.slotFor(
						prototype,
						"constructor",
						`${globalname}.prototype.constructor`
					);
				}
			} else {
				// normal static method
				writePrototypeField(prop, baseclass, handlerDesc);
			}
		}
	}
}
