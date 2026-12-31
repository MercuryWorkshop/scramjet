import { serverTest } from "../testcommon.ts";

// Attributes that fetch nothing when they are empty, and those that mean the
// page itself. Each page load gets a base URL of its own, which is what an
// empty URL resolves to, and asks the server how often that was requested - so
// each harness is judged on its own requests, and `assertConsistent` compares.

const page = (name: string, js: string) =>
	serverTest({
		name: `empty-url-${name}`,
		start: async (server) => {
			let loads = 0;
			const hits: Record<string, number> = {};
			server.on("request", (req, res) => {
				const url = req.url ?? "/";
				res.setHeader("Cache-Control", "no-store");
				res.setHeader("Content-Type", "text/html; charset=utf-8");
				if (url === "/") {
					const base = `/base/${++loads}/`;
					hits[base] = 0;
					res.end(`<!doctype html><base href="${base}"><body><script>
const BASE = location.origin + "${base}";
const events = [];
const watch = (element) => {
	element.onload = () => events.push("load");
	element.onerror = () => events.push("error");
	return element;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = async (count) => {
	for (let i = 0; i < 40 && events.length < count; i++) await sleep(50);
	await sleep(400);
	return events.join();
};
const hits = async () => Number(await (await fetch("/count?${base}")).text());
const check = (label, got, expected) => {
	// these two differ with every page load
	const value = String(got).replaceAll(BASE, "BASE").replaceAll(location.href, "PAGE");
	// the harness keeps one value per label
	assertConsistent(label, value);
	assertEqual(got, expected, label);
};
runTest(async () => {
${js}
}, true);
</script>`);
				} else if (url.startsWith("/count?")) {
					res.end(String(hits[url.slice("/count?".length)]));
				} else {
					if (hits[url.split("?")[0]] !== undefined) hits[url.split("?")[0]]++;
					res.end("the page itself");
				}
			});
		},
	});

/**
 * `element` written with a blank `attribute`, through `setAttribute` and
 * through the property.
 */
const blank = (
	name: string,
	make: string,
	attribute: string,
	event: string,
	{ blanks = ["", " ", "\t\n\f "], parent = "e", property = attribute } = {}
) =>
	page(
		name,
		`const blanks = ${JSON.stringify(blanks)};
let made = 0;
const add = (set) => {
	const e = ${make};
	watch(e);
	set(e);
	document.body.append(${parent});
	made++;
	return e;
};
for (const value of blanks) {
	const of = " of " + JSON.stringify(value);
	const a = add((e) => e.setAttribute(${JSON.stringify(attribute)}, value));
	check("attribute" + of, a.getAttribute(${JSON.stringify(attribute)}), value);
${
	property
		? `	const b = add((e) => { e[${JSON.stringify(property)}] = value });
	check("property's attribute" + of, b.getAttribute(${JSON.stringify(attribute)}), value);
	check("property" + of, b[${JSON.stringify(property)}], BASE);
	check("markup" + of, b.outerHTML.includes(${JSON.stringify(attribute)} + '="' + value + '"'), true);`
		: ""
}
}
const expected = Array(${event ? "made" : "0"}).fill(${JSON.stringify(event)}).join();
check("events", await settled(${event ? "made" : "0"}), expected);
check("requests", await hits(), 0);`
	);

const create = (tag: string, set = "") =>
	`(() => { const e = document.createElement("${tag}"); ${set}; return e })()`;
const link = (rel: string) =>
	create("link", `e.rel = "${rel}"; e.as = "script"`);
const svg = (tag: string) =>
	`document.createElementNS("http://www.w3.org/2000/svg", "${tag}")`;
const inSvg = `(() => { const s = ${svg("svg")}; s.append(e); return s })()`;
const inVideo = `(() => { const v = document.createElement("video"); v.append(e); return v })()`;

export default [
	blank("script", create("script"), "src", "error"),
	blank("script-module", create("script", `e.type = "module"`), "src", "error"),
	blank("script-svg", svg("script"), "href", "error", {
		parent: inSvg,
		property: "",
	}),
	blank("link-stylesheet", link("stylesheet"), "href", ""),
	blank("link-preload", link("preload"), "href", ""),
	blank("link-modulepreload", link("modulepreload"), "href", ""),
	blank("img", create("img"), "src", "error"),
	blank("input-image", create("input", `e.type = "image"`), "src", "error"),
	blank("svg-image", svg("image"), "href", "error", {
		parent: inSvg,
		property: "",
	}),
	blank("iframe", create("iframe"), "src", "load"),
	blank("embed", create("embed"), "src", ""),
	blank("object", create("object"), "data", ""),
	blank("background", create("table"), "background", "", { property: "" }),
	blank("poster", create("video"), "poster", ""),
	blank("video", create("video"), "src", "error", { blanks: [""] }),
	blank("audio", create("audio"), "src", "error", { blanks: [""] }),
	blank("source", create("source"), "src", "error", {
		blanks: [""],
		parent: inVideo,
	}),
	blank("track", create("track", "e.default = true"), "src", "error", {
		parent: inVideo,
	}),
	page(
		"markup",
		`const at = document.createElement("div");
document.body.append(at);
at.innerHTML = '<img src=""><img src=" "><input type=image src=""><iframe src=""></iframe><video src="" poster=""></video><audio src=""></audio><link rel=stylesheet href=""><embed src=""><object data=""></object><svg><image href=""></image></svg>';
await sleep(800);
check("requests", await hits(), 0);
check("frame", at.querySelector("iframe").contentWindow.location.href, "about:blank");
check("image", [at.querySelector("img").currentSrc, at.querySelector("img").complete].join(), ",true");
check("read back", at.querySelector("img").outerHTML, '<img src="">');`
	),
	page(
		"document-markup",
		`const frame = document.createElement("iframe");
frame.srcdoc = '<base href="' + BASE + '"><script>ev = []</' + 'script><script src="" onload="ev.push(1)" onerror="ev.push(0)"></' + 'script><script type=module src=" " onload="ev.push(1)" onerror="ev.push(0)"></' + 'script><link rel=stylesheet href="" onload="ev.push(1)"><img src="" onerror="ev.push(0)"><iframe src=""></iframe>';
document.body.append(frame);
await new Promise((resolve) => (frame.onload = resolve));
await sleep(500);
check("events", frame.contentWindow.ev.join(), "0,0,0");
check("requests", await hits(), 0);`
	),
	page(
		"replaces-an-earlier-one",
		`const img = watch(new Image());
img.src = "/other.png";
await settled(1);
img.src = "";
check("events", await settled(2), "error,error");
check("img", [img.getAttribute("src"), img.src === BASE, img.currentSrc].join(), ",true,");
const frame = watch(document.createElement("iframe"));
frame.src = "/other";
document.body.append(frame);
await settled(3);
frame.src = "";
await settled(4);
check("frame", [frame.contentWindow.location.href, frame.src === BASE].join(), "about:blank,true");
check("clone", frame.cloneNode().getAttribute("src"), "");
check("requests", await hits(), 0);`
	),
	page(
		"audio-constructor",
		`const audio = new Audio("");
audio.onerror = () => events.push("error");
check("events", await settled(1), "error");
check("read back", [audio.getAttribute("src"), audio.src === BASE, audio.currentSrc].join(), ",true,");
check("requests", await hits(), 0);`
	),
	page(
		// where a browser does fetch the page
		"media-space",
		`const v = document.createElement("video");
v.src = " ";
v.onerror = () => events.push("error");
check("events", await settled(1), "error");
check("requested", (await hits()) > 0, true);`
	),
	page(
		"means-the-page",
		`const at = document.createElement("div");
document.body.append(at);
at.innerHTML = '<a href="">a</a><map><area href=""></map><form action=""><button formaction=""></button></form><svg><use href=""></use></svg>';
const [a, area, form, button] = ["a", "area", "form", "button"].map((s) => at.querySelector(s));
check("a", a.href, BASE);
check("area", area.href, BASE);
check("form", form.action, location.href);
check("button", button.formAction, location.href);
await sleep(500);
check("use", (await hits()) > 0, true);
const before = await hits();
const go = async (act) => {
	const frame = document.createElement("iframe");
	frame.name = "target";
	document.body.append(frame);
	act();
	await new Promise((resolve) => (frame.onload = resolve));
	await sleep(300);
	const { href } = frame.contentWindow.location;
	frame.remove();
	return href;
};
a.target = "target";
check("following a", await go(() => a.click()), BASE);
check("one more request", (await hits()) - before, 1);`
	),
];
