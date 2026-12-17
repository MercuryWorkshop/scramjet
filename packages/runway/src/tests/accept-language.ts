import { serverTest } from "../testcommon.ts";

// The browser adds Accept-Language below the service worker, so the request
// the proxy sends on has to carry one of its own: the document and a fetch
// both reach the site with one, led by the page's first language
export default [
	serverTest({
		// one server serves both harnesses; this checks what scramjet sends.
		// Headless Chromium under Playwright sends no Accept-Language itself
		// unless given a locale, so the bare side has nothing to compare
		scramjetOnly: true,
		name: "accept-language-sent",
		start: async (server, _port, { pass, fail }) => {
			let documentLanguage: string | undefined;
			server.on("request", (req, res) => {
				const url = new URL(req.url ?? "/", "http://x");
				if (url.pathname === "/") {
					documentLanguage = req.headers["accept-language"];
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(`<!doctype html><script>
fetch("/probe?first=" + encodeURIComponent(navigator.languages[0]));
</script>`);
				} else if (url.pathname === "/probe") {
					res.writeHead(204);
					res.end();
					const first = url.searchParams.get("first") ?? "";
					const fetchLanguage = req.headers["accept-language"];
					if (!documentLanguage) fail("the document had no Accept-Language");
					else if (!fetchLanguage) fail("the fetch had no Accept-Language");
					else if (!fetchLanguage.startsWith(first))
						fail(`"${fetchLanguage}" doesn't lead with "${first}"`);
					else pass("both carry Accept-Language");
				} else {
					res.writeHead(404);
					res.end();
				}
			});
		},
	}),
];
