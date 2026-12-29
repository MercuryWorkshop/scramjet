import { ScramjetHeaders } from "@mercuryworkshop/scramjet";
import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";

/**
 * Intercepts top-level navigation requests (triggered by clicking "open in new tab" on a link, or window.open)
 * Without this plugin, they would open without the proxy shell, which is usually undesired.
 * give a callback telling it how to redirect back to the proxy shell.
 */
export class CatchEscapedLinksPlugin extends ManagedPlugin {
	constructor(private toLocation: (url: URL) => string | URL) {
		super("catch-escaped-links", []);
	}

	install(frame: Frame): void {
		this.tap(
			frame.hooks.fetch.intercept,
			(context, props) => {
				if (context.parsed.destination !== "document") return;

				const location = this.toLocation(context.parsed.url);
				// Not a redirect: a window's first about:blank and the document that
				// replaces it share one Window, which `window.open` has already hooked,
				// and a redirect is still that first navigation. The refresh is a
				// second one, so the shell gets a Window of its own. At 0 seconds it
				// replaces the history entry.
				props.response = {
					body: "",
					status: 200,
					statusText: "OK",
					headers: ScramjetHeaders.fromRawHeaders([
						["Content-Type", "text/html"],
						["Refresh", `0;url=${location}`],
					]),
				};
			},
			{ after: ["scramjet-http-cache"] }
		);
	}
}
