import type { Server } from "http";
import { serverTest } from "../testcommon.ts";

/* eslint-disable quotes -- browser snippets are clearer as template literals */

// GET /<status>?<name>=<value>… answers with that status, those headers in that
// order, a cookie and a page of its own
async function start(server: Server) {
	server.on("request", (req, res) => {
		const { pathname, searchParams } = new URL(req.url!, "http://x");
		const status = Number(pathname.slice(1, 4));
		if (pathname === "/there") res.end("there");
		else if (status) {
			res.writeHead(status, [
				...["content-type", "text/html", "set-cookie", `s${status}=1`],
				...[...searchParams].flat(),
			]);
			res.end(
				status === 304
					? undefined
					: `<a href="/link">own page</a><script>window.ran = document.links[0].href</script>`
			);
		}
	});
}

const get = `
	const get = async (path) => {
		try {
			const res = await fetch(path);
			const text = await res.text();
			return [res.status, res.redirected, text.includes("own page") ? "own page" : text].join();
		} catch (e) { return e.name; }
	};
`;

export default [
	// https://fetch.spec.whatwg.org/#concept-http-fetch - a redirect is one of five
	// statuses with a Location. Chromium takes an empty one for none
	serverTest({
		name: "redirects-need-a-status-and-a-location",
		autoPass: true,
		js: `
			${get}
			for (const status of [301, 302, 303, 307, 308]) {
				assertEqual(await get("/" + status + "?location=/there"), "200,true,there", status + " with a Location");
				assertEqual(await get("/" + status), status + ",false,own page", status + " without");
				assertEqual(await get("/" + status + "?location="), status + ",false,own page", status + " with an empty one");
			}
			for (const status of [300, 305]) {
				assertEqual(await get("/" + status + "?location=/there"), status + ",false,own page", status + " with a Location");
				assertEqual(await get("/" + status), status + ",false,own page", status + " without");
			}
			assertEqual((await fetch("/302?location=")).headers.get("location"), "", "the page reads it as sent");
			for (const status of [300, 302, 305])
				assert(document.cookie.includes("s" + status + "=1"), "the cookie of " + status);
		`,
		start,
	}),

	serverTest({
		name: "redirects-with-a-bad-location-fail",
		autoPass: true,
		js: `
			${get}
			assertEqual(await get("/302?location=http://["), "TypeError", "no URL");
			assertEqual(await get("/302?location=/there&location=/there"), "200,true,there", "the same twice");
		`,
		start,
	}),

	serverTest({
		name: "redirects-302-page-without-location-opens",
		autoPass: true,
		js: `
			const frame = document.createElement("iframe");
			frame.src = "/302";
			document.body.append(frame);
			await new Promise((resolve) => (frame.onload = resolve));
			assertEqual(frame.contentDocument?.body.innerText, "own page", "its page");
			assertEqual(frame.contentWindow.ran, location.origin + "/link", "and its script");
		`,
		start,
	}),

	// Expected to fail under the harness: libcurl.js makes a `Response` with a
	// body for a 304, which throws, and the request never ends. Passes over epoxy
	serverTest({
		name: "redirects-304-is-not-one",
		autoPass: true,
		js: `
			${get}
			assertEqual(await get("/304"), "304,false,", "without a Location");
			assertEqual(await get("/304?location=/there"), "304,false,", "with one");
		`,
		start,
	}),
];
