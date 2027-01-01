/**
 * Attribute selectors over the page-visible DOM.
 *
 * A page cannot see `scramjet-attr-*`. Attribute selectors for rewritten
 * attributes instead match the author's value in the mirror, while ordinary
 * attributes keep native matching. This works inside selector lists and
 * functional pseudo-classes because each attribute selector is replaced in
 * place. Stylesheet selectors are outside this DOM API layer.
 *
 * https://drafts.csswg.org/selectors/#attribute-selectors
 */

import {
	isInternalAttribute,
	mayBeMirrored,
	mirrorAttributeName,
} from "@/shared/attributeNames";
import { decodeEscapes, pastName, pastWhitespace } from "@/shared/csstokenizer";
import {
	RegExp_exec,
	String_charCodeAt,
	String_indexOf,
	String_substring,
	String_toLowerCase,
} from "@/shared/snapshot";

/** A simple selector that matches no element, valid anywhere `[attr]` is. */
const NEVER = ":not(*)";

/** Whether an attribute selector ends in an `i` or `s` flag. */
const hasFlag = /["'\s]\s*[is]\s*$/i;

/**
 * The index just past the `]` closing the attribute selector opened at
 * `start`, skipping strings and escapes, or -1 when it is never closed.
 */
function closingBracket(selector: string, start: number): number {
	let quote = 0;
	for (let i = start + 1; i < selector.length; i++) {
		const c = String_charCodeAt(selector, i);
		if (c === 0x5c) {
			i++;
			continue;
		}
		if (quote) {
			if (c === quote) quote = 0;
			continue;
		}
		if (c === 0x22 || c === 0x27) quote = c;
		else if (c === 0x5d) return i + 1;
	}

	return -1;
}

/**
 * The attribute name an attribute selector's body tests for, with its CSS
 * escapes decoded and its namespace prefix dropped.
 */
function attributeName(body: string): {
	name: string;
	start: number;
	end: number;
	namespaced: boolean;
} {
	let start = pastWhitespace(body, 0);
	let end =
		String_charCodeAt(body, start) === 0x2a /* * */
			? start + 1
			: pastName(body, start);
	// `*|name`, `ns|name` and `|name` - the part before a lone `|` (one that
	// is not the start of `|=`) is a namespace prefix
	const namespaced =
		String_charCodeAt(body, end) === 0x7c /* | */ &&
		String_charCodeAt(body, end + 1) !== 0x3d; /* = */
	if (namespaced) {
		start = end + 1;
		end = pastName(body, start);
	}
	const name = decodeEscapes(String_substring(body, start, end));

	return { name, start, end, namespaced };
}

/**
 * `selector` with internal attributes hidden and mirrored attributes matched
 * against their page-visible value. Null means the native selector is enough.
 */
export function rewriteAttributeSelectors(selector: string): string | null {
	let out = "";
	let last = 0;
	let changed = false;
	let quote = 0;

	for (let i = 0; i < selector.length; i++) {
		const c = String_charCodeAt(selector, i);
		if (c === 0x5c) {
			i++;
			continue;
		}
		if (quote) {
			if (c === quote) quote = 0;
			continue;
		}
		if (c === 0x22 || c === 0x27) {
			quote = c;
			continue;
		}
		if (c === 0x2f && String_charCodeAt(selector, i + 1) === 0x2a) {
			const close = String_indexOf(selector, "*/", i + 2);
			if (close === -1) break;
			i = close + 1;
			continue;
		}
		if (c !== 0x5b) continue;

		const end = closingBracket(selector, i);
		// unterminated: the parser closes it at the end of the input
		const stop = end === -1 ? selector.length : end;
		const body = String_substring(
			selector,
			i + 1,
			end === -1 ? stop : stop - 1
		);
		const attribute = attributeName(body);
		if (isInternalAttribute(attribute.name)) {
			out += String_substring(selector, last, i) + NEVER;
			last = stop;
			changed = true;
		} else if (!attribute.namespaced) {
			const name = String_toLowerCase(attribute.name);
			// `[xlink\:href]` doesn't find a namespaced attribute, and its mirror,
			// which has no namespace, would be found
			if (String_indexOf(name, ":") === -1 && mayBeMirrored(name)) {
				const mirrorName = mirrorAttributeName(name);
				const original = String_substring(selector, i, stop);
				const test = String_substring(body, attribute.end);
				// HTML has the value of `target` match in any case, under its own
				// name only
				// https://html.spec.whatwg.org/multipage/semantics-other.html#case-sensitivity-of-selectors
				const flag =
					name === "target" &&
					String_indexOf(test, "=") !== -1 &&
					!RegExp_exec(hasFlag, test)
						? " i"
						: "";
				const mirror =
					"[" +
					String_substring(body, 0, attribute.start) +
					mirrorName +
					test +
					flag +
					"]";
				// An attribute selector tests the value visible to the page. If a
				// mirror exists, the live attribute is hidden by that mirror's value.
				// https://drafts.csswg.org/selectors/#attribute-selectors
				out +=
					String_substring(selector, last, i) +
					`:is(${original}:not([${mirrorName}]),${mirror})`;
				last = stop;
				changed = true;
			}
		}
		i = stop - 1;
	}

	if (!changed) return null;

	return out + String_substring(selector, last);
}
