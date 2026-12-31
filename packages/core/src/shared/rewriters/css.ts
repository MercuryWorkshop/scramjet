import {
	URLMeta,
	fallbackEncoding,
	isFragmentOnly,
	rewriteUrl,
	unrewriteUrl,
} from "@rewriters/url";
import { ScramjetContext } from "@/shared";
import {
	AT_KEYWORD,
	CssTokenizer,
	EOF,
	FUNCTION,
	LEFT_PAREN,
	OTHER,
	RIGHT_PAREN,
	STRING,
	URL_TOKEN,
	escapeUrl,
} from "@/shared/csstokenizer";
import {
	RegExp_exec,
	String,
	String_charCodeAt,
	String_substring,
	String_trim,
} from "@/shared/snapshot";

/**
 * What each kind of text becomes. None is optional: a missing one would be
 * looked up on `Object.prototype`, where a page can put its own.
 */
type CssEdits = {
	/** A URL, or a `#` reference to an element. */
	url(url: string, isImport: boolean): string;
};

/**
 * Whether `css` may have something to edit: a URL is in one of these three,
 * which an escape can spell too. Most of what goes through here has none, and
 * this costs far less than tokenizing it.
 */
const mayNeedEdits = /url\(|image-set\(|@import|\\/i;

export function cssMayNeedEdits(css: string): boolean {
	return RegExp_exec(mayNeedEdits, css) !== null;
}

/** `css` with `edits` made, and the rest of it exactly as it was. */
function editCss(css: string, edits: CssEdits): string {
	css = String(css);
	if (!cssMayNeedEdits(css)) return css;

	const token = new CssTokenizer(css);
	let out = "";
	let last = 0;
	const replace = (start: number, end: number, text: string) => {
		out += String_substring(css, last, start) + text;
		last = end;
	};
	const editUrl = (isImport: boolean) => {
		const value = token.value();
		if (value === "") return;
		const url = String_trim(value);
		const edited = edits.url(url, isImport);
		if (edited === url) return;
		const { valueStart, valueEnd } = token;
		const quote = String_charCodeAt(css, valueStart - 1);
		replace(valueStart, valueEnd, escapeUrl(edited, quote));
	};

	// how many parentheses are open, and which of them is an image-set()'s, where
	// a string is a URL. 0 is none, and an image-set() in another isn't valid
	let depth = 0;
	let imageSetDepth = 0;
	for (let type = token.next(); type !== EOF; type = token.next()) {
		switch (type) {
			case AT_KEYWORD: {
				const { name } = token;
				if (name === "import") {
					type = token.next();
					if (type === FUNCTION && token.name === "url") type = token.next();
					if (type === STRING || type === URL_TOKEN) editUrl(true);
				} else if (name === "namespace") {
					// after a prefix, maybe, comes a URL that is a name and never loaded
					type = token.next();
					if (type === OTHER) type = token.next();
					if (type === FUNCTION && token.name === "url") token.next();
				}
				break;
			}
			case FUNCTION:
				depth++;
				if (token.name === "image-set" || token.name === "-webkit-image-set") {
					imageSetDepth = depth;
				} else if (token.name === "url") {
					// only the string right after it: if a newline breaks that off, the
					// quote that was to close it opens another
					type = token.next();
					if (type === STRING) editUrl(false);
				}
				break;
			case LEFT_PAREN:
				depth++;
				break;
			case RIGHT_PAREN:
				if (depth === imageSetDepth) imageSetDepth = 0;
				if (depth > 0) depth--;
				break;
			case STRING:
				if (depth > 0 && depth === imageSetDepth) editUrl(false);
				break;
			case URL_TOKEN:
				editUrl(false);
		}
	}

	return out + String_substring(css, last);
}

// https://drafts.csswg.org/css-values-4/#local-urls - a URL whose first
// character is `#` is a reference to an element in the document that uses the
// style (an SVG gradient, clip path, mask, filter or marker). It is never
// resolved against a base, so a rewritten one is an external resource that
// never renders. Both directions leave it as it is.

export function rewriteCss(
	css: string,
	context: ScramjetContext,
	meta: URLMeta
) {
	return editCss(css, {
		url(url, isImport) {
			if (isFragmentOnly(url)) return url;
			// a stylesheet it imports falls back to this one's encoding
			const encoding = isImport ? fallbackEncoding(null, meta) : undefined;

			return rewriteUrl(url, context, meta, { encoding });
		},
	});
}

export function unrewriteCss(css: string, context: ScramjetContext) {
	return editCss(css, {
		url: (url) => (isFragmentOnly(url) ? url : unrewriteUrl(url, context)),
	});
}
