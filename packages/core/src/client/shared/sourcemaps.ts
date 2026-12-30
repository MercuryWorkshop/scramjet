import {
	Object_defineProperty,
	Number_isSafeInteger,
	Error,
	TextDecoder_decode,
	Reflect_apply,
	Array_isArray,
	Array_push,
	_Uint8Array,
} from "@/shared/snapshot";
import { nullArray } from "@/shared/htmlparser/safe";
import { base64ToBytes } from "@/shared/util";
import { ProxyCtx, ScramjetClient } from "@client/index";
import { globals } from "@/shared/globals";

enum RewriteType {
	Insert = 0,
	Replace = 1,
}

/** in the output as a string, which is what the rewriter counts in */
type Rewrite = {
	start: number;
} & (
	| {
			type: RewriteType.Insert;
			size: number;
	  }
	| {
			type: RewriteType.Replace;
			end: number;
			str: string;
	  }
);

/**
 * By scramtag: a script's rewrites, or its map as it arrived until something
 * needs them - most scripts never have a function stringified.
 */
export type SourceMaps = Record<string, Rewrite[] | string | Uint8Array>;

function getEnd(rewrite: Rewrite): number {
	if (rewrite.type === RewriteType.Insert) {
		return rewrite.start + rewrite.size;
	} else if (rewrite.type === RewriteType.Replace) {
		return rewrite.end;
	}
	throw "unreachable";
}

export function registerRewrites(
	client: ScramjetClient,
	buf: string | Uint8Array,
	tag: string
) {
	// a buffer is decoded now, before the code it maps has run: the page can
	// have held on to it on the way here (the rewriter's output object is an
	// ordinary one) and changed it since. A base64 string, which is what
	// most scripts carry, can't be, so it waits until it is needed
	client.box.sourcemaps[tag] =
		typeof buf === "string" ? buf : decodeRewrites(buf);
}

function decodeRewrites(buf: string | Uint8Array): Rewrite[] {
	// a script rewritten in the service worker carries its map inline as base64,
	// because it can only reach us as source text. one rewritten in this realm
	// hands the buffer over directly
	const sourcemap = typeof buf === "string" ? base64ToBytes(buf) : buf;
	// indexing the bytes directly rather than through a DataView, whose
	// prototype methods the page can replace
	const u32 = (at: number) =>
		(sourcemap[at] |
			(sourcemap[at + 1] << 8) |
			(sourcemap[at + 2] << 16) |
			(sourcemap[at + 3] << 24)) >>>
		0;

	// decoded on first use, which is after the page has run: so into an array
	// with no prototype, through the snapshot's push, and never through a
	// typed array method the page can replace
	const rewrites = nullArray<Rewrite>() as Rewrite[];

	const rewritelen = u32(0);
	let cursor = 4;
	for (let i = 0; i < rewritelen; i++) {
		const start = u32(cursor);
		cursor += 4;
		const size = u32(cursor);
		cursor += 4;

		const type = sourcemap[cursor] as RewriteType;
		cursor += 1;

		if (type == RewriteType.Insert) {
			Array_push(rewrites, { type, start, size });
		} else if (type == RewriteType.Replace) {
			const end = start + size;

			const oldLen = u32(cursor);
			cursor += 4;

			// clamped to the buffer, as `subarray` was: past its end an index
			// reads undefined
			let have = 0;
			while (have < oldLen && sourcemap[cursor + have] !== undefined) have++;
			const bytes = new _Uint8Array(have);
			for (let b = 0; b < have; b++) bytes[b] = sourcemap[cursor + b];
			let str = TextDecoder_decode(bytes);
			// which takes one it starts with for a byte order mark
			if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
				str = "\ufeff" + str;

			Array_push(rewrites, { type, start, end, str });
			cursor += oldLen;
		}
	}

	return rewrites;
}

const SCRAMTAG = "/*scramtag ";

function extractTag(fn: string): [string, number, number] | null {
	// every function rewritten will have a scramtag comment
	// it will look like this:
	// function name()[possible whitespace]/*scramtag [index] [tag]*/[possible whitespace]{ ... }

	const start = fn.indexOf(SCRAMTAG);
	// no scramtag, probably native function or stolen from scramjet
	if (start === -1) return null;

	const end = fn.indexOf("*/", start);
	if (end === -1) {
		dbg.error("unreachable", fn, start, end);
		throw new Error("unreachable");
	}

	const tag = fn.substring(start + 2, end).split(" ");

	if (
		tag.length !== 3 ||
		tag[0] !== "scramtag" ||
		!Number_isSafeInteger(+tag[1])
	) {
		dbg.error("invalid tag", fn, start, end, tag);
		throw new Error("invalid tag");
	}

	return [tag[2], start, +tag[1]];
}

function doUnrewrite(
	client: ScramjetClient,
	ctx: ProxyCtx<"Function.prototype.toString", "apply">
) {
	// not `ctx.fn.call`, which looks `call` up on the page-writable
	// Function.prototype
	const stringified: string = Reflect_apply(ctx.fn, ctx.this, []);

	const extracted = extractTag(stringified);
	if (!extracted) return ctx.return(stringified);
	const tag = extracted[0];
	const tagOffset = extracted[1];
	const tagStart = extracted[2];

	const fnStart = tagStart - tagOffset;
	const fnEnd = fnStart + stringified.length;
	const stored = client.box.sourcemaps[tag];
	let rewrites: Rewrite[] | undefined;
	if (Array_isArray(stored)) rewrites = stored;
	else if (stored !== undefined)
		rewrites = client.box.sourcemaps[tag] = decodeRewrites(stored);

	if (!rewrites) {
		dbg.warn("failed to get rewrites for tag", tag);

		return ctx.return(stringified);
	}

	let i = 0;
	// skip all rewrites in the file before the fn
	while (i < rewrites.length) {
		if (rewrites[i].start < fnStart) i++;
		else break;
	}

	let end = i;
	while (end < rewrites.length) {
		if (getEnd(rewrites[end]) <= fnEnd) end++;
		else break;
	}
	let newString = "";
	let lastpos = 0;

	// indexed over the range rather than a `slice` to `for...of`: this runs
	// for every `toString` of a rewritten function
	for (; i < end; i++) {
		const rewrite = rewrites[i];
		newString += stringified.slice(lastpos, rewrite.start - fnStart);

		if (rewrite.type === RewriteType.Insert) {
			lastpos = rewrite.start + rewrite.size - fnStart;
		} else if (rewrite.type === RewriteType.Replace) {
			newString += rewrite.str;
			lastpos = rewrite.end - fnStart;
		} else {
			throw "unreachable";
		}
	}

	newString += stringified.slice(lastpos);

	return ctx.return(newString);
}

export const enabled = (client: ScramjetClient) =>
	client.flagEnabled("sourcemaps");

export default function (client: ScramjetClient, self: Self) {
	// a script rewritten outside the client pushes its own sourcemap
	Object_defineProperty(self, globals.pushsourcemapfn, {
		value: (buf: string | Uint8Array, tag: string) => {
			// const before = performance.now();
			registerRewrites(client, buf, tag);
			// if (client.flagEnabled("rewriterLogs")) {
			// 	dbg.time(client.meta, before, `scramtag parse for ${tag}`);
			// }
		},
		enumerable: false,
		writable: false,
		configurable: false,
	});

	// when we rewrite javascript it will make function.toString leak internals
	// this can lead to double rewrites which is bad
	client.Proxy("Function.prototype.toString", {
		apply(ctx) {
			if (client.box.unproxy.has(ctx.this)) {
				// toString is being called on a proxy of a native function
				// `this` will then be the proxy, which has the wrong [[SourceText]]
				// unproxy so it passes through
				ctx.this = client.box.unproxy.get(ctx.this)!;
				// since we know it's a native function, no need to unrewrite
				return;
			}
			// const before = performance.now();
			doUnrewrite(client, ctx);
			// dbg.time(client.meta, before, `scramtag unrewrite for ${ctx.fn.name}`);
		},
	});
}
