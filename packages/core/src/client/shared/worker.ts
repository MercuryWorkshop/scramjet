import { ScramjetClient } from "@client/index";
import { Arguments, Constructor, Returns, Type } from "@client/webidl";
import { readWorkerOptions, readWorkletOptions } from "@client/helpers";
import {
	String_indexOf,
	String_startsWith,
	String_substring,
	URL_createObjectURL,
} from "@/shared/snapshot";
import {
	RewriteUrlOptions,
	rewriteBlob,
	splitFragment,
	unrewriteBlob,
} from "@rewriters/url";
import { QP } from "@/fetch/parse";

export default function (client: ScramjetClient, self: Self) {
	const scoped = (name: string) => `${client.scopeOrigin}@${name}`;

	/**
	 * The `credentials` signal `rewriteUrl` stamps onto the proxy URL, which the
	 * service worker reads back for `Sec-Fetch-Storage-Access`. Only "include"
	 * is carried: `fetch/headers.ts` treats an absent value as the default the
	 * destination implies, and for these three that default is what the other
	 * two enum members mean.
	 */
	const credentialsOption = (credentials: RequestCredentials) =>
		credentials === "include" ? "include" : undefined;

	// A shared worker is the one scoped name the page can read back from the
	// inside: `SharedWorkerGlobalScope.name` is the string the constructor was
	// given, so without this a site reads `https://site.example@myworker`.
	if ("SharedWorkerGlobalScope" in self) {
		client.Intercept(class extends SharedWorkerGlobalScope {
			@Type("DOMString")
			get name(): string {
				const name = super.name;

				// the origin cannot contain an "@", so the first one is the
				// separator and a name the page put an "@" in survives intact
				return String_substring(name, String_indexOf(name, "@") + 1);
			}
		});
	}

	/**
	 * A URL of scramjet's own for the object behind one of the page's blob
	 * URLs, or undefined for any other URL.
	 *
	 * Natively the constructor resolves a blob URL there and then, so a page
	 * may revoke it the moment the constructor returns, and many do. Here the
	 * script is fetched later, through the service worker, and
	 * `revokeObjectURL` only holds the URL for a second: when the fetch comes
	 * later than that (a busy main thread, a slow device) the script is gone.
	 * The page cannot revoke this URL, and the fetch handler revokes it once
	 * it has read the script.
	 */
	const ownBlobUrl = (
		scriptURL: string,
		options: RewriteUrlOptions
	): string | undefined => {
		if (!String_startsWith(scriptURL, "blob:")) return undefined;

		let real: string;
		try {
			real = unrewriteBlob(scriptURL, client.context, client.meta);
		} catch {
			return undefined;
		}
		const obj = client.box.objectUrls.get(splitFragment(real)[0]);
		if (obj === undefined) return undefined;

		const own = rewriteBlob(
			URL_createObjectURL(obj),
			client.context,
			client.meta
		);

		return client.rewriteUrl(own, options) + "?" + QP.ownBlobURL + "=1";
	};

	client.Intercept(class extends Worker {
		@Constructor("USVString", "optional WorkerOptions")
		static konstructor(scriptURL: string, options?: WorkerOptions) {
			const init = readWorkerOptions(options);
			const rewriteOptions: RewriteUrlOptions = {
				destination: "worker",
				isModule: init.type === "module",
				credentials: credentialsOption(init.credentials),
			};

			return new this(
				ownBlobUrl(scriptURL, rewriteOptions) ??
					client.rewriteUrl(scriptURL, rewriteOptions),
				init
			);
		}
	});

	// sharedworkers can only be constructed from window
	if ("SharedWorker" in self)
		client.Intercept(class extends SharedWorker {
			@Constructor("USVString", "optional (DOMString or WorkerOptions)")
			static konstructor(scriptURL: string, options?: string | WorkerOptions) {
				if (typeof options === "string") {
					return new this(
						client.rewriteUrl(scriptURL, { destination: "sharedworker" }),
						scoped(options)
					);
				}

				const init = readWorkerOptions(options);

				return new this(
					client.rewriteUrl(scriptURL, {
						destination: "sharedworker",
						isModule: init.type === "module",
						credentials: credentialsOption(init.credentials),
					}),
					{ ...init, name: scoped(init.name!) }
				);
			}
		});

	if ("Worklet" in self)
		client.Intercept(class extends Worklet {
			@Arguments("USVString", "optional WorkletOptions")
			@Returns("Promise<undefined>")
			async addModule(
				moduleURL: string,
				options?: WorkletOptions
			): Promise<void> {
				const init = readWorkletOptions(options);

				// a worklet's script is always a module script - there is no
				// classic form to opt into - so the URL has to say so, or the
				// service worker treats it as a classic script and neither the
				// request's mode and credentials nor the rewrite it eventually
				// gets are the ones a module is owed.
				//
				// `destination` is deliberately left to the browser, which
				// reports `audioworklet` / `paintworklet`. Naming `script` here
				// would route the body through the module rewriter, and the
				// result references the `$scramjet$*` helpers - which a
				// `WorkletGlobalScope` does not have and cannot be given, so it
				// would turn a worklet that merely leaks URLs into one that
				// throws on load.
				return super.addModule(
					client.rewriteUrl(moduleURL, {
						isModule: true,
						credentials: credentialsOption(init.credentials),
					}),
					init
				);
			}
		});
}
