import type { ScramjetClient } from "@mercuryworkshop/scramjet";

/**
 * For acting in place of the browser's default, which comes after all of the
 * page's listeners, and only if none of them cancelled the event.
 *
 * Ours starts in the capture phase, before the page's, and then adds itself to
 * every element the event will pass. There it is the last one, so it runs where
 * the event ends: at the end of the path, or where the page stopped it.
 *
 * It misses an event that the page stops in a capture listener.
 */
export function setupAlwaysLastBubble(
	client: ScramjetClient,
	// not needed any more, kept for those who call this
	_whatToCapture: string[]
) {
	/** what still has to run for an event */
	const waiting = new WeakMap<Event, () => void>();

	// this one skips ours too. The microtask comes when the page's listener has
	// returned, as it may still cancel the event. If the click is a script's
	// own `click()` that is too late, and the browser's default happens
	client.Proxy("Event.prototype.stopImmediatePropagation", {
		apply(ctx) {
			const e = ctx.this as Event;
			// a page listener is handed scramjet's stand-in for some events
			const run = waiting.get(client.box.standIns.get(e) ?? e);
			if (run) queueMicrotask(run);
		},
	});

	return function addAlwaysLastEventListener<T extends Event>(
		target: EventTarget,
		eventName: string,
		listener: (e: T) => void
	) {
		new client.native.EventTarget(target).addEventListener(
			eventName,
			(e: T) => {
				const nEvent = new client.native.Event(e);
				const added = new AbortController();
				const run = () => {
					if (added.signal.aborted) return;
					added.abort();
					listener(e);
				};
				waiting.set(e, run);

				const path = nEvent.composedPath();
				const end = path[path.length - 1];
				for (const node of path) {
					new client.native.EventTarget(node).addEventListener(
						eventName,
						(current: Event) => {
							if (current !== e) return;
							if (node === end || nEvent.cancelBubble) run();
						},
						{ signal: added.signal }
					);
				}
			},
			true
		);
	};
}

export type AddAlwaysLastEventListener = ReturnType<
	typeof setupAlwaysLastBubble
>;
