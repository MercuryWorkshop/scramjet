import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";
import { EventHandlerPlugin } from "./event-handler-plugin";

export type LinkHandlerPluginOptions = {};

/**
 * Calls back with a link's URL where a click on it would open a new tab: a
 * `target="_blank"` link, a middle click, or a click with ctrl, cmd or shift.
 * Not for `window.open`. Requires {@link EventHandlerPlugin} on the same frame.
 */
export class LinkHandlerPlugin extends ManagedPlugin {
	constructor(
		private onNewTab: (url: string) => void,
		private options: LinkHandlerPluginOptions = {}
	) {
		super("link-handler", ["event-handler"]);
	}

	install(frame: Frame): void {
		const eventHandler = frame.plugins.find(
			(p): p is EventHandlerPlugin => p.name === "event-handler"
		)!;

		this.tap(
			frame.hooks.init.post,
			({ window, client }) => {
				const activation = new client.native.UserActivation(
					window.navigator.userActivation
				);
				const onClick = (e: MouseEvent) => {
					if (e.defaultPrevented || e.button > 1) return;
					// its new tab can't be prevented
					if (!e.cancelable) return;
					// a popup blocker stops a script's click that no user caused
					if (!e.isTrusted && !activation.isActive) return;
					const link = e
						.composedPath()
						.find((node): node is HTMLAnchorElement =>
							client.box.instanceof(node, "HTMLAnchorElement")
						);
					// a mailto: link or a download opens no tab
					if (!link || !/^https?:/.test(link.href)) return;
					if (link.hasAttribute("download")) return;

					const newTab =
						e.button === 1 ||
						e.ctrlKey ||
						e.metaKey ||
						e.shiftKey ||
						link.target.toLowerCase() === "_blank";
					if (!newTab) return;

					e.preventDefault();
					this.onNewTab(link.href);
				};
				eventHandler.addEventListener(window, "click", onClick);
				eventHandler.addEventListener(window, "auxclick", onClick);
			},
			{ after: ["event-handler"] }
		);
	}
}
