/**
 * `DOMStringList`s whose contents scramjet decides - `location.ancestorOrigins`,
 * whose native list names the proxy's frames rather than the site's.
 *
 * A list cannot be constructed, so what the page is handed is a Proxy over a
 * real one: it keeps the real list's prototype, brand and `toString` tag, and
 * answers its indices from the strings it was given. The members live on the
 * prototype, so they are intercepted rather than copied onto the wrapper - the
 * same split `NamedNodeMap` uses in `dom/attr.ts` - and answer for a wrapper
 * from its strings, and for any other list from the native.
 *
 * Accessors on the prototype are read with the wrapper as their receiver, as
 * they are with the list natively, so the members only ever have to recognise
 * the wrapper - one WeakMap lookup, which is all an unrelated list (an
 * IndexedDB `objectStoreNames`) pays on its way to the native.
 *
 * https://html.spec.whatwg.org/multipage/common-dom-interfaces.html#the-domstringlist-interface
 */

import { ScramjetClient } from "@client/index";
import { Arguments, Returns, Type } from "@client/webidl";
import { indexOf } from "@client/dom/attr";
import {
	Object_getOwnPropertyDescriptor,
	Object_getPrototypeOf,
	Reflect_deleteProperty,
	Reflect_get,
	Reflect_has,
	Reflect_ownKeys,
	String,
	drain,
} from "@/shared/snapshot";

/**
 * A `DOMStringList` that says `strings`, made over `native`, whose own
 * contents are then never shown. `strings` is not copied: the list is a view
 * of it, the way a native list is a view of its owner's state.
 */
export function wrapStringList(
	client: ScramjetClient,
	native: DOMStringList,
	strings: string[]
): DOMStringList {
	const prototype = Object_getPrototypeOf(native);

	const wrapper = new Proxy(native, {
		// the receiver (this wrapper) is forwarded, so `length` reaches the
		// interceptor below with the wrapper as `this`, as it would natively
		get(target, prop, receiver) {
			const index = indexOf(prop);
			if (index !== -1) {
				if (index < strings.length) return strings[index];

				// past the end it is an ordinary lookup, which on a legacy
				// platform object skips its own (supported) indices entirely
				return Reflect_get(prototype, prop, receiver);
			}

			return Reflect_get(target, prop, receiver);
		},

		has(target, prop) {
			const index = indexOf(prop);
			if (index !== -1)
				return index < strings.length || Reflect_has(prototype, prop);

			return Reflect_has(target, prop);
		},

		ownKeys(target) {
			const keys: (string | symbol)[] = [];
			for (let i = 0; i < strings.length; i++) keys[keys.length] = String(i);
			// expandos, minus the native's indices, which are the proxy's frames
			const own = Reflect_ownKeys(target);
			for (const key of drain(own)) {
				if (indexOf(key) === -1) keys[keys.length] = key;
			}

			return keys;
		},

		getOwnPropertyDescriptor(target, prop) {
			const index = indexOf(prop);
			if (index !== -1) {
				if (index >= strings.length) return undefined;

				return {
					value: strings[index],
					writable: false,
					enumerable: true,
					configurable: true,
				};
			}

			return Object_getOwnPropertyDescriptor(target, prop);
		},

		deleteProperty(target, prop) {
			// a supported index cannot be deleted; anything else is ordinary
			const index = indexOf(prop);
			if (index !== -1) return index >= strings.length;

			return Reflect_deleteProperty(target, prop);
		},
	});
	client.box.stringListContents.set(wrapper, strings);
	client.box.receiverTargets.set(wrapper, native);

	return wrapper;
}

export default function (client: ScramjetClient, _self: Self) {
	const contents = client.box.stringListContents;

	/* eslint-disable scramjet-core/intercept-brand-check --
	   the early return answers only for a receiver found in `contents`, and
	   nothing is put there but a wrapper made over a real list above. Every
	   other receiver goes to `super`, which is the native's own brand check. */
	client.Intercept(class extends DOMStringList {
		@Type("unsigned long")
		get length(): number {
			const strings = contents.get(this);
			if (strings) return strings.length;

			return super.length;
		}

		@Arguments("unsigned long")
		@Returns("DOMString?")
		item(index: number): string | null {
			const strings = contents.get(this);
			if (strings) return index < strings.length ? strings[index] : null;

			return super.item(index);
		}

		@Arguments("DOMString")
		@Returns("boolean")
		contains(string: string): boolean {
			const strings = contents.get(this);
			if (!strings) return super.contains(string);

			for (const candidate of drain(strings)) {
				if (candidate === string) return true;
			}

			return false;
		}
	});
	/* eslint-enable scramjet-core/intercept-brand-check */
}
