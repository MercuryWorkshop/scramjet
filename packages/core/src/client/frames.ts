import type { ScramjetClient } from "@client/index";
import { String_startsWith } from "@/shared/snapshot";
import { SCRAMJETCLIENT } from "@/symbols";

/**
 * Hooks the windows of a document's frames.
 *
 * An unhooked window has the browser's own `fetch`, and what a page asks of it
 * goes past the proxy. A page reaches a frame's window through `contentWindow`,
 * which `dom/frames.ts` hooks, but also as `frames[0]`, `frames.name` or
 * `window[0]`, which nothing can.
 */
export class FrameHooks {
	constructor(private client: ScramjetClient) {}

	/**
	 * Hooks every frame that is inserted into `document` and has no page to
	 * load, before the script that inserted it goes on: the browser fires such a
	 * frame's `load` during the insertion.
	 *
	 * Frames in a shadow tree fire theirs unseen, but have no index or name.
	 */
	watch(document: Document) {
		// a second time does nothing, as it's the same listener
		new this.client.native.EventTarget(document).addEventListener(
			"load",
			this.onLoad,
			true
		);
	}

	/** Hands back `window`, of the frame `element`, hooked if it wasn't. */
	hook(window: Window | null, element: Element): Window | null {
		try {
			if (window && !(SCRAMJETCLIENT in window)) {
				this.client.init.hookSubcontext(
					window as Self,
					element as HTMLIFrameElement
				);
			}
		} catch {
			// cross-origin, so there is no reaching into it from here
		}

		return window;
	}

	private onLoad = (event: Event) => {
		const { native } = this.client;
		const target = new native.Event(event).target as Element;
		// a page can dispatch one at any node
		if (new native.Node(target).nodeType !== 1) return;

		const name = new native.Element(target).localName;
		if (name !== "iframe" && name !== "frame") return;

		const { contentWindow } =
			name === "iframe"
				? new native.HTMLIFrameElement(target)
				: new native.HTMLFrameElement(target);
		if (isBlank(contentWindow)) this.hook(contentWindow, target);
	};
}

/**
 * Whether a frame has loaded nothing. Any other page brings scramjet with it,
 * and an answer that can't, like the image of a tracking pixel, has no script of
 * its own. Pages have dozens of those, and hooking takes milliseconds.
 */
function isBlank(window: Window | null): boolean {
	try {
		return !!window && String_startsWith(window.location.href, "about:blank");
	} catch {
		// cross-origin
		return false;
	}
}
