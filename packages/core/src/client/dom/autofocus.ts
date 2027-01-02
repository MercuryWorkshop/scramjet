/**
 * `autofocus` in the emulated top-level.
 *
 * https://html.spec.whatwg.org/multipage/interaction.html#flush-autofocus-candidates
 *
 * The browser does this once for the real top-level and every frame in it,
 * which an embedder has usually used up before a site is opened. So the site's
 * top document gets a turn of its own: a look in every frame until it has
 * loaded, over at the first field that takes the focus. What the embedder has
 * focused keeps it.
 */

import { ScramjetClient } from "@client/index";
import { Reflect_apply, _Set } from "@/shared/snapshot";

export default function (client: ScramjetClient, self: Self) {
	if (!client.isEmulatedTop) return;

	// on Back and on a reload the browser puts the page back where it was
	// scrolled to, which a focus() before that would undo
	const navigation = self.performance.getEntriesByType("navigation")[0];
	if ((navigation as PerformanceNavigationTiming)?.type !== "navigate") return;

	const { focus } = self.HTMLElement.prototype;
	const nWindow = new client.native.window(self);
	const nDocument = new client.native.Document(self.document);

	// each gets one try: a field that is hidden now doesn't take the focus when
	// the site shows it
	const tried = new _Set<Element>();

	/** Whether the turn is over. */
	const look = (): boolean => {
		const candidates = nDocument.querySelectorAll("[autofocus]");
		if (!candidates[0]) return false;

		const nothingFocused = () => {
			const active = nDocument.activeElement;

			return (
				!active ||
				active === nDocument.body ||
				active === nDocument.documentElement
			);
		};
		if (
			!nDocument.hasFocus() ||
			!nothingFocused() ||
			nDocument.querySelector(":target")
		) {
			return true;
		}

		// by index until there is none: the page can have replaced `length`
		for (let i = 0; candidates[i] && nothingFocused(); i++) {
			if (tried.has(candidates[i])) continue;
			tried.add(candidates[i]);
			try {
				// does nothing on one that can't have the focus
				Reflect_apply(focus, candidates[i], []);
			} catch {
				// an SVG element, whose `focus` is another method
			}
		}

		return !nothingFocused();
	};

	const everyFrame = () => {
		if (!look() && nDocument.readyState !== "complete")
			nWindow.requestAnimationFrame(everyFrame);
	};
	nWindow.requestAnimationFrame(everyFrame);
}
