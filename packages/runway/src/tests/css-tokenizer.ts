import { rewriteCss, rewriteUrl } from "@mercuryworkshop/scramjet/bundled";
import { directTest, serverTest } from "../testcommon.ts";

// What is a URL in a stylesheet and what only looks like one, down to the
// escapes, the comments and the ends the text is cut off at. Chrome is the
// judge: each sheet is one <style>, and what it loads, what its rules
// serialize to and what its text reads as have to be the same in both.

const BACKSLASH = "\\";

/**
 * One <style> per case. `U` in one is a URL of its own to load, and `#e` an
 * element of its own for it to apply to. A sheet's URLs read back absolute,
 * and with other escapes than the author's for the cases in `respelled`.
 */
function sheetsTest(
	name: string,
	cases: Record<string, string>,
	respelled: string[] = []
) {
	return serverTest({
		name,
		start: async (server) => {
			const names = Object.keys(cases);
			server.on("request", (req, res) => {
				const path = req.url!.split("?")[0];
				if (path === "/") {
					const styles = names.map((n) => {
						const text = cases[n]
							.replaceAll("U", `/load/${n}`)
							.replaceAll("#e", `#${n}`);

						return `<style data-case="${n}">${text}</style>`;
					});
					res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
					res.end(`<!doctype html><html><head>${styles.join("\n")}</head><body>
${names.map((n) => `<b id="${n}">x</b>`).join("")}
<script>
runTest(async () => {
	await new Promise((r) => (document.readyState === "complete" ? r() : addEventListener("load", r)));
	await new Promise((r) => setTimeout(r, 300));
	// a URL that was not rewritten resolves to the proxy's origin
	const loaded = performance.getEntriesByType("resource").map((e) => e.name);
	const own = (text) => text.replaceAll(location.origin, "");
	for (const style of document.querySelectorAll("style")) {
		const name = style.dataset.case;
		assertConsistent(name, {
			loads: [...new Set(loaded.map(own).filter((n) => n.split("?")[0] === "/load/" + name))].sort(),
			rules: [...style.sheet.cssRules].map((r) => own(r.cssText)),
			text: ${JSON.stringify(respelled)}.includes(name) ? null : own(style.textContent),
		});
	}
}, true);
</script></body></html>`);
				} else {
					res.writeHead(200, {
						"Content-Type": req.headers.accept?.includes("text/css")
							? "text/css"
							: "text/plain",
					});
					res.end();
				}
			});
		},
	});
}

function createRewriteContext() {
	const context = {
		config: {},
		prefix: new URL("https://proxy.test/service/"),
		interface: {
			codecEncode: encodeURIComponent,
			codecDecode: decodeURIComponent,
		},
	} as any;
	const meta = {
		origin: new URL("https://example.com"),
		base: new URL("https://example.com/css/app.css"),
	} as any;

	return { context, meta };
}

export default [
	sheetsTest("css-tokenizer-import", {
		minified: `@import"U";`,
		comment: `@import/**/"U";`,
		uppercase: `@IMPORT "U";`,
		escaped: `@${BACKSLASH}69mport "U";`,
		afterComment: `/* a */@import 'U' screen;`,
		escapedUrl: `@import u${BACKSLASH}72l(U);`,
		notFirst: `@import foo "U";`,
		badString: `@import "U\n";`,
	}),

	sheetsTest("css-tokenizer-not-urls", {
		string: `#e::after{content:"url(U)"}`,
		comment: `/* url(U) */ #e{color:red}`,
		importComment: `/* @import "U"; */ #e{color:red}`,
		namespace: `@namespace svg url(U);@namespace url("U");#e{color:red}`,
		// a rule that ends without a ";" takes no URL of the next one with it
		namespaceUnended: `@namespace svg url(/ns) p{color:red} #e{background:url(U)}`,
		namespaceInRule: `p{@namespace x} #e{background:url(U)}`,
		fragment: `#e{fill:url( #x );mask-image:u${BACKSLASH}72l( #x )}`,
		dimension: `#e{background:1url(U);color:red}`,
		hash: `p{color:#url(b ") " )} #e{background:url(U)}`,
		dashed: `#e{background:-url(U);color:red}`,
		space: `#e{background:url(U b);color:red}`,
		quoteInside: `#e{background:url(U"b);color:red}`,
		parenInside: `#e{background:url(U(b);color:red}`,
		badThenGood: `#e{background:url(U?1 b);background:url(U?2)}`,
		badEscapedParen: `#e{background:url(U?1 b${BACKSLASH});});background:url(U?2)}`,
	}),

	sheetsTest(
		"css-tokenizer-escapes",
		{
			name: `#e{background:u${BACKSLASH}72l(U)}`,
			nameQuoted: `#e{background:${BACKSLASH}55 rl("U")}`,
			paren: `#e{background:url(U?${BACKSLASH})b)}`,
			hex: `#e{background:url(U?${BACKSLASH}000041b)}`,
			continued: `#e{background:url("U?a${BACKSLASH}\nb")}`,
			quote: `#e{background:url("data:image/svg+xml,<svg xmlns=${BACKSLASH}"a${BACKSLASH}'/>")}`,
			quoteInString: `#e::before{content:"${BACKSLASH}"} url(x) {"}#e{background:url(U)}`,
		},
		["hex", "continued", "quote"]
	),

	sheetsTest("css-tokenizer-image-set", {
		string: `#e{background:image-set("U" 1x)}`,
		prefixed: `#e{background:-webkit-image-set('U' 1x)}`,
		uppercase: `#e{background:IMAGE-SET("U" 1x)}`,
		type: `#e{background:image-set("U" type("image/png") 1x)}`,
		mixed: `#e{background:image-set(url("U?1") 1x, "U?2" 9x)}`,
		custom: `#e{--i:image-set("U" 1x);background:var(--i)}`,
		after: `#e{background:image-set("U" 1x);quotes:"a" "b"}`,
	}),

	// Each of these ends its sheet before the thing it is in the middle of
	sheetsTest("css-tokenizer-end-of-input", {
		importString: `@import "U`,
		importUnquoted: `@import url(U`,
		importQuotedUrl: `@import url("U"`,
		url: `#e{background:url(U`,
		quotedUrl: `#e{background:url("U`,
		comment: `#e{background:url(U)} /* url(x)`,
		string: `#e{background:url(U);content:"url(x)`,
		newlineInUrlString: `#e{background:url("U\n")} #e{color:red}`,
		newlineInString: `#e{content:"a\n;} #e{background:url(U)}`,
	}),

	serverTest({
		name: "css-tokenizer-values",
		start: async (server) => {
			server.on("request", (req, res) => {
				if (req.url !== "/") {
					res.writeHead(200, { "Content-Type": "text/plain" });
					res.end();

					return;
				}
				res.writeHead(200, { "Content-Type": "text/html" });
				res.end(
					String.raw`<!doctype html><b id="b">x</b><script>
runTest(async () => {
	const b = document.getElementById("b");
	const at = (n) => location.origin + "/" + n;
	const look = (n) => assertConsistent(n, [b.getAttribute("style"), b.style.cssText, b.outerHTML]);
	b.style.background = "u\\72l(" + at("escaped") + ")"; look("escaped name");
	b.style.backgroundImage = 'image-set("' + at("set") + '" 1x)'; look("image-set");
	b.style.setProperty("--s", '"url(x)"'); look("string");
	assertConsistent("getPropertyValue", b.style.getPropertyValue("--s"));
	b.style.cssText = "--c: a/* url(x) */; background: url(" + at("paren") + "?\\))"; look("cssText");
	b.setAttribute("style", 'background: url("' + at("attr") + '" ), URL( ' + at("attr2") + ")"); look("attribute");
	b.style.cssText = "clip-path: path('M0 0L1 1')"; look("path");
	await new Promise((r) => setTimeout(r, 300));
	assertConsistent("loads", performance.getEntriesByType("resource").map((e) => e.name).filter((n) => !n.endsWith("/scramjet.js")).sort());
}, true);
</script>`
				);
			});
		},
	}),

	directTest({
		name: "css-tokenizer-escaping",
		fn: ({ assertEqual }) => {
			const { context, meta } = createRewriteContext();
			const proxied = (url: string) => rewriteUrl(url, context, meta);
			const parens = proxied("/a(b)'c").replace(/[()']/g, "\\$&");
			for (const [css, expected] of [
				// what the URL is, and not how it is spelled, is what is rewritten
				["a{b:url(/a\\(b\\)\\'c)}", `a{b:url(${parens})}`],
				[`a{b:url("/a\\22 b")}`, `a{b:url("${proxied('/a"b')}")}`],
				[`a{b:url("data:x,\\a y")}`, `a{b:url("${proxied("data:x,")}\\a y")}`],
				[`\0a{b:url("r")}`, `\0a{b:url("${proxied("r")}")}`],
				// a string is a URL by where it is, not by what is in it
				[`a{b:url("r")}`, `a{b:url("${proxied("r")}")}`],
				[
					`a{b:url('/a(b)\\'c')}`,
					`a{b:url('${parens.replace(/\\([()])/g, "$1")}')}`,
				],
			]) {
				assertEqual(rewriteCss(css, context, meta), expected, css);
			}
		},
	}),
];
