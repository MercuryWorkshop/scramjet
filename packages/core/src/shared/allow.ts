import {
	_RegExp,
	_URL,
	drain,
	String_split,
	String_toLowerCase,
} from "./snapshot";
import type { URLMeta } from "@rewriters/url";

/**
 * The origin of the document `meta` describes, as `'self'` means it. An
 * about:blank or srcdoc one has its creator's, which its base URL is too.
 */
function documentOrigin(meta: URLMeta): string {
	return meta.origin.protocol === "about:"
		? meta.base.origin
		: meta.origin.origin;
}

/** The origin an iframe's attributes load it with, or null for an opaque one. */
function frameOrigin(
	meta: URLMeta,
	getAttr: (name: string) => string | null
): string | null {
	const sandbox = getAttr("sandbox");
	if (sandbox !== null) {
		const tokens: string[] = String_split(
			String_toLowerCase(sandbox),
			new _RegExp("[\\t\\n\\f\\r ]+")
		);
		let opaque = true;
		for (const token of drain(tokens)) {
			if (token === "allow-same-origin") opaque = false;
		}
		if (opaque) return null;
	}

	const src = getAttr("src");
	if (getAttr("srcdoc") === null && src) {
		const url = _URL.canParse(src, meta.base.href)
			? new _URL(src, meta.base.href)
			: null;
		if (url && url.protocol !== "about:" && url.protocol !== "javascript:") {
			return url.origin === "null" ? null : url.origin;
		}
	}

	return documentOrigin(meta);
}

/**
 * An iframe's `allow`, as the browser has to be told it.
 *
 * The browser compares each allowlist with the frame's origin, and every
 * frame's is the proxy's: a named one never matches, `'self'` always does. So
 * the comparison is made here, between the sites' origins, and each directive
 * is written as its outcome - `*`, or `'none'`.
 *
 * That is the outcome for the URL the frame is given. The browser asks again
 * for each document the frame goes on to, by a redirect or by itself, and this
 * one stands for those as well.
 *
 * https://w3c.github.io/webappsec-permissions-policy/#algo-parse-policy-directive
 */
export function rewriteAllow(
	value: string,
	meta: URLMeta,
	getAttr: (name: string) => string | null
): string {
	const frame = frameOrigin(meta, getAttr);
	const directives: string[] = String_split(value, ";");
	let rewritten = "";

	for (const directive of drain(directives)) {
		let feature = "";
		// no allowlist is `'src'`, and what is not an origin matches nothing
		let empty = true;
		let granted = false;

		const tokens: string[] = String_split(
			directive,
			new _RegExp("[\\t\\n\\f\\r ]+")
		);
		for (const token of drain(tokens)) {
			if (token === "") continue;
			if (feature === "") {
				feature = token;
				continue;
			}
			empty = false;

			const keyword = String_toLowerCase(token);
			if (token === "*" || keyword === "'src'") granted = true;
			else if (frame === null) continue;
			else if (keyword === "'self'") granted ||= frame === documentOrigin(meta);
			else if (_URL.canParse(token)) {
				granted ||= frame === new _URL(token).origin;
			}
		}
		if (feature === "") continue;

		// one per feature counts, the first, so the order stays as it was
		if (rewritten !== "") rewritten += "; ";
		rewritten += feature + (empty || granted ? " *" : " 'none'");
	}

	return rewritten;
}
