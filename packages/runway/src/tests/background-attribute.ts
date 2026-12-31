import { serverTest } from "../testcommon.ts";

// `background` on a body and on the parts of a table is fetched by the browser.
// The server notes the referrer of each image: the page, if it was asked for
// through the proxy, and the proxy's origin if the browser asked for it itself.

const page = (name: string, js: string) =>
	serverTest({
		name: `background-attribute-${name}`,
		start: async (server) => {
			const referrers: Record<string, string | undefined> = {};
			server.on("request", (req, res) => {
				const url = req.url ?? "/";
				res.setHeader("Cache-Control", "no-store");
				if (url === "/") {
					res.setHeader("Content-Type", "text/html; charset=utf-8");
					res.end(`<!doctype html><body><script>
const LOAD = Math.random().toString(36).slice(2);
const image = (name) => "/image/" + LOAD + "/" + name;
const check = (label, got, expected) => {
	// these two differ with every page load
	assertConsistent(label, String(got).replaceAll(LOAD, "LOAD").replaceAll(location.origin, "ORIGIN"));
	assertEqual(got, expected, label);
};
const checkFetched = async (name) => {
	let referrer = "nobody asked";
	for (let i = 0; i < 40 && referrer === "nobody asked"; i++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		referrer = await (await fetch("/referrer" + image(name))).text();
	}
	check("who asked for " + name, referrer, location.origin + "/");
};
runTest(async () => {
${js}
}, true);
</script>`);
				} else if (url.startsWith("/referrer/")) {
					const image = url.slice("/referrer".length);
					res.end(image in referrers ? `${referrers[image]}` : "nobody asked");
				} else {
					referrers[url] = req.headers.referer;
					res.setHeader("Content-Type", "image/svg+xml");
					res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
				}
			});
		},
	});

export default [
	page(
		"table",
		`for (const [kind, base] of [["absolute", location.origin], ["relative", ""]]) {
	const at = document.createElement("div");
	document.body.append(at);
	const tags = ["table", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td"];
	const bg = (tag) => tag + ' background="' + base + image(kind + "-markup-" + tag) + '"';
	at.innerHTML = "<" + bg("table") + "><" + bg("colgroup") + "><" + bg("col") + "></colgroup><" +
		bg("thead") + "><tr><td>x</td></tr></thead><" + bg("tbody") + "><" + bg("tr") + "><" + bg("th") + ">x</th><" +
		bg("td") + ">x</td></tr></tbody><" + bg("tfoot") + "><tr><td>x</td></tr></tfoot></table>";
	for (const tag of tags) await checkFetched(kind + "-markup-" + tag);
	for (const tag of tags) {
		const url = base + image(kind + "-script-" + tag);
		at.querySelector(tag).setAttribute("background", url);
		check(kind + " " + tag + " reads back", at.querySelector(tag).getAttribute("background"), url);
		await checkFetched(kind + "-script-" + tag);
	}
}`
	),
	page(
		"body",
		`const { body } = document;
body.background = image("property");
await checkFetched("property");
check("property", body.background, image("property"));
check("attribute", body.getAttribute("background"), image("property"));
check("selector", document.querySelector('[background^="/image/"]') === body, true);
body.setAttribute("background", location.origin + image("attribute"));
await checkFetched("attribute");
check("absolute property", body.background, location.origin + image("attribute"));
body.removeAttribute("background");
check("removed", body.background, "");`
	),
];
