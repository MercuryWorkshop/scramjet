import {
	Array_includes,
	String_charCodeAt,
	String_codePointAt,
	String_replace,
	String_substring,
	_Map,
	_TextDecoder,
	_Uint8Array,
} from "./snapshot";

/*
 * Browsers read many encodings but only write UTF-8, so a page in another one is
 * put together from its own bytes. "Byte text" holds them as a string: a character
 * for each byte, ASCII as itself and the rest as `x-user-defined` reads them.
 */

/**
 * Whether markup, quotes and whitespace are never a part of another character in
 * `encoding`, so that a page can be parsed as byte text.
 */
export function keepsBytes(encoding: string): boolean {
	return !Array_includes(
		["UTF-8", "UTF-16LE", "UTF-16BE", "ISO-2022-JP"],
		encoding
	);
}

export function fromByteText(text: string): Uint8Array {
	const bytes = new _Uint8Array(text.length);
	// only the low byte of each is kept
	for (let i = 0; i < text.length; i++) bytes[i] = String_charCodeAt(text, i);

	return bytes;
}

/** What byte text says. The parser may have put decoded references in it. */
export function decodeByteText(text: string, encoding: string): string {
	return String_replace(
		text,
		/[\uf780-\uf7ff][\0-\x7f\uf780-\uf7ff]*/g,
		(bytes: string) => new _TextDecoder(encoding).decode(fromByteText(bytes))
	);
}

/**
 * `text` as byte text. Its characters have the bytes they have in `source`, the
 * part of the page it was made from, or become references if they aren't there.
 */
export function withBytesOf(
	source: string,
	text: string,
	encoding: string
): string {
	let bytesOf: _Map<number, string> | undefined;
	let out = "";
	let copied = 0;
	for (let i = 0; i < text.length; i++) {
		const char = String_codePointAt(text, i)!;
		if (char < 0x80) continue;
		bytesOf ??= readCharacters(source, encoding);
		out += String_substring(text, copied, i);
		out += bytesOf.get(char) ?? `&#${char};`;
		if (char > 0xffff) i++;
		copied = i + 1;
	}

	return out + String_substring(text, copied);
}

/** The characters in `source` that aren't ASCII, each with its bytes. */
function readCharacters(
	source: string,
	encoding: string
): _Map<number, string> {
	const decoder = new _TextDecoder(encoding);
	const bytes = fromByteText(source);
	const bytesOf = new _Map<number, string>();
	let start = 0;
	for (let i = 0; i < bytes.length; i++) {
		if (start < i || bytes[i] >= 0x80) {
			// nothing until the character is complete
			const char = decoder.decode(bytes.subarray(i, i + 1), { stream: true });
			if (!char) continue;
			bytesOf.set(
				String_codePointAt(char, 0)!,
				String_substring(source, start, i + 1)
			);
		}
		start = i + 1;
	}
	// a byte that is no character, whatever comes after it
	bytesOf.set(0xfffd, "\uf7ff");

	return bytesOf;
}
