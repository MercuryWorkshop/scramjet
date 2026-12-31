import { serverTest } from "../testcommon.ts";

// A stylesheet is read by its byte order mark, then its header's charset, then
// its `@charset`, then its link's `charset`, then as the document or the sheet
// that loads it.
//
// Every sheet here has the same two bytes in it, which are テ in Shift_JIS and
// something else in any other encoding. The cases, each on a page in Shift_JIS
// and on one in UTF-8:
//   1. what a sheet says itself (`own`)
//   2. what its link says, in the page and from a script
//   3. sheets imported by a sheet or a <style> (`importing`)
//   4. the ways around a link: a redirect, a preload, a CSS module

const BYTES = Buffer.from([0x83, 0x65]);
type Sheet = { start?: string; charset?: string; type?: null };

const own: Record<string, Sheet> = {
	nothing: {},
	header: { charset: "windows-1252" },
	"header-unknown": { charset: "klingon" },
	"header-over-at": {
		start: `@charset "windows-1252";`,
		charset: "shift_jis",
	},
	"bom-over-header": { start: "\ufeff", charset: "windows-1252" },
	at: { start: `@charset "windows-1252";` },
	"at-utf-16": { start: `@charset "utf-16";` },
	"at-unknown": { start: `@charset "klingon";` },
	"at-single-quotes": { start: `@charset 'windows-1252';` },
	"no-type": { type: null },
	"no-type-at": { type: null, start: `@charset "windows-1252";` },
};
const importing: Record<string, Sheet> = {
	"by-header": {
		start: `@import "/s.css?imported-by-header";`,
		charset: "windows-1252",
	},
	"by-at": {
		start: `@charset "windows-1252"; @import url("/s.css?imported-by-at");`,
	},
	"by-nothing": { start: `@import url(/s.css?imported-by-nothing);` },
	"by-link": { start: `@import '/s.css?imported-by-link';` },
	"by-import": {
		start: `@import "/s.css?between";`,
		charset: "windows-1252",
	},
	between: { start: `@import "/s.css?imported-by-import";` },
	"at-itself": {
		start: `@import "/s.css?at";`,
		charset: "shift_jis",
	},
};
const sheets = { ...own, ...importing };

const link = (id: string, attributes = "") =>
	`<link rel="stylesheet" href="/s.css?${id}" ${attributes}>`;

/** `test` runs in the page, and then every sheet's text is compared. */
const page = (name: string, html: string, test = "") =>
	["shift_jis", "utf-8"].map((charset) =>
		serverTest({
			name: `sheet-encoding-${name}-${charset}`,
			start: async (server) => {
				// scramjet and the bare browser load the page at the same time
				const requests: Record<string, number> = {};
				let pages = 0;
				server.on("request", (req, res) => {
					const [path, id] = req.url!.split("?");
					if (path === "/") {
						res.writeHead(200, {
							"Content-Type": `text/html; charset=${charset}`,
						});
						res.end(
							`<!doctype html><body>${html}<script>
const add = (id, set) => new Promise((resolve, reject) => {
	const link = document.createElement("link");
	link.onload = resolve;
	link.onerror = () => reject(new Error(id + " failed"));
	set(link, "/s.css?" + id);
	document.head.append(link);
});
const all = (sheets) => [...sheets].flatMap((sheet) => [...sheet.cssRules])
	.flatMap((rule) => rule.styleSheet ? all([rule.styleSheet]) : [rule.cssText]);
runTest(async () => {
	if (document.readyState !== "complete")
		await new Promise((resolve) => { onload = resolve; });
	${test}
	assertConsistent("sheets", all(document.styleSheets).join("\\n"));
}, true);
</script>`.replaceAll("PAGE", String(++pages))
						);
					} else if (path === "/count") {
						res.end(String(requests[id]));
					} else if (path === "/redirect") {
						res.writeHead(302, { Location: `/s.css?${id}` }).end();
					} else if (path === "/s.css") {
						requests[id] = (requests[id] ?? 0) + 1;
						const sheet = sheets[id] ?? {};
						const type =
							"text/css" + (sheet.charset ? `; charset=${sheet.charset}` : "");
						res.writeHead(
							200,
							sheet.type === null ? {} : { "Content-Type": type }
						);
						res.end(
							Buffer.concat([
								Buffer.from(`${sheet.start ?? ""} .${id}::before { content: "`),
								BYTES,
								Buffer.from(`"; }`),
							])
						);
					} else {
						res.writeHead(404).end();
					}
				});
			},
		})
	);

export default [
	// 1. what a sheet says itself
	...page(
		"own",
		Object.keys(own)
			.map((id) => link(id))
			.join("")
	),
	// 2. what its link says
	...page(
		"link",
		link("nothing", `charset="windows-1252"`) +
			link("unknown", `charset="klingon"`) +
			link("header-over-at", `charset="windows-1252"`) +
			link("at", `charset="shift_jis"`) +
			link("no-type", `charset="windows-1252"`) +
			link("bom-over-header", `charset="windows-1252"`)
	),
	...page(
		"from-script",
		"",
		`await add("plain", (l, url) => { l.rel = "stylesheet"; l.href = url; });
	await add("rel-after", (l, url) => { l.href = url; l.rel = "stylesheet"; });
	await add("charset-before", (l, url) => { l.rel = "stylesheet"; l.charset = "windows-1252"; l.href = url; });
	await add("set-attribute", (l, url) => { l.rel = "stylesheet"; l.href = url; l.setAttribute("charset", "windows-1252"); });
	assertConsistent("href", document.querySelector("link").getAttribute("href"));`
	),
	// 3. sheets imported by a sheet or a <style>
	...page(
		"import",
		["by-header", "by-at", "by-nothing", "by-import", "at-itself"]
			.map((id) => link(id))
			.join("") +
			link("by-link", `charset="windows-1252"`) +
			`<style>@import "/s.css?style"; @import url("/s.css?style-url"); @import url(/s.css?header) screen;</style>`,
		`const shown = document.querySelector("style").textContent + document.styleSheets[6].cssRules[0].cssText;
	assertConsistent("parameter shown", /enc=/.test(decodeURIComponent(shown)));`
	),
	// 4. the ways around a link
	...page("redirect", `<link rel="stylesheet" href="/redirect?redirected">`),
	...page(
		"preload",
		`<link rel="preload" as="style" href="/s.css?preload-PAGE">` +
			link("preload-PAGE"),
		`assertConsistent("requests", await (await fetch("/count?preload-PAGE")).text());
	assertConsistent("text", document.styleSheets[0].cssRules[0].style.content);
	document.styleSheets[0].disabled = true;
	document.querySelectorAll("link").forEach((l) => l.remove());`
	),
	...page(
		"module",
		"",
		`for (const id of ["nothing", "header", "at"]) {
		const { default: sheet } = await import("/s.css?" + id, { with: { type: "css" } });
		assertConsistent(id, all([sheet]).join());
	}`
	),
];
