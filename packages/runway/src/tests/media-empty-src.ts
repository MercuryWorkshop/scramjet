import { serverTest } from "../testcommon.ts";

// An empty src on a media element or a <source> fails resource selection
// without a fetch, natively. Rewritten to a proxy URL, it resolved to the
// page's own URL, and the element loaded the document as media.
export default [
	serverTest({
		// one server serves both harnesses; this checks what scramjet requests
		scramjetOnly: true,
		name: "media-empty-src-fetches-nothing",
		start: async (server, _port, { pass, fail }) => {
			let documents = 0;
			server.on("request", (req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				if (path === "/") {
					documents++;
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(`<!doctype html>
<video id="v" src=""></video>
<audio id="a" src=""></audio>
<video><source id="s" src=""></video>
<script>
	const waits = ["v", "a", "s"].map(
		(id) =>
			new Promise((resolve) =>
				document.getElementById(id).addEventListener("error", resolve)
			)
	);
	Promise.all(waits).then(() => fetch("/done"));
</script>`);
				} else if (path === "/done") {
					res.writeHead(204);
					res.end();
					if (documents === 1) pass("no element fetched the page");
					else fail("the page was requested " + documents + " times");
				} else {
					res.writeHead(404);
					res.end();
				}
			});
		},
	}),
];
