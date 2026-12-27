import { basicTest, serverTest } from "../../testcommon.ts";

// every one of these goes to another page on the same server
const navigations: Record<string, string> = {
	relative: `location = "ok";`,
	"root-relative": `location = "/ok";`,
	absolute: `location = "http://" + window.location.host + "/ok";`,
	"protocol-relative": `location = "//" + window.location.host + "/ok";`,
	query: `location = "?ok";`,
	"url-object": `location = new URL("/ok", window.location.href);`,
	strict: `"use strict"; location = "/ok";`,
	function: `(function () { location = "/ok"; })();`,
	"strict-function": `(() => { "use strict"; location = "/ok"; })();`,
	eval: `eval('location = "/ok"');`,
	var: `var location = "/ok";`,
	chained: `const x = (location = "/ok"); if (x !== "/ok") fail(String(x));`,
	"object-pattern": `({ location } = { location: "/ok" });`,
	"object-pattern-key": `({ x: location } = { x: "/ok" });`,
	"array-pattern": `[location] = ["/ok"];`,
	"for-of": `for (location of ["/ok"]) {}`,
	"javascript-url": `location = "javascript:void (location = '/ok')";`,
};

export default [
	...Object.entries(navigations).map(([name, js]) =>
		serverTest({
			name: `location-assignment-${name}`,
			async start(server) {
				// a frame that has left the proxy gets there too, but without
				// what the page before it stored
				const landed = `sessionStorage.started ? pass() : fail("left the proxy")`;
				server.on("request", (req, res) => {
					const script =
						req.url === "/"
							? `sessionStorage.started = 1;</script><script>${js}`
							: landed;
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(`<!doctype html><script>${script}</script>`);
				});
			},
		})
	),
	basicTest({
		name: "location-assignment-stays-on-page",
		js: `
			const x = (location = "#a");
			assertEqual(x, "#a", "the value of the assignment");
			assertEqual(location.hash, "#a", "a fragment");
			const url = new URL("#b", location.href);
			assertEqual((location = url), url, "the value is not converted");
			assertEqual(location.hash, "#b", "a URL object");

			location = "javascript:void (window.ran = 1)";
			await new Promise((r) => setTimeout(r, 200));
			assertEqual(window.ran, 1, "a javascript: URL");

			location = "mailto:nobody@example.com";
			await new Promise((r) => setTimeout(r, 500));
			assertEqual(location.hash, "#b", "a mailto: URL");
		`,
	}),
	basicTest({
		name: "location-assignment-local",
		js: `
			const real = window.location;
			const here = real.href;
			{
				let location = 1;
				const x = (location = "/away");
				assertEqual(location, "/away", "let");
				assertEqual(x, "/away", "the value of the assignment");
			}
			assertEqual((function () { var location; location = "/away"; return location; })(), "/away", "var");
			assertEqual(((location) => { location = "/away"; return location; })(1), "/away", "parameter");
			// a local that holds the location is still a local
			assertEqual(((location) => { location = "/away"; return location; })(real), "/away", "holding the location");
			await new Promise((r) => setTimeout(r, 500));
			assertEqual(real.href, here, "nothing navigated");
		`,
	}),
];
