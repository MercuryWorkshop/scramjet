import { serverTest } from "../testcommon.ts";

// A frame sent with Document-Isolation-Policy is put in an agent cluster of
// its own, so it can't script its same-origin parent, nor the parent it.
// Like COOP and COEP the proxy strips it: under it, scramjet's client can't
// reach into the frame either, and the frame's rewritten scripts fail.
export default [
	serverTest({
		name: "document-isolation-policy-stripped",
		scramjetOnly: true,
		autoPass: true,
		js: `
			const frame = document.createElement("iframe");
			frame.src = "/isolated";
			await new Promise((resolve) => {
				frame.onload = resolve;
				document.body.appendChild(frame);
			});
			assert(frame.contentDocument !== null, "the frame should be reachable");
			assertEqual(frame.contentDocument.title, "reached", "the frame should reach its parent");
		`,
		start: async (server) => {
			server.on("request", (req, res) => {
				if (req.url !== "/isolated") return;
				res.writeHead(200, {
					"Content-Type": "text/html",
					"Document-Isolation-Policy": "isolate-and-credentialless",
				});
				res.end(
					"<!DOCTYPE html><script>try { parent.document.title; document.title = 'reached'; } catch { document.title = 'blocked'; }</script>"
				);
			});
		},
	}),
];
