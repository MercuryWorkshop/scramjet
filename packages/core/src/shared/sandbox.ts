import {
	Array_includes,
	String_split,
	String_toLowerCase,
	_RegExp,
} from "./snapshot";

/**
 * Whether a `sandbox` value gives its document an opaque origin. It is a set of
 * ASCII-whitespace-separated, ASCII case-insensitive tokens.
 */
export function sandboxesOrigin(sandbox: string): boolean {
	const tokens = String_split(
		String_toLowerCase(sandbox),
		new _RegExp("[\\t\\n\\f\\r ]+")
	);

	return !Array_includes(tokens, "allow-same-origin");
}
