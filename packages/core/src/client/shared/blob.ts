import { rewriteBlob, splitFragment, unrewriteBlob } from "@rewriters/url";
import { ScramjetClient } from "@client/index";
import { String_startsWith } from "@/shared/snapshot";
import { Arguments, Returns } from "@client/webidl";

export default function (client: ScramjetClient) {
	client.Intercept(class extends URL {
		@Arguments("(Blob or MediaSource)")
		@Returns("DOMString")
		static createObjectURL(obj: Blob | MediaSource): string {
			const url = super.createObjectURL(obj);
			if (!String_startsWith(url, "blob:")) return url;

			client.box.objectUrls.set(url, obj);

			return rewriteBlob(url, client.context, client.meta);
		}

		@Arguments("DOMString")
		@Returns("undefined")
		static revokeObjectURL(url: string): void {
			// natively this never throws: anything that is not one of this
			// page's blob URLs is ignored
			let real = url;
			if (String_startsWith(url, "blob:")) {
				try {
					real = unrewriteBlob(url, client.context, client.meta);
				} catch {
					// not a URL after "blob:", which the native ignores too
				}
			}
			client.box.objectUrls.delete(splitFragment(real)[0]);

			// scramjet rewrites blob urls to pass through the service worker first
			// this is neccesary if rewrites need to be applied to the blob
			// the issue is that if you call revokeObjectURL immediately after using the blob
			// the service worker will not have had time to download the blob
			// for some reason this is not an issue natively
			// simple delay is enough
			// TODO: find a way to make this not necessary
			setTimeout(() => super.revokeObjectURL(real), 1000);
		}
	});
}
