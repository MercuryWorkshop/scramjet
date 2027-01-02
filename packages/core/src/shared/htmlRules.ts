import { rewriteCss } from "@rewriters/css";
import { rewriteHtml, rewriteSrcset } from "@rewriters/html";
import {
	fallbackEncoding,
	frozenBaseUrl,
	isFragmentOnly,
	rewriteUrl,
	sameDocumentUrl,
	splitFragment,
	unrewriteBlob,
	URLMeta,
} from "@rewriters/url";
import { ScramjetContext } from "@/shared";
import { parseDeclarativeRefresh } from "./refresh";
import { rewriteAllow } from "./allow";
import {
	Array_includes,
	_URL,
	String_charCodeAt,
	String_substring,
	String_toLowerCase,
} from "./snapshot";

/**
 * The SVG elements whose `href` is a URL reference that is fetched or
 * navigated. Shared between the modern `href` and the legacy `xlink:href`,
 * which every one of them still honours: a rule for one and not the other is
 * a hole with the other's name on it.
 */
const svgUrlReferences = [
	"use",
	"textPath",
	"mpath",
	"feImage",
	"animate",
	"animateMotion",
	"animateTransform",
	"set",
	"discard",
	"linearGradient",
	"radialGradient",
	"pattern",
	"filter",
];

/** Whether `rel`, an ordered set of ASCII-whitespace-separated tokens, holds `token`. */
function hasRelToken(rel: string, token: string): boolean {
	rel = String_toLowerCase(rel);
	let start = 0;
	for (let i = 0; i <= rel.length; i++) {
		const c = i < rel.length ? String_charCodeAt(rel, i) : 0x20;
		if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d) {
			if (i > start && String_substring(rel, start, i) === token) return true;
			start = i + 1;
		}
	}

	return false;
}

/**
 * Whether a link is a `fetch` preload - one whose body, like `fetch()`'s, is
 * served to the page as-is.
 */
export function isFetchPreload(getAttr: (name: string) => string | null) {
	const rel = getAttr("rel");
	const as = getAttr("as");

	return (
		rel !== null &&
		as !== null &&
		hasRelToken(rel, "preload") &&
		String_toLowerCase(as) === "fetch"
	);
}

/**
 * The encoding for the URL of a link that loads a stylesheet, or preloads one or
 * a script. If a preload has another URL than what it is for, that is fetched
 * twice.
 */
export function linkEncoding(
	getAttr: (name: string) => string | null,
	meta: URLMeta
): string | undefined {
	const as = getAttr("as")?.toLowerCase();
	const isText =
		hasRelToken(getAttr("rel") ?? "", "stylesheet") ||
		as === "script" ||
		as === "style";

	return isText ? fallbackEncoding(getAttr("charset"), meta) : undefined;
}

/** A value that is nothing but the whitespace HTML strips around a URL. */
const isBlank = (value: string): boolean => {
	for (let i = 0; i < value.length; i++) {
		const c = String_charCodeAt(value, i);
		if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0c && c !== 0x0d) {
			return false;
		}
	}

	return true;
};

type HtmlRule = {
	[key: string]:
		| "*"
		| string[]
		| ((...any: any[]) => string | null)
		| ((value: string) => boolean)
		| undefined;
	/**
	 * Which values name nothing to fetch, for attributes where an empty one
	 * does not mean the document's own URL. Such a value is left as it is, for
	 * the browser to do what it does with it: fire `error`, load `about:blank`
	 * into a frame, or nothing. Resolved, it would fetch the page itself.
	 *
	 * What counts is Chromium's, measured. A rule without this resolves an
	 * empty value like any other: a hyperlink, a form's action, a base, and the
	 * SVG references, for which Chromium does fetch the page.
	 */
	unfetched?: (value: string) => boolean;
	/**
	 * Attributes `fn` reads beside its own. The page can set them after it, so
	 * a change to one of these has `client/attributes` rewrite it again.
	 */
	dependsOn?: string[];
	fn: (
		value: string,
		context: ScramjetContext,
		meta: URLMeta,
		getAttr: (name: string) => string | null
	) => string | null;
};

/** What `rule` makes of an attribute's value, or null to take it away. */
export function applyHtmlRule(
	rule: HtmlRule,
	value: string,
	context: ScramjetContext,
	meta: URLMeta,
	getAttr: (name: string) => string | null
): string | null {
	if (rule.unfetched?.(value)) return value;

	return rule.fn(value, context, meta, getAttr);
}

/** Whether `rule` rewrites the attribute `name` on the element `tag`. */
export function ruleApplies(
	rule: HtmlRule,
	name: string,
	tag: string
): boolean {
	const elements = rule[name];
	// `fn` is a key of the rule like any other, and could be an attribute's name
	if (!elements || typeof elements === "function") return false;

	return elements === "*" || Array_includes(elements, tag);
}

export const htmlRules: HtmlRule[] = [
	{
		fn: (value, context, meta) => rewriteUrl(value, context, meta),

		action: ["form"],
		formaction: ["button", "input", "textarea", "submit"],
	},
	{
		// a page that names no encoding has that of the page it's framed in
		fn: (value, context, meta) =>
			rewriteUrl(value, context, meta, {
				encoding: fallbackEncoding(null, meta),
			}),
		unfetched: isBlank,

		src: ["frame"],
	},
	{
		// first, while the parser still has the frame's own `src` and `sandbox`,
		// which it depends on. `client/attributes` re-runs it when they change
		fn: (value, _context, meta, getAttr) => rewriteAllow(value, meta, getAttr),
		allow: ["iframe"],
	},
	{
		fn: (value, context, meta) => rewriteUrl(value, context, meta),
		unfetched: isBlank,

		// url rewrites
		src: ["embed", "img", "input", "track"],
		href: ["image"],
		data: ["object"],
		poster: ["video"],
		// `col` and `colgroup` are Chromium's, the standard leaves them out
		background: [
			"body",
			"table",
			"thead",
			"tbody",
			"tfoot",
			"tr",
			"td",
			"th",
			"col",
			"colgroup",
		],
		// `image` exists in both vocabularies; the SVG one also takes the
		// legacy spelling
		"xlink:href": ["image"],
	},
	{
		// https://html.spec.whatwg.org/multipage/links.html#following-hyperlinks-2
		//
		// A fragment-only href is left as it is. The browser resolves a
		// hyperlink's URL when it is followed, against the document's base URL
		// *at that time*, and then compares it with the document's URL to
		// decide whether this is a fragment navigation. Left relative, `#x`
		// resolves against the real URL the document has right then - after
		// any number of hash changes and `pushState`s - and so stays in the
		// document exactly when the site's would. The real base it resolves
		// against, if there is one, is a proxy URL as well (the `base` rule
		// below), so it cannot resolve out of the proxy.
		//
		// Any other href that names this same document is sent to its real
		// URL by `rewriteUrl`, which is as close as a URL fixed when it is
		// written can get.
		fn: (value, context, meta) => {
			if (isFragmentOnly(value)) return value;

			return rewriteUrl(value, context, meta, { navigateType: "link" });
		},

		href: ["a", "area"],
		// the SVG `a` also takes the legacy spelling
		"xlink:href": ["a"],
	},
	{
		// https://html.spec.whatwg.org/multipage/semantics.html#set-the-frozen-base-url
		//
		// The base element's href is resolved against the document's fallback
		// base URL - never against the document base URL it is itself setting.
		//
		// It is rewritten because the browser resolves against it too, for
		// everything scramjet leaves relative - fragment-only hyperlinks above
		// all. Left pointing at the site, `#x` would resolve to the site's real
		// URL and navigate out of the proxy. A base that names the document
		// itself is its real URL, so that `#x` resolved against it is still in
		// the document. One the browser ignores - `data:`,
		// `javascript:`, not a URL - is left as it is, for the browser to
		// ignore it too.
		fn: (value, context, meta) => {
			const base = frozenBaseUrl(value, meta.origin);
			if (!base) return value;

			const [withoutFragment, fragment] = splitFragment(base.href);

			return (
				sameDocumentUrl(withoutFragment, fragment, meta) ??
				rewriteUrl(base.href, context, meta)
			);
		},

		href: ["base"],
	},
	{
		fn: (value, context, meta, getAttr) =>
			rewriteUrl(value, context, meta, {
				isModule: getAttr("type")?.toLowerCase() === "module",
				encoding: fallbackEncoding(getAttr("charset"), meta),
			}),
		dependsOn: ["type", "charset"],
		unfetched: isBlank,

		src: ["script"],
		// an SVG script takes its source from `href`, not `src` - and it is a
		// script like any other, run in the proxy's origin
		href: ["script"],
		"xlink:href": ["script"],
	},
	{
		fn: (value, context, meta) => {
			const url = rewriteUrl(value, context, meta, {
				topFrame: meta.topFrameName,
				parentFrame: meta.parentFrameName,
				isIframe: "1",
			});

			return url;
		},
		// `about:blank` is what it loads
		unfetched: isBlank,

		src: ["iframe"],
	},
	{
		// is this a good idea?
		fn: (_value, _context, _meta) => {
			return null;
		},
		sandbox: ["iframe"],
	},
	{
		fn: (value, context, meta) => {
			if (value.startsWith("blob:")) {
				// for media elements specifically they must take the original blob
				// because they can't be fetch'd
				return unrewriteBlob(value, context, meta);
			}

			return rewriteUrl(value, context, meta);
		},
		// unlike the rest, a media element does fetch the page for `src=" "`
		unfetched: (value) => value === "",

		src: ["video", "audio", "source"],
	},
	{
		// https://w3c.github.io/webappsec-subresource-integrity/ - never
		// enforced. The body the browser sees is the rewritten one, which no
		// digest the page computed can match, so the live attribute is blanked
		// (not removed, so `[integrity]` still matches in a stylesheet) and the
		// resource loads whatever its digest.
		//
		// A `fetch` preload keeps its digest: its body is not rewritten, and the
		// `fetch()` it is for keeps its own `integrity`, which the browser only
		// matches to a preload holding the same one - blanking this one would
		// fetch everything twice.
		fn: (value, _context, _meta, getAttr) =>
			isFetchPreload(getAttr) ? value : "",
		dependsOn: ["rel", "as"],

		integrity: ["script", "link"],
	},
	{
		// after `integrity`: a link that is fetched again needs its new digest
		fn: (value, context, meta, getAttr) =>
			rewriteUrl(value, context, meta, {
				isModule: getAttr("rel")?.toLowerCase() === "modulepreload",
				encoding: linkEncoding(getAttr, meta),
			}),
		dependsOn: ["rel", "as", "charset"],
		unfetched: isBlank,

		href: ["link"],
	},
	{
		fn: () => null,

		// csp stuff that must be deleted
		nonce: "*",
		csp: ["iframe"],
		credentialless: ["iframe"],
	},
	{
		fn: (value, context, meta) => rewriteSrcset(value, context, meta),

		// srcset
		srcset: ["img", "source"],
		imagesrcset: ["link"],
	},
	{
		fn: (value, context, meta) =>
			rewriteHtml(
				value,
				context,
				{
					// for srcdoc origin is the origin of the page that the iframe is on. base and path get dropped
					origin: new _URL(meta.origin.origin),
					base: new _URL(meta.origin.origin),
					topFrameName: meta.topFrameName,
					parentFrameName: meta.parentFrameName,
					initiatorOrigin: meta.initiatorOrigin,
				},
				{
					loadScripts: true,
					inline: true,
					source: meta.origin.href,
					apisource: "set HTMLIFrameElement.prototype.srcdoc",
				}
			),

		// srcdoc
		srcdoc: ["iframe"],
	},
	{
		fn: (value, context, meta) => rewriteCss(value, context, meta),
		style: "*",
	},
	{
		fn: (value, context, meta) => {
			// ASCII case-insensitive keywords - `_TOP` is `_top`, and would reach
			// the real top frame left as it is. No name means this is the frame
			// the keyword names: `_self`, not a missing target, which would let
			// the form's or the base element's take over.
			//
			// The service worker only knows the names a request carried, and a
			// document it serves may name none: it writes `_self` there too,
			// which stays in the frame, and the client puts the real target in
			// place when the link or form is used (see `dom/targets.ts`)
			const keyword = String_toLowerCase(value);
			if (keyword === "_top" || keyword === "_unfencedtop")
				return meta.topFrameName ?? "_self";
			else if (keyword === "_parent") return meta.parentFrameName ?? "_self";
			else return value;
		},
		target: ["a", "area", "base", "form"],
		formtarget: ["button", "input"],
	},
	{
		// svg elements with an href property
		fn: (value, context, meta) => {
			// a reference to an element in this same document, which the
			// browser only looks up locally when the URL is fragment-only
			if (isFragmentOnly(value)) return value;

			return rewriteUrl(value, context, meta);
		},
		href: svgUrlReferences,
		"xlink:href": svgUrlReferences,
	},
	{
		// https://html.spec.whatwg.org/multipage/semantics.html#attr-meta-http-equiv-refresh -
		// only a URL once `http-equiv` says so. `dom/element.ts` re-runs this
		// when `http-equiv` changes, so the order the two are set in does not
		// matter
		fn: (value, context, meta, getAttr) => {
			const equiv = getAttr("http-equiv")?.toLowerCase();
			// a policy is the client's to enforce: the browser would apply it to
			// the proxy's URLs, so it stays in the mirror alone
			if (equiv === "content-security-policy") return null;
			if (equiv !== "refresh") return value;

			const refresh = parseDeclarativeRefresh(value);
			if (!refresh || refresh.url === null || refresh.url.length === 0) {
				return value;
			}

			return (
				value.slice(0, refresh.urlStart) +
				// the document navigating itself, so `#x` is a fragment
				// navigation like any other
				rewriteUrl(refresh.url.trim(), context, meta, {
					navigateType: "location",
				}) +
				value.slice(refresh.urlEnd)
			);
		},
		dependsOn: ["http-equiv"],
		content: ["meta"],
	},
];
