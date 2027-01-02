import { BareResponse } from "@mercuryworkshop/proxy-transports";
import { BodyType, ScramjetFetchHandler, ScramjetFetchParsed } from ".";
import {
	ScramjetHeaders,
	isHtmlMimeType,
	isJavascriptMimeType,
	rewriteCss,
	rewriteHtml,
	rewriteJs,
	wrapWorker,
} from "@/shared";
import {
	type HtmlContext,
	StreamingHtmlRewriter,
	htmlRewriterHooked,
} from "@/shared/rewriters/html";
import {
	giveNewScriptId,
	replaceAsciiAll,
	rewriteScriptForReuse,
} from "@/shared/rewriters/js";
import type { URLMeta } from "@/shared/rewriters/url";
import { rewriterWasm } from "@/shared/rewriters/wasm";
import {
	bomSniff,
	extractCharsetFromContentType,
	extractCharsetFromCss,
	sniffEncoding,
} from "@/shared/sniffEncoding";
import { fromByteText, keepsBytes } from "@/shared/pageBytes";
import { documentReferrer } from "./headers";
import { isDocument } from "./util";
import {
	TextDecoder_decode,
	TextEncoder_encode,
	_TextDecoder,
	_Uint8Array,
} from "@/shared/snapshot";

/**
 * The body to send for `response`. A document stays in its encoding if it can,
 * because its forms and `characterSet` go by it. Everything else that is rewritten
 * is UTF-8 from then on. `headers`, which it is sent with, are made to say so.
 */
export async function rewriteBody(
	handler: ScramjetFetchHandler,
	parsed: ScramjetFetchParsed,
	response: BareResponse,
	headers: ScramjetHeaders
): Promise<BodyType> {
	const contentType = response.headers.get("content-type");

	if (isDocument(parsed.destination)) {
		if (!isHtmlMimeType(contentType ?? "")) return response.body;

		headers.set("content-type", "text/html; charset=utf-8");
		const htmlcontext: HtmlContext = {
			loadScripts: true,
			inline: true,
			source: parsed.url.href,
			headers: response.rawHeaders,
			referrer: documentReferrer(parsed),
		};
		if (response.body && !htmlRewriterHooked(handler.context)) {
			return streamHtml(
				headers,
				response.body as ReadableStream<Uint8Array>,
				contentType,
				parsed.meta,
				new StreamingHtmlRewriter(handler.context, parsed.meta, htmlcontext)
			);
		}
		const bytes = new _Uint8Array(await response.arrayBuffer());
		parsed.meta.encoding = sniffEncoding(
			bytes,
			contentType,
			parsed.meta.encoding
		);

		return rewriteHtml(
			new _TextDecoder(parsed.meta.encoding).decode(bytes),
			handler.context,
			parsed.meta,
			htmlcontext
		);
	}

	switch (parsed.destination) {
		case "script":
		case "sharedworker":
		case "worker": {
			// do not attempt to rewrite a 404 response
			if (response.ok) {
				// don't rewrite invalid module scripts when the server declares a non-JS type
				if (
					parsed.isModule &&
					contentType &&
					!isJavascriptMimeType(contentType)
				) {
					return response.body;
				}

				labelUtf8(headers, parsed.meta.encoding && "text/javascript");
				const bytes = new _Uint8Array(await response.arrayBuffer());
				// a module is UTF-8 whatever its header says, but Chromium reads a
				// module worker's own script by it
				const isAlwaysUtf8 = parsed.isModule && !parsed.isWorkerScript;
				const encoding = isAlwaysUtf8
					? "UTF-8"
					: (ownEncoding(bytes, contentType) ??
						parsed.meta.encoding ??
						"UTF-8");
				const source = toUtf8(bytes, encoding);
				// a blob URL names one page's object, so its script can't come back
				// in a later session, and `no-store` asks not to be kept for one
				const persist =
					parsed.url.protocol !== "blob:" &&
					!/\bno-store\b/i.test(response.headers.get("cache-control") ?? "");
				let rewritten =
					(await reusedRewrite(
						handler,
						source,
						response.url,
						parsed,
						persist
					)) ??
					rewriteJs(
						source,
						response.url,
						handler.context,
						parsed.meta,
						parsed.isModule
					);

				if (handler.context.config.debug.debugSourceURL) {
					if (typeof rewritten !== "string") {
						rewritten = TextDecoder_decode(rewritten);
					}
					rewritten += `\n//# sourceURL=${parsed.url.href}`;
				}

				if (parsed.isWorkerScript)
					return wrapWorker(
						rewritten,
						handler.context,
						parsed.meta,
						parsed.isModule
					);

				return rewritten as unknown as ArrayBuffer;
			}
			return response.body;
		}
		case "style": {
			labelUtf8(headers, "text/css");
			const bytes = new _Uint8Array(await response.arrayBuffer());
			const encoding = parsed.isModule
				? "UTF-8"
				: (ownEncoding(bytes, contentType) ??
					extractCharsetFromCss(bytes) ??
					parsed.meta.encoding ??
					"UTF-8");
			// its imports fall back to it in turn
			parsed.meta.encoding = encoding;

			return rewriteCss(
				decodeAs(bytes, encoding),
				handler.context,
				parsed.meta
			);
		}
		default:
			return response.body;
	}
}

/** The encoding that a script or stylesheet comes with, which wins over any other. */
function ownEncoding(
	bytes: Uint8Array,
	contentType: string | null
): string | null {
	return bomSniff(bytes) ?? extractCharsetFromContentType(contentType ?? "");
}

function decodeAs(bytes: Uint8Array, encoding: string): string {
	// the standard's name for encodings that no browser decodes any more
	const label = encoding === "replacement" ? "UTF-8" : encoding;

	return new _TextDecoder(label).decode(bytes);
}

/** `bytes` in UTF-8, which is all the script rewriter reads. */
function toUtf8(bytes: Uint8Array, encoding: string): Uint8Array {
	if (encoding === "UTF-8") return bytes;

	return TextEncoder_encode(decodeAs(bytes, encoding));
}

/**
 * Have the Content-Type of a rewritten script or stylesheet say that it is
 * UTF-8. One without a type is only given `typeIfNone`, if there is one.
 */
function labelUtf8(headers: ScramjetHeaders, typeIfNone?: string) {
	const type = headers.get("content-type");
	if (type) {
		headers.set("content-type", type.split(";")[0] + "; charset=utf-8");
	} else if (typeIfNone) {
		// with no type at all, the browser goes by the element's `charset`
		headers.set("content-type", typeIfNone + "; charset=utf-8");
	}
}

/**
 * How much of a document the encoding is sniffed from: the prescan reads the
 * first 1024 bytes for a `<meta charset>`.
 * https://html.spec.whatwg.org/multipage/parsing.html#prescan-a-byte-stream-to-determine-its-encoding
 */
const SNIFF_BYTES = 1024;

/** the most of a document {@link streamHtml} rewrites in one go */
const REWRITE_SLICE = 65536;

/**
 * A document's body, rewritten as it arrives.
 *
 * Resolves once there is something to send, so a body that fails before then
 * fails the fetch, whose caller can still answer with something else.
 */
async function streamHtml(
	headers: ScramjetHeaders,
	body: ReadableStream<Uint8Array>,
	contentType: string | null,
	meta: URLMeta,
	rewriter: StreamingHtmlRewriter
): Promise<ReadableStream<Uint8Array>> {
	const reader = body.getReader();
	let decoder: InstanceType<typeof _TextDecoder> | null = null;
	let head: Uint8Array[] = [];
	let headLength = 0;

	const decode = (bytes: Uint8Array) => {
		if (!decoder) {
			head[head.length] = bytes;
			headLength += bytes.length;
			if (headLength < SNIFF_BYTES) return "";
			return startDecoding();
		}

		return rewriter.write(decoder.decode(bytes, { stream: true }));
	};
	const startDecoding = () => {
		const all = new _Uint8Array(headLength);
		let at = 0;
		for (const chunk of head) {
			all.set(chunk, at);
			at += chunk.length;
		}
		head = [];
		meta.encoding = sniffEncoding(all, contentType, meta.encoding);
		if (keepsBytes(meta.encoding)) {
			rewriter.encoding = meta.encoding;
			headers.set("content-type", `text/html; charset=${meta.encoding}`);
		}
		decoder = new _TextDecoder(
			rewriter.encoding ? "x-user-defined" : meta.encoding
		);

		return rewriter.write(decoder.decode(all, { stream: true }));
	};

	// what is left of a chunk too big to rewrite at once
	let rest: Uint8Array | undefined;

	/** the next piece of output, or the last */
	const next = async (): Promise<{ text: string; done: boolean }> => {
		try {
			for (;;) {
				let done = false;
				let value = rest;
				rest = undefined;
				if (!value) ({ done, value } = await reader.read());
				// A body that arrives all at once - from a cache - is still
				// rewritten a slice per pull. The page is parsed on the thread
				// that rewrites it, and one rewrite of a whole document holds
				// its parser, and its first paint, until the last byte is done.
				if (value && value.length > REWRITE_SLICE) {
					rest = value.subarray(REWRITE_SLICE);
					value = value.subarray(0, REWRITE_SLICE);
				}
				const text = done
					? (decoder ? "" : startDecoding()) +
						rewriter.write(decoder!.decode()) +
						rewriter.end()
					: decode(value!);
				if (text || done) return { text, done };
			}
		} catch (e) {
			reader.cancel(e).catch(() => {});
			throw e;
		}
	};
	let first: Awaited<ReturnType<typeof next>> | null = await next();

	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			// if this throws, the document is cut off where the rewrite failed,
			// rather than the rest of it going out unrewritten
			const { text, done } = first ?? (await next());
			first = null;
			if (text) {
				controller.enqueue(
					rewriter.encoding ? fromByteText(text) : TextEncoder_encode(text)
				);
			}
			if (done) controller.close();
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
}

/** how much rewritten script a handler keeps, in bytes, before starting over */
const SCRIPT_REWRITES_MAX = 64 * 1024 * 1024;

declare const COMMITHASH: string;
declare const BUILDDATE: string;

/**
 * Where rewrites outlive the page: Cache Storage, under a name that changes
 * with every build, so a new rewriter never answers with an old one's output.
 * The wasm is a file of its own and can change without the rest, so its digest
 * is part of the name.
 */
const REWRITES_CACHE = "$scramjet$rewrites:";
/** entries kept in it; past this the oldest go */
const REWRITES_CACHE_ENTRIES = 4000;
/** how many are added between checks of that */
const REWRITES_TRIM_EVERY = 500;

async function openRewritesCache(): Promise<Cache | null> {
	const wasm = rewriterWasm();
	if (typeof caches === "undefined" || !wasm) return null;
	try {
		const current =
			REWRITES_CACHE + [COMMITHASH, BUILDDATE, await sha256(wasm)].join(":");
		// another build's entries are no use to this one
		for (const name of await caches.keys())
			if (name.startsWith(REWRITES_CACHE) && name !== current)
				await caches.delete(name);
		const cache = await caches.open(current);
		void trimRewritesCache(cache);
		return cache;
	} catch {
		return null;
	}
}

/**
 * Forget every script rewrite: the stored ones, and those `handlers` hold. For
 * an embedder clearing browsing data, which these are.
 */
export async function clearScriptRewrites(
	handlers: ScramjetFetchHandler[] = []
): Promise<void> {
	for (const handler of handlers) {
		handler.scriptRewrites.clear();
		handler.scriptRewritesSize = 0;
		handler.rewritesCache = undefined;
	}
	for (const name of await caches.keys())
		if (name.startsWith(REWRITES_CACHE)) await caches.delete(name);
}

/** Past the limit, the oldest quarter goes: keys come back oldest first. */
async function trimRewritesCache(cache: Cache) {
	try {
		const keys = await cache.keys();
		if (keys.length <= REWRITES_CACHE_ENTRIES) return;
		const drop = keys.length - (REWRITES_CACHE_ENTRIES * 3) / 4;
		await Promise.all(keys.slice(0, drop).map((key) => cache.delete(key)));
	} catch {
		// the next check gets them
	}
}

const hex = (bytes: Uint8Array) => {
	let out = "";
	for (let i = 0; i < bytes.length; i++)
		out += bytes[i].toString(16).padStart(2, "0");
	return out;
};

const sha256 = async (bytes: Uint8Array) =>
	hex(
		new _Uint8Array(
			await crypto.subtle.digest("SHA-256", bytes as BufferSource)
		)
	);

/**
 * A script's rewrite, from an earlier one of the same bytes when there is one:
 * this handler's, or one kept in Cache Storage from another session. Each
 * copy handed out gets a PST registration ID of its own - two realms running
 * one script would otherwise register as one - and a stored one gets this
 * frame's prefix in place of the frame it was made for.
 *
 * Undefined when there is no digest to key on (no `crypto.subtle` outside a
 * secure context) or the script does not rewrite cleanly, which then goes
 * the ordinary way. Without `persist`, only this handler keeps it.
 */
async function reusedRewrite(
	handler: ScramjetFetchHandler,
	source: Uint8Array,
	url: string,
	parsed: ScramjetFetchParsed,
	persist: boolean
): Promise<Uint8Array | undefined> {
	if (!globalThis.crypto?.subtle) return undefined;

	// everything the output depends on but the frame's prefix, which is
	// swapped in on the way out
	const key =
		(parsed.isModule ? "m" : "s") +
		(await sha256(source)) +
		"\0" +
		url +
		"\0" +
		parsed.meta.base.href +
		"\0" +
		(parsed.meta.initiatorOrigin ?? parsed.meta.origin.origin) +
		"\0" +
		handler.rewriteFingerprint(parsed.url.href);
	const prefix = handler.context.prefix.pathname;

	const entry = handler.scriptRewrites.get(key);
	if (entry) {
		const copy = entry.js.slice();
		if (entry.idAt !== -1) giveNewScriptId(copy, entry.idAt);
		return copy;
	}

	const remember = (js: Uint8Array, idAt: number) => {
		handler.scriptRewritesSize += js.length;
		if (handler.scriptRewritesSize > SCRIPT_REWRITES_MAX) {
			handler.scriptRewrites.clear();
			handler.scriptRewritesSize = js.length;
		}
		handler.scriptRewrites.set(key, { js, idAt });
	};

	const cache = persist
		? await (handler.rewritesCache ??= openRewritesCache())
		: null;
	const storedAt =
		cache &&
		new URL(
			"/$scramjet$rewrites/" + (await sha256(TextEncoder_encode(key))),
			location.href
		).href;

	if (cache && storedAt) {
		try {
			const stored = await cache.match(storedAt);
			const storedPrefix = stored?.headers.get("x-scramjet-prefix");
			if (stored && storedPrefix && storedPrefix.length === prefix.length) {
				const js = new _Uint8Array(await stored.arrayBuffer());
				const idAt = Number(stored.headers.get("x-scramjet-id-at"));
				replaceAsciiAll(js, storedPrefix, prefix);
				remember(js, idAt);
				const copy = js.slice();
				if (idAt !== -1) giveNewScriptId(copy, idAt);
				return copy;
			}
		} catch {
			// a cache that cannot be read is a miss
		}
	}

	const fresh = rewriteScriptForReuse(
		source,
		url,
		handler.context,
		parsed.meta,
		parsed.isModule
	);
	if (!fresh) return undefined;
	remember(fresh.js, fresh.idAt);
	if (cache && storedAt) {
		// not awaited: the page does not wait on the copy for later
		cache
			.put(
				storedAt,
				new Response(fresh.js.slice(), {
					headers: {
						"content-type": "text/javascript",
						"x-scramjet-prefix": prefix,
						"x-scramjet-id-at": String(fresh.idAt),
					},
				})
			)
			.catch(() => {});
		if (++handler.rewritesStored % REWRITES_TRIM_EVERY === 0)
			void trimRewritesCache(cache);
	}

	// the first copy is the one just made, and its ID is already its own
	return fresh.js.slice();
}
