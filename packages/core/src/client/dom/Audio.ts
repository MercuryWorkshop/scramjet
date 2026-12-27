import { ScramjetClient } from "@client/client";
import { Constructor } from "@client/webidl";

export default function (client: ScramjetClient, _self: Self) {
	// https://html.spec.whatwg.org/multipage/media.html#dom-audio
	client.Intercept(class extends Audio {
		@Constructor("optional DOMString")
		static konstructor(url?: string) {
			// `undefined` is the argument being absent, which leaves the media
			// element with no source at all. An explicit "" is *given*, as a
			// `src` that fires `error` and fetches nothing, so it goes to the
			// native as it is - see `unfetched` in `shared/htmlRules`.
			return new this(url && client.rewriteUrl(url));
		}
	});
}
