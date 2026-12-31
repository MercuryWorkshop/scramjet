import {
	Array_join,
	Array_sort,
	String_indexOf,
	String_split,
	String_startsWith,
	String_substring,
	String_toLowerCase,
} from "@/shared/snapshot";
import { carriedHeaderName, uncarriedHeaderName } from "@/shared/headers";
import { ScramjetClient } from "@client/client";
import { isworker } from "@client/entry";
import { Arguments, Returns, Type } from "@client/webidl";

export const enabled = (client: ScramjetClient, self: Self) =>
	"XMLHttpRequest" in self;

export default function (client: ScramjetClient) {
	client.Intercept(class extends XMLHttpRequest {
		@Arguments(
			"ByteString",
			"USVString",
			"optional boolean",
			"optional USVString?",
			"optional USVString?"
		)
		@Returns("undefined")
		open(
			method: string,
			url: string,
			isAsync?: boolean,
			username?: string | null,
			password?: string | null
		): void {
			const rewritten = client.rewriteUrl(url);

			if (arguments.length < 3) return super.open(method, rewritten);

			if (isAsync === false && !isworker) {
				// a scramjet limitation: browsers still do it, but a document's
				// goes past the service worker, so the proxy never sees it. A
				// worker's does reach it, so it works there
				throw client.errors.domException("InvalidAccessError", {
					execute: "open",
					on: "XMLHttpRequest",
					detail: "Synchronous requests are not supported.",
				});
			}

			return super.open(method, rewritten, isAsync, username, password);
		}

		@Type("USVString")
		get responseURL() {
			const url = super.responseURL;

			return String_startsWith(url, client.context.prefix.href)
				? client.unrewriteUrl(url)
				: url;
		}

		@Returns("ByteString?")
		@Arguments("ByteString")
		getResponseHeader(name: string): string | null {
			return super.getResponseHeader(carriedHeaderName(name));
		}

		@Returns("ByteString")
		@Arguments()
		getAllResponseHeaders(): string {
			const raw = super.getAllResponseHeaders();
			if (!raw) return raw;

			const restored: { name: string; line: string }[] = [];
			const lines = String_split(raw, "\r\n");

			for (const line of lines) {
				const colon = String_indexOf(line, ":");
				if (colon === -1) continue;

				const carried = uncarriedHeaderName(String_substring(line, 0, colon));
				if (carried === null) continue;

				const name = String_toLowerCase(carried);
				// the value keeps the separator and its leading space verbatim
				restored[restored.length] = {
					name,
					line: name + String_substring(line, colon),
				};
			}

			// a carrier sorts under `x-`, and the name it stands for almost never
			// does, so the list has to be re-sorted rather than filtered in place.
			// by name, not by line: "sort and combine" orders the names, and `-`
			// sorting before `:` would otherwise put
			// `content-security-policy-report-only` ahead of
			// `content-security-policy`
			// https://fetch.spec.whatwg.org/#concept-header-list-sort-and-combine
			Array_sort(restored, (a, b) =>
				a.name < b.name ? -1 : a.name > b.name ? 1 : 0
			);

			const out: string[] = [];
			for (let i = 0; i < restored.length; i++) out[i] = restored[i].line;

			return out.length ? Array_join(out, "\r\n") + "\r\n" : "";
		}
	});
}
