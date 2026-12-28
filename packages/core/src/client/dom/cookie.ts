import { ScramjetClient } from "@client/index";
import { Type } from "@client/webidl";

const REFUSED =
	"The document is sandboxed and lacks the 'allow-same-origin' flag.";

export default function (client: ScramjetClient, _self: Self) {
	client.Intercept(class extends Document {
		@Type("USVString")
		get cookie(): string {
			void super.cookie;
			client.refuseOpaqueOrigin({ read: "cookie", on: "Document" }, REFUSED);

			return client.context.cookieJar.getCookies(client.url, true);
		}
		@Type("USVString")
		set cookie(value: string) {
			void super.cookie;
			client.refuseOpaqueOrigin({ set: "cookie", on: "Document" }, REFUSED);

			client.context.cookieJar.setCookies(value, client.url);
			client.init.sendSetCookie([
				{
					url: client.url,
					cookie: value,
				},
			]);
		}
	});
}
