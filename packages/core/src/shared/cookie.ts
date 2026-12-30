// thnank you node unblocker guy
import {
	JSON_parse,
	JSON_stringify,
	Number_isFinite,
	Object_keys,
	_Date,
	_Map,
} from "@/shared/snapshot";
import parse from "./set-cookie-parser";

export type Cookie = {
	name: string;
	value: string;
	path?: string;
	expires?: number;
	maxAge?: number;
	domain?: string;
	hostOnly?: boolean;
	secure?: boolean;
	httpOnly?: boolean;
	sameSite?: string; // "strict"|"lax"|"none" or titlecase variants from parsers
	partitioned?: boolean;
	/** when it was first set, in ms; absent on jars saved before this existed */
	created?: number;
};

/** A cookie set, or removed (`null`), or all those created since a time cleared. */
export type CookieChange =
	| { id: string; cookie: Cookie | null }
	| { clearedSince: number };

export class CookieJar {
	/** Told of every change made to the jar, except through `apply`. */
	onchange: ((change: CookieChange) => void) | null = null;
	private cookies: Record<string, Cookie> = {};
	// Index by domain (without leading dot)
	private byDomain: _Map<string, Cookie[]> = new _Map();

	private defaultPath(url: URL): string {
		const pathname = url.pathname;
		if (!pathname || !pathname.startsWith("/")) return "/";
		const lastSlash = pathname.lastIndexOf("/");
		if (lastSlash <= 0) return "/";
		return pathname.slice(0, lastSlash);
	}

	private pathMatches(requestPath: string, cookiePath: string): boolean {
		if (requestPath === cookiePath) return true;
		if (!requestPath.startsWith(cookiePath)) return false;
		if (cookiePath.endsWith("/")) return true;
		return requestPath.charAt(cookiePath.length) === "/";
	}

	private indexCookie(c: Cookie) {
		const key = c.domain!.slice(1);
		let bucket = this.byDomain.get(key);
		if (!bucket) {
			bucket = [];
			this.byDomain.set(key, bucket);
		}
		bucket.push(c);
	}

	private unindexCookie(c: Cookie) {
		const key = c.domain!.slice(1);
		const bucket = this.byDomain.get(key);
		if (!bucket) return;
		const i = bucket.indexOf(c);
		if (i >= 0) bucket.splice(i, 1);
		if (bucket.length === 0) this.byDomain.delete(key);
	}

	/** Sets or removes (`null`) one cookie, as another jar reported it. */
	apply(id: string, cookie: Cookie | null) {
		const prev = this.cookies[id];
		if (prev) this.unindexCookie(prev);
		if (cookie) {
			this.cookies[id] = cookie;
			this.indexCookie(cookie);
		} else {
			delete this.cookies[id];
		}
	}

	private change(id: string, cookie: Cookie | null) {
		this.apply(id, cookie);
		this.onchange?.({ id, cookie });
	}

	setCookies(cookieString: string, url: URL) {
		const parsedCookies = parse(cookieString);

		for (const parsedCookie of parsedCookies) {
			const lowerName = parsedCookie.name.toLowerCase();

			if (lowerName.startsWith("__secure-")) {
				if (!parsedCookie.secure) continue;
			} else if (lowerName.startsWith("__host-")) {
				if (!parsedCookie.secure) continue;
				if (parsedCookie.domain) continue;
				if (parsedCookie.path !== "/") continue;
			}

			const hostOnly = !parsedCookie.domain;
			const expiresTime = parsedCookie.expires?.getTime();
			const expires = Number_isFinite(expiresTime) ? expiresTime : undefined;
			const cookie: Cookie = {
				...parsedCookie,
				hostOnly,
				expires,
			};

			if (!cookie.domain) cookie.domain = url.hostname;
			if (!cookie.domain.startsWith(".")) cookie.domain = "." + cookie.domain;
			if (!cookie.path || !cookie.path.startsWith("/")) {
				cookie.path = this.defaultPath(url);
			}
			if (!cookie.sameSite) cookie.sameSite = "lax";

			const id = `${cookie.domain}@${cookie.path}@${cookie.name}`;

			if (typeof cookie.maxAge === "number") {
				if (!Number_isFinite(cookie.maxAge)) {
					delete cookie.maxAge;
				} else if (cookie.maxAge <= 0) {
					if (this.cookies[id]) this.change(id, null);
					continue;
				} else {
					cookie.expires = _Date.now() + cookie.maxAge * 1000;
				}
			}

			const prev = this.cookies[id];
			// replacing a live cookie keeps its creation time (RFC 6265 5.3 step 11)
			const now = _Date.now();
			const replaces =
				prev && (prev.expires === undefined || prev.expires >= now);
			cookie.created = replaces ? prev.created : now;
			this.change(id, cookie);
		}
	}

	// SameSite enforcement context passed to getCookieList / getCookies.
	// "strict"     – same-site request; all cookies allowed
	// "lax"        – cross-site top-level GET/HEAD navigation; Strict blocked, Lax+None allowed
	// "cross-site" – cross-site subresource or non-GET navigation; only None allowed
	//
	// The cookies matching `url`, as the stored records. `getCookies` serializes
	// these for a Cookie header or `document.cookie`; the Cookie Store API needs
	// the attributes too, so the matching lives here and the two share it.
	getCookieList(
		url: URL,
		fromJs: boolean,
		sameSiteContext: "strict" | "lax" | "cross-site" = "strict"
	): Cookie[] {
		const now = _Date.now();
		const hostname = url.hostname;
		const pathname = url.pathname;
		const validCookies: Cookie[] = [];

		// Walk the hostname's domain suffix chain
		let key: string | undefined = hostname;
		while (key !== undefined) {
			const bucket = this.byDomain.get(key);
			if (bucket) {
				for (const cookie of bucket) {
					if (cookie.expires !== undefined && cookie.expires < now) continue;

					if (cookie.hostOnly && key !== hostname) continue;

					// Scramjet proxies all origins as HTTPS (including those served over HTTP),
					// so we don't enforce the Secure attribute based on protocol here.
					// if (cookie.secure && url.protocol !== "https:") continue;
					if (cookie.httpOnly && fromJs) continue;
					if (!this.pathMatches(pathname, cookie.path!)) continue;

					// SameSite enforcement — compare case-insensitively since parsers may
					// return "Strict"/"Lax"/"None" (titlecase) or "strict"/"lax"/"none".
					const cs = (cookie.sameSite ?? "lax").toLowerCase();
					if (sameSiteContext === "cross-site") {
						// Only SameSite=None cookies are sent cross-site
						if (cs !== "none") continue;
					} else if (sameSiteContext === "lax") {
						// Lax top-level navigation: block Strict, allow Lax and None
						if (cs === "strict") continue;
					}
					// "strict" context: all cookies allowed (no filtering)

					validCookies.push(cookie);
				}
			}
			const dot = key.indexOf(".");
			key = dot === -1 ? undefined : key.slice(dot + 1);
		}

		return validCookies;
	}

	getCookies(
		url: URL,
		fromJs: boolean,
		sameSiteContext: "strict" | "lax" | "cross-site" = "strict"
	): string {
		return this.getCookieList(url, fromJs, sameSiteContext)
			.map((cookie) =>
				cookie.name ? `${cookie.name}=${cookie.value}` : cookie.value
			)
			.join("; ");
	}

	load(cookies: string | Record<string, Cookie>) {
		if (typeof cookies === "object") {
			dbg.error("CookieJar.load was handed an object, not a serialized jar");
			return;
		}
		const parsed: Record<string, Cookie> = JSON_parse(cookies);
		this.clear();
		const ids = Object_keys(parsed);
		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];
			const c = parsed[id];
			if (typeof c.expires === "string") {
				const t = _Date.parse(c.expires as unknown as string);
				c.expires = Number_isFinite(t) ? t : undefined;
			}
			this.change(id, c);
		}
	}

	clear() {
		this.clearSince(0);
	}

	/**
	 * Ids of the cookies created at or after `since`. One with no recorded
	 * creation time predates the field, and counts as created at 0.
	 */
	private idsSince(since: number): string[] {
		const ids = Object_keys(this.cookies);
		const matching: string[] = [];
		for (let i = 0; i < ids.length; i++) {
			if ((this.cookies[ids[i]].created ?? 0) >= since)
				matching[matching.length] = ids[i];
		}
		return matching;
	}

	/** How many cookies `clearSince` would remove. */
	countSince(since: number): number {
		return this.idsSince(since).length;
	}

	/** Remove the cookies created at or after `since`; 0 is all of them. */
	clearSince(since: number) {
		const ids = this.idsSince(since);
		for (let i = 0; i < ids.length; i++) this.apply(ids[i], null);
		this.onchange?.({ clearedSince: since });
	}

	dump(): string {
		return JSON_stringify(this.cookies);
	}
}
