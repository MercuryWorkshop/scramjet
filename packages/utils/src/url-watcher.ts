import { unrewriteUrl } from "@mercuryworkshop/scramjet";
import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";

export type UrlWatcherOptions = {};

/**
 * Runs a callback with the URL of each document the site opens in a Frame, and
 * again whenever that URL changes: by history.pushState/replaceState, a new hash,
 * or Back and Forward between those.
 * An HTML page is reported when it starts, anything else (a PDF, an image, a text
 * file) once it has loaded.
 * For only true navigation events, use the Frame.hooks.init.post hook.
 */
export class UrlWatcherPlugin extends ManagedPlugin {
	constructor(
		private onUrlChange: (url: string) => void,
		private options: UrlWatcherOptions = {}
	) {
		super("url-watcher", []);
	}

	install(frame: Frame): void {
		const { element, context } = frame;
		// By document, so that a new one is reported even if its URL is the old one:
		// the embedder may show another by now, one that redirected here.
		const reported = new WeakMap<Document, string>();

		// Always where the frame is, never the URL a page asks for: that may turn
		// out to be a download, and then the document stays.
		const notify = () => {
			const document = element.contentDocument;
			// the browser's error page can't be read, and the rest are the embedder's own
			if (!document?.location.href.startsWith(context.prefix.href)) return;

			const url = unrewriteUrl(document.location.href, context);
			if (reported.get(document) === url) return;
			reported.set(document, url);
			this.onUrlChange(url);
		};

		// the only sign of a document that scramjet doesn't run in, like a PDF
		element.addEventListener("load", notify);

		this.tap(frame.hooks.init.post, ({ client, window, isTopLevel }) => {
			if (!isTopLevel) return;

			notify();

			this.tap(client.hooks.lifecycle.navigate, notify);
			window.addEventListener("popstate", notify, { capture: true });
			window.addEventListener("hashchange", notify, { capture: true });
		});
	}
}
