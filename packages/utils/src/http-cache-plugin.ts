// HTTP cache plugin for ScramjetFetchHandler.
//
// Service-worker `fetch` ignores the browser's HTTP cache, so without this
// every navigation re-runs the full network fetch even for unchanged
// resources. This plugin caches the **upstream** response (the BareResponse
// as received from the network, BEFORE rewriteResponseHeaders / rewriteBody
// run). On a hit we hand that same untouched response to the pipeline, which
// then re-rewrites with the current Frame's prefix.
//
// Storing pre-rewrite means:
//   - The cache is shared across Frames, Controllers, and page reloads --
//     one Frame's hit serves another Frame's request because the stored
//     bytes contain only the upstream's URLs, not any frame-bound prefix.
//   - Redirect Location / Content-Location and Link headers come out of
//     `rewriteResponseHeaders` correctly on each hit, because that runs
//     on the cache-derived response just like a fresh one.
//   - We don't skip the rewriter on hit; we only skip the network. That's
//     where the win actually is for service-worker proxying.
//
// Implementation aims for RFC 9111 (HTTP caching) compliance for a
// PRIVATE cache (browser-local, single-user):
//
//   - Only GET responses are stored; they answer GET and HEAD.
//   - Cacheable status codes per RFC 9110 §15.1: 200 203 204 300 301 308
//     404 405 410 414 501. Other statuses pass through. 206 is omitted
//     because the Cache API spec (Service Workers §cache-put) rejects
//     partial responses outright.
//   - `Cache-Control: no-store` and `Vary: *` opt out.
//   - Freshness:
//       1. `Cache-Control: max-age`,
//       2. `Expires`,
//       3. heuristic 10% × (Date - Last-Modified) per RFC 9111 §4.2.2.
//   - `Cache-Control: no-cache` / `Pragma: no-cache` are honoured, on
//     a request as well, and so is a request's `Cache-Control: max-age=0`.
//   - One entry per URL, which answers a request whose headers named by
//     `Vary` were sent with the same values.
//   - A successful request with an unsafe method drops the entry for its URL.
//
// 304 revalidation isn't handled here yet -- stale entries fall through to
// a full refetch. Adding it cleanly requires a hook position that lets us
// substitute the cached body AFTER the network 304 arrives but BEFORE
// `rewriteBody` runs, without going through `rewriteBody` again. That can
// come later.

import {
	BareResponse,
	type BareRequestInit,
} from "@mercuryworkshop/proxy-transports";
import { type ScramjetFetchRequest } from "@mercuryworkshop/scramjet";
import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";

export const CACHE_NAME = "scramjet-http-cache-v2";

/** Header recording when this entry entered the cache (ms since epoch). */
const STORED_AT_HEADER = "x-sj-cached-at";

/** Header with what `selectedHeaders` made of the request for this entry. */
const SELECTED_HEADER = "x-sj-selected";

/** The methods that change nothing on the server (RFC 9110 §9.2.1). */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

/**
 * Status codes RFC 9110 §15.1 marks as "cacheable by default", minus 206:
 * the Cache API rejects partial responses (cache.put throws TypeError on
 * any non-200/non-OK response with a Content-Range), so storing them is a
 * non-starter regardless of what HTTP allows.
 */
const DEFAULT_CACHEABLE_STATUSES = new Set([
	200, 203, 204, 300, 301, 308, 404, 405, 410, 414, 501,
]);

/**
 * Statuses for which the Fetch spec forbids a body. The Response constructor
 * throws TypeError if you pair any of these with a body -- even an empty
 * string or 0-byte buffer.
 */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

interface CacheControlDirectives {
	"no-store"?: boolean;
	"no-cache"?: boolean;
	"must-revalidate"?: boolean;
	"proxy-revalidate"?: boolean;
	private?: boolean;
	public?: boolean;
	"max-age"?: number;
	"stale-while-revalidate"?: number;
	"stale-if-error"?: number;
}

function parseCacheControl(value: string | null): CacheControlDirectives {
	const out: CacheControlDirectives = {};
	if (!value) return out;
	for (const raw of value.split(",")) {
		const part = raw.trim();
		if (!part) continue;
		const eq = part.indexOf("=");
		const name = (eq === -1 ? part : part.slice(0, eq))
			.trim()
			.toLowerCase() as keyof CacheControlDirectives;
		if (eq === -1) {
			(out as any)[name] = true;
			continue;
		}
		let v = part.slice(eq + 1).trim();
		if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
		if (
			name === "max-age" ||
			name === "stale-while-revalidate" ||
			name === "stale-if-error"
		) {
			const n = parseInt(v, 10);
			if (Number.isFinite(n) && n >= 0) (out as any)[name] = n;
		} else {
			(out as any)[name] = true;
		}
	}
	return out;
}

function saysNoCache(headers: Headers): boolean {
	return (
		parseCacheControl(headers.get("cache-control"))["no-cache"] === true ||
		(headers.get("pragma") ?? "").toLowerCase().includes("no-cache")
	);
}

/** RFC 9111 §4.2.1 freshness lifetime calculation, for a private cache. */
function freshnessLifetimeSeconds(
	headers: Headers,
	cc: CacheControlDirectives,
	dateMs: number
): number | null {
	if (cc["max-age"] !== undefined) return cc["max-age"];

	const expires = headers.get("expires");
	if (expires) {
		const expMs = Date.parse(expires);
		if (Number.isFinite(expMs)) {
			return Math.max(0, (expMs - dateMs) / 1000);
		}
	}

	const lastModified = headers.get("last-modified");
	if (lastModified) {
		const lmMs = Date.parse(lastModified);
		if (Number.isFinite(lmMs) && lmMs <= dateMs) {
			// RFC 9111 §4.2.2 heuristic: 10% of the time since Last-Modified.
			return ((dateMs - lmMs) * 0.1) / 1000;
		}
	}

	return null;
}

/** Current age (seconds) of a stored response per RFC 9111 §4.2.3. */
function currentAgeSeconds(headers: Headers, storedAtMs: number): number {
	const ageHeader = headers.get("age");
	const initialAge = ageHeader ? parseInt(ageHeader, 10) || 0 : 0;
	const residentTime = (Date.now() - storedAtMs) / 1000;
	return initialAge + residentTime;
}

function isCacheableMethod(method: string): boolean {
	return method === "GET" || method === "HEAD";
}

/**
 * Whether a response (status + Cache-Control + Vary) is allowed to be stored.
 * RFC 9110 §15.1 + RFC 9111 §3. `headers` is the upstream's raw response
 * headers, not yet through scramjet's response-header rewriter.
 */
function responseIsStorable(
	status: number,
	headers: Headers,
	method: string
): boolean {
	// Entries are keyed as GETs: a HEAD's would answer the next GET with no body.
	if (method !== "GET") return false;
	if (!DEFAULT_CACHEABLE_STATUSES.has(status)) return false;

	const cc = parseCacheControl(headers.get("cache-control"));
	if (cc["no-store"]) return false;

	// "Vary: *" means "never reusable".
	const vary = headers.get("vary");
	if (vary && vary.split(",").some((v) => v.trim() === "*")) return false;

	return true;
}

/** The cache key for an *underlying* URL. */
function cacheKey(parsedUrl: string): string {
	return "https://sj-cache.invalid/" + encodeURIComponent(parsedUrl);
}

/**
 * The values a request was sent with for the headers that `vary` names. The
 * Cache API can't compare them itself: a native `Request` takes no `Cookie`.
 */
function selectedHeaders(vary: string | null, sent: BareRequestInit): string {
	const headers = nativeHeadersFromRaw(sent.headers ?? []);
	const names = (vary ?? "").split(",").map((name) => name.trim());
	const values = names.map((name) => (name ? headers.get(name) : null));

	return encodeURIComponent(JSON.stringify(values));
}

/** Rebuild a Headers object from the BareResponse's rawHeaders array. */
function nativeHeadersFromRaw(
	raw: ReadonlyArray<readonly [string, string]>
): Headers {
	const h = new Headers();
	for (const [k, v] of raw) {
		try {
			h.append(k, v);
		} catch {
			// some upstream headers (e.g. malformed Set-Cookie) are rejected
			// by the native Headers; just drop them.
		}
	}
	return h;
}

/** Strip our internal bookkeeping from a stored Response's headers. */
function strippedHeadersFromStored(stored: Response): Headers {
	const out = new Headers();
	for (const [k, v] of stored.headers.entries()) {
		if (k === STORED_AT_HEADER || k === SELECTED_HEADER) continue;
		try {
			out.append(k, v);
		} catch {}
	}
	return out;
}

/**
 * Hand one copy of a body to `store`, and return the other, for the page.
 *
 * If the page cancels its copy, the download stops and the store fails: an
 * endless body would otherwise be read into the cache forever. The page's copy
 * does not end until the store settles, so that a request made once a response
 * has been read finds that response in the cache, not the one it replaced.
 */
function splitBody(
	body: ReadableStream<Uint8Array>,
	store: (
		body: ReadableStream<Uint8Array>,
		cancelled: AbortSignal
	) => Promise<void>
): ReadableStream<Uint8Array> {
	const [forPage, forCache] = body.tee();
	const reader = forPage.getReader();
	const cancel = new AbortController();
	const { signal } = cancel;
	const stored = store(
		forCache.pipeThrough(new TransformStream(), { signal }),
		signal
	);

	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) {
				await stored;
				controller.close();
			} else {
				controller.enqueue(value);
			}
		},
		cancel(reason) {
			cancel.abort(reason);

			return reader.cancel(reason);
		},
	});
}

/**
 * Build a `Response` to put in the Cache API. Tags it with our internal
 * headers, for freshness and `Vary` to be checked on later lookups.
 */
function buildStorableResponse(
	body: ReadableStream<Uint8Array> | null,
	status: number,
	statusText: string,
	rawHeaders: ReadonlyArray<readonly [string, string]>,
	sent: BareRequestInit
): Response {
	const native = nativeHeadersFromRaw(rawHeaders);
	native.set(STORED_AT_HEADER, String(Date.now()));
	native.set(SELECTED_HEADER, selectedHeaders(native.get("vary"), sent));
	return new Response(NULL_BODY_STATUSES.has(status) ? null : body, {
		status,
		statusText,
		headers: native,
	});
}

export interface HttpCachePluginOptions {
	/** Name of the underlying Cache API entry. Defaults to CACHE_NAME. */
	cacheName?: string;
}

/**
 * RFC-9111-ish HTTP cache for ScramjetFetchHandler.
 *
 * One instance can be installed onto multiple Frames -- the WeakMap of
 * "did this request come from cache?" book-keeping is per-instance, not
 * per-Frame, so nothing leaks across installs.
 */
export class HttpCachePlugin extends ManagedPlugin {
	readonly cacheName: string;

	private cachePromise: Promise<Cache> | null = null;
	// Marks requests whose `earlyResponse` we sourced from the cache, so the
	// preresponse hook below knows not to re-store them. WeakMap keys are
	// the request objects so entries clean themselves up automatically.
	private cameFromCache = new WeakMap<ScramjetFetchRequest, true>();
	/** What each request is sent with, cookies included. */
	private sent = new WeakMap<ScramjetFetchRequest, BareRequestInit>();

	constructor(options: HttpCachePluginOptions = {}) {
		super("scramjet-http-cache", []);
		this.cacheName = options.cacheName ?? CACHE_NAME;
	}

	/** Lazy-open the underlying Cache. Memoized for the plugin's lifetime. */
	private openCache(): Promise<Cache> {
		if (!this.cachePromise) {
			this.cachePromise = caches.open(this.cacheName);
		}
		return this.cachePromise;
	}

	install(frame: Frame): void {
		super.install(frame);

		const hooks = frame.fetchHandler.hooks.fetch;

		// ----- request: cache lookup --------------------------------------
		this.tap(hooks.request, async (ctx, props) => {
			const req = ctx.request;
			this.sent.set(req, props.init);
			if (!isCacheableMethod(req.method)) return;
			const reqCache = req.cache as string;
			// Honour the request's own cache mode where it asks for fresh data.
			if (reqCache === "no-store" || reqCache === "reload") return;
			// Don't undo an earlyResponse another plugin already set.
			if (props.earlyResponse) return;

			const cache = await this.openCache();
			const stored = await cache.match(cacheKey(ctx.parsed.url.href));
			if (
				!stored ||
				stored.headers.get(SELECTED_HEADER) !==
					selectedHeaders(stored.headers.get("vary"), props.init)
			) {
				return;
			}

			const storedAt = parseInt(
				stored.headers.get(STORED_AT_HEADER) ?? "0",
				10
			);
			const cc = parseCacheControl(stored.headers.get("cache-control"));

			const sent = nativeHeadersFromRaw(props.init.headers ?? []);
			const mustRevalidateBeforeUse =
				saysNoCache(stored.headers) ||
				saysNoCache(sent) ||
				// Chromium goes by no other max-age of a request's
				parseCacheControl(sent.get("cache-control"))["max-age"] === 0 ||
				reqCache === "no-cache";

			const dateMs = (() => {
				const d = stored.headers.get("date");
				if (d) {
					const v = Date.parse(d);
					if (Number.isFinite(v)) return v;
				}
				return storedAt || Date.now();
			})();

			const lifetime = freshnessLifetimeSeconds(stored.headers, cc, dateMs);
			const age = currentAgeSeconds(stored.headers, storedAt);
			const fresh =
				!mustRevalidateBeforeUse && lifetime !== null && age < lifetime;

			if (!fresh) {
				// Stale; fall through to the network. (TODO: 304 revalidation.)
				return;
			}

			// Build a BareResponse around the stored bytes/headers and hand
			// it to doNetworkFetch via earlyResponse. The pipeline will then
			// run rewriteResponseHeaders/rewriteBody/etc. as if we'd just
			// fetched it.
			const headers = strippedHeadersFromStored(stored);
			// Recompute Age the consumer sees so it isn't stuck at storage
			// time.
			if (storedAt) {
				headers.set("age", String(Math.floor((Date.now() - storedAt) / 1000)));
			}

			const isNullBody = NULL_BODY_STATUSES.has(stored.status);
			// the stored body as a stream, not read out first: a document is
			// rewritten as it arrives, and a hit is no reason to make it wait
			// for its last byte
			const earlyBody = isNullBody ? null : stored.body;

			const earlyResponse = BareResponse.fromNativeResponse(
				new Response(earlyBody, {
					status: stored.status,
					statusText: stored.statusText,
					headers,
				})
			);

			earlyResponse.url = props.url.href;

			this.cameFromCache.set(req, true);
			props.earlyResponse = earlyResponse;
		});

		// ----- preresponse: cache store -----------------------------------
		this.tap(hooks.preresponse, async (ctx, props) => {
			const req = ctx.request;
			// Skip if this body came back via cache.match -- restoring it
			// would just rewrite the same bytes with a fresh STORED_AT_HEADER
			// (resetting the freshness clock).
			if (this.cameFromCache.has(req)) {
				this.cameFromCache.delete(req);
				return;
			}

			const { status, statusText, rawHeaders } = props.response;
			const key = cacheKey(ctx.parsed.url.href);
			if (!SAFE_METHODS.has(req.method) && status >= 200 && status < 400) {
				await (await this.openCache()).delete(key, { ignoreVary: true });
			}

			if ((req.cache as string) === "no-store") return;
			if (!isCacheableMethod(req.method)) return;

			const headers = nativeHeadersFromRaw(rawHeaders);
			if (!responseIsStorable(status, headers, req.method)) return;

			const sent = this.sent.get(req) ?? {};
			const store = async (
				body: ReadableStream<Uint8Array> | null,
				cancelled?: AbortSignal
			) => {
				try {
					const cache = await this.openCache();
					await cache.put(
						key,
						buildStorableResponse(body, status, statusText, rawHeaders, sent)
					);
				} catch (err) {
					// if nothing read it, the page's copy could not be cancelled
					body?.cancel(err).catch(() => {});
					// Cache.put can fail on opaque or oddly-headered responses;
					// don't let a cache write failure break the actual fetch.
					if (!cancelled?.aborted) {
						console.warn("[scramjet-http-cache] cache.put failed:", err);
					}
				}
			};

			if (NULL_BODY_STATUSES.has(status) || !props.response.body) {
				await store(null);
				return;
			}

			// One copy of the body goes on to the page as it arrives, the
			// other into the cache. Draining it first held the page's copy
			// back until the whole body had downloaded, which for a document
			// is its first byte arriving after its last.
			const { url, redirected } = props.response;
			props.response = Object.assign(
				new BareResponse(splitBody(props.response.body, store), props.response),
				// what a `Response` can't be made with, `Set-Cookie` among it
				{ url, redirected, rawHeaders }
			);
		});
	}

	/**
	 * Drop every entry in the HTTP cache. Returns whether the underlying
	 * Cache existed and was deleted.
	 */
	async bust(): Promise<boolean> {
		try {
			// Drop the memoized handle too; the next install will re-open
			// against a fresh empty cache.
			this.cachePromise = null;
			return await caches.delete(this.cacheName);
		} catch (err) {
			console.error("[scramjet-http-cache] bust failed:", err);
			return false;
		}
	}
}
