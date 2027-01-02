import {
	_Map,
	Object_create,
	Object_defineProperty,
	Object_getOwnPropertyDescriptor,
	Object_getPrototypeOf,
	Object_setPrototypeOf,
	Reflect_ownKeys,
} from "@/shared/snapshot";

/**
 * The interfaces `client.native` has. They are saved in every realm before its
 * page runs, so each one costs every page and frame a little: list what is
 * used, no more.
 */
export const NATIVE_INTERFACES = [
	"AbortSignal",
	"Attr",
	"Blob",
	"Cache",
	"CharacterData",
	"CookieStore",
	"CustomElementRegistry",
	"DOMImplementation",
	"Document",
	"DocumentFragment",
	"Element",
	"Event",
	"EventSource",
	"EventTarget",
	"FileSystemDirectoryHandle",
	"HTMLIFrameElement",
	"HTMLTemplateElement",
	"Headers",
	"IDBFactory",
	"MessageEvent",
	"NamedNodeMap",
	"Node",
	"PerformanceEntry",
	"ProcessingInstruction",
	"Range",
	"Request",
	"Response",
	"ShadowRoot",
	"Storage",
	"SubmitEvent",
	"TrustedHTML",
	"TrustedScript",
	"TrustedScriptURL",
	"TrustedTypePolicyFactory",
	// for LinkHandlerPlugin, in utils
	"UserActivation",
	"WebSocketError",
] as const;

/**
 * The members of the global that `client.native.window` has. By name, because
 * reading all twelve hundred makes the browser build every interface there is.
 */
export const NATIVE_GLOBALS = [
	"EvalError",
	"Function",
	"Headers",
	"Promise",
	"Request",
	"TypeError",
	"closed",
	"document",
	"eval",
	"fetch",
	"frameElement",
	"importScripts",
	"name",
	"open",
	"opener",
	"origin",
	"parent",
	"postMessage",
	"reportError",
	"requestAnimationFrame",
	"setInterval",
	"setTimeout",
	"trustedTypes",
] as const;

export type NativeInterface = (typeof NATIVE_INTERFACES)[number];
type NativeGlobal = (typeof NATIVE_GLOBALS)[number];

export type NativeViews = Record<NativeInterface, new (object: any) => any> & {
	window: new (global: any) => Record<NativeGlobal, any>;
};

/** The descriptor of `object[key]`, own or inherited. */
export function findDescriptor(
	object: object,
	key: string | symbol
): PropertyDescriptor | undefined {
	for (let o = object; o; o = Object_getPrototypeOf(o)) {
		const descriptor = Object_getOwnPropertyDescriptor(o, key);
		if (descriptor) return descriptor;
	}
}

/** Defines `from[key]` on `to`, if `from` has it, own or inherited. */
export function copyMember(from: object, key: string | symbol, to: object) {
	const descriptor = findDescriptor(from, key);
	if (!descriptor) return;
	// defining reads the fields it lacks off `Object.prototype`, where a page
	// that makes a frame may have put a `get` or `set`
	Object_setPrototypeOf(descriptor, null);
	Object_defineProperty(to, key, descriptor);
}

/** Copies of a realm's objects as the browser made them. */
export class SavedObjects {
	private copies = new _Map<object, object>();

	/**
	 * The copy of `object`, which inherits from the copies of its prototypes.
	 * Made on the first call, so that has to come before any change to
	 * `object`.
	 */
	copyOf(object: object): any {
		let copy = this.copies.get(object);
		if (!copy) {
			const parent = Object_getPrototypeOf(object);
			copy = Object_create(parent ? this.copyOf(parent) : null) as object;
			for (const key of Reflect_ownKeys(object)) {
				copyMember(object, key, copy);
			}
			this.copies.set(object, copy);
		}

		return copy;
	}
}
