// `scanFragment` replaced a RegExp (which set the page-visible legacy
// `RegExp.input`/`$1`). It has to answer exactly as that RegExp did: never
// "nothing to rewrite" where the RegExp found something, or a URL would reach
// the browser unrewritten.
import { describe, expect, it } from "vitest";
import { scanFragment } from "../src/shared/rewriters/fragmentscan";

const NAMES = [
	"src",
	"href",
	"srcset",
	"imagesrcset",
	"action",
	"formaction",
	"data",
	"poster",
	"background",
	"style",
	"srcdoc",
	"xlink:href",
	"ping",
	"onclick",
	"onload",
	"onerror",
	"integrity",
	"nonce",
	"http-equiv",
];

function regexFor(names: string[]) {
	return new RegExp(
		`(?:^|[\\s/"'])(?:${names.join("|")})(?=[\\s/>=]|$)|<(?:script|style)(?=[\\s/>]|$)`,
		"i"
	);
}

const dict: Record<string, true> = Object.create(null);
let max = 0;
for (const n of NAMES) {
	dict[n.toLowerCase()] = true;
	max = Math.max(max, n.length);
}
const re = regexFor(NAMES);
const scan = (s: string) => scanFragment(s, dict, max);

describe("scanFragment", () => {
	it("agrees with the RegExp on hand-picked markup", () => {
		const cases = [
			"",
			"plain text",
			"style",
			"<b>style</b>",
			"<img src=x>",
			"<IMG SRC=x>",
			"<img/src=x>",
			"<a\thref=x>",
			"<a\nhref=x>",
			"<a\fhref=x>",
			'<a b="1"href=x>',
			"<a b='1'href=x>",
			"<svg><use xlink:href=x>",
			"<a xlink:hrefx=1>",
			"<a data-src=x>",
			"<a srcx=1>",
			"<a src>",
			"<a src/>",
			"<script>",
			"<SCRIPT>",
			"<script/>",
			"<scripts>",
			"<style>",
			"<styles>",
			"src",
			" src",
			"/src",
			"<a src=x>",
			"<a src=x>",
			"<a﻿src=x>",
			"<a onclick=f()>",
			"<a ONCLICK=f()>",
			"x=src",
			"=src=",
			"<a href-x=1>",
			"<aſrc=x>",
			"<a Konclick>",
			"<meta http-equiv=refresh>",
			"<b onclic\u212a=x>",
			"<\u017fcript>",
			"<a \u0130ntegrity>",
		];
		for (const c of cases) expect([c, scan(c)]).toEqual([c, re.test(c)]);
	});

	it("agrees with the RegExp on random markup", () => {
		// characters that matter to either: separators of every kind, the
		// letters of the names in both cases, and the tag openers
		const alphabet = [
			" ",
			"\t",
			"\n",
			"\f",
			"\r",
			"\v",
			" ",
			" ",
			"　",
			"﻿",
			"/",
			'"',
			"'",
			">",
			"=",
			"<",
			"-",
			":",
			"x",
			"ſ",
			"K",
			"src",
			"SRC",
			"href",
			"Href",
			"srcset",
			"on",
			"click",
			"style",
			"STYLE",
			"script",
			"Script",
			"xlink:",
			"data",
			"<script",
			"<style",
			"<STYLE",
			"clic",
			"\u0130",
			"integr",
			"ity",
		];
		let seed = 12345;
		const rand = (n: number) => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed % n;
		};
		for (let k = 0; k < 200000; k++) {
			let s = "";
			const len = rand(12);
			for (let i = 0; i < len; i++) s += alphabet[rand(alphabet.length)];
			const want = re.test(s);
			if (scan(s) !== want) expect([s, scan(s)]).toEqual([s, want]);
		}
	});
});
