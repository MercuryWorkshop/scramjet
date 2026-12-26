import { ScramjetClient } from "@client/index";
import { Tap } from "@/Tap";
import { iswindow } from "@client/entry";
import { wrapStringList } from "@client/dom/stringlist";
import { serializeOriginKey } from "@client/shared/postmessage";
import {
	Reflect_apply,
	Object_setPrototypeOf,
	_URL,
	Object_defineProperty,
	Object_getOwnPropertyDescriptor,
	drain,
} from "@/shared/snapshot";

/**
 * The serialized origin of every document this one is nested in, parent
 * first: the ancestor origins list.
 *
 * Walked through scramjet's frames rather than the real tree, and stopped at
 * the first parent scramjet does not control - the embedder the site is
 * presented as top-level in, which is also where `window.top` stops. Each
 * origin is serialized the way `MessageEvent.origin` serializes it, so an
 * opaque one (a sandboxed frame, a `data:` document) says "null".
 *
 * https://html.spec.whatwg.org/multipage/nav-history-apis.html#concept-location-ancestor-origins-list
 */
function collectAncestorOrigins(client: ScramjetClient): string[] {
	const origins: string[] = [];
	let parent = client.parentFrame();
	while (typeof parent === "object") {
		origins[origins.length] = serializeOriginKey(parent.originKey);
		parent = parent.parentFrame();
	}

	return origins;
}

export function createLocationProxy(client: ScramjetClient, self: GlobalThis) {
	const Location = iswindow ? self.Location : self.WorkerLocation;
	// location cannot be Proxy()d
	const fakeLocation: any = {};
	Object_setPrototypeOf(fakeLocation, Location.prototype);
	fakeLocation.constructor = Location;

	// for some reason it's on the object for Location and on the prototype for WorkerLocation??
	const descriptorSource = iswindow ? self.location : Location.prototype;
	const urlprops = [
		"protocol",
		"hash",
		"host",
		"hostname",
		"href",
		"origin",
		"pathname",
		"port",
		"search",
	];
	for (const prop of drain(urlprops)) {
		const native = Object_getOwnPropertyDescriptor(descriptorSource, prop);
		if (!native) continue;

		const desc: Partial<PropertyDescriptor> = {
			configurable: false,
			enumerable: true,
		};
		if (native.get) {
			desc.get = new Proxy(native.get, {
				apply() {
					return client.url[prop];
				},
			});
		}
		if (native.set) {
			desc.set = new Proxy(native.set, {
				apply(target, that, args) {
					if (prop === "href") {
						// special case
						client.url = args[0];

						return;
					}
					if (prop === "hash") {
						// the real URL's fragment is the site's, as it was written
						// (see `rewriteUrl`), so the native setter's own steps are
						// the right ones - including doing nothing at all when the
						// fragment is unchanged
						self.location.hash = args[0];
						Tap.dispatch(
							client.hooks.lifecycle.navigate,
							{
								type: "hashchange",
							},
							{
								url: client.url.href,
							}
						);

						return;
					}
					const url = new _URL(client.url.href);
					url[prop] = args[0];
					client.url = url;
				},
			});
		}
		Object_defineProperty(fakeLocation, prop, desc);
	}

	// functions
	fakeLocation.toString = new Proxy(self.location.toString, {
		apply() {
			return client.url.href;
		},
	});

	if (self.location.valueOf)
		fakeLocation.valueOf = new Proxy(self.location.valueOf, {
			apply() {
				return fakeLocation;
			},
		});
	if (self.location.assign)
		fakeLocation.assign = new Proxy(self.location.assign, {
			apply(target, that, args) {
				args[0] = client.rewriteUrl(args[0], { navigateType: "location" });
				Reflect_apply(target, self.location, args);
				Tap.dispatch(
					client.hooks.lifecycle.navigate,
					{
						type: "location",
					},
					{
						url: client.url.href,
					}
				);
			},
		});
	if (self.location.reload)
		fakeLocation.reload = new Proxy(self.location.reload, {
			apply(target, that, args) {
				Reflect_apply(target, self.location, args);
			},
		});
	if (self.location.replace)
		fakeLocation.replace = new Proxy(self.location.replace, {
			apply(target, that, args) {
				args[0] = client.rewriteUrl(args[0], { navigateType: "location" });
				Reflect_apply(target, self.location, args);

				Tap.dispatch(
					client.hooks.lifecycle.navigate,
					{
						type: "location",
					},
					{
						url: client.url.href,
					}
				);
			},
		});

	// https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-location-ancestororigins
	//
	// The native list names the frames scramjet runs in, so it cannot be handed
	// over. It is the same object on every read for as long as the frame is in
	// its tree, and Chrome answers with a new, empty one once it is not - so
	// the list here lasts as long as the native one it stands for.
	// Only where the browser has the member at all, as it would be natively.
	const ancestorOrigins = iswindow
		? Object_getOwnPropertyDescriptor(self.location, "ancestorOrigins")
		: undefined;
	if (ancestorOrigins?.get) {
		const nativeGet = ancestorOrigins.get;
		// this document's, where `self.location` is the next one's once the
		// frame navigates
		const nativeLocation = self.location;
		let native: DOMStringList | undefined;
		let list: DOMStringList | undefined;
		Object_defineProperty(fakeLocation, "ancestorOrigins", {
			configurable: false,
			enumerable: true,
			get: new Proxy(nativeGet, {
				apply() {
					const current: DOMStringList = Reflect_apply(
						nativeGet,
						nativeLocation,
						[]
					);
					if (current !== native) {
						native = current;
						list = wrapStringList(
							client,
							current,
							0 in current ? collectAncestorOrigins(client) : []
						);
					}

					return list;
				},
			}),
		});
	}

	return fakeLocation;
}
