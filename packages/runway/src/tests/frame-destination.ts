import { serverTest } from "../testcommon.ts";

const PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const SHIFT_JIS_TEXT = Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]); // 日本語

const pageScript = `
runTest(async () => {
	const result = await new Promise((resolve) => {
		const timer = setTimeout(() => resolve({ timeout: true }), 8000);
		addEventListener("message", (event) => {
			if (event.data && event.data.frameCheck) {
				clearTimeout(timer);
				resolve(event.data.frameCheck);
			}
		});
	});
	assert(!result.timeout, "the frame did not report back");
	assertEqual(
		result.charset.toUpperCase(),
		"UTF-8",
		"frame HTML was not decoded as UTF-8"
	);
	assertEqual(result.text, "日本語", "frame text was not decoded correctly");
	assert(result.portrait > 0, "frame image did not load");
	assert(
		result.background !== "none",
		"frame background attribute was not rewritten: " + result.background
	);
	const hits = await (await fetch("/hits")).json();
	assert(hits.background >= 1, "background image was not requested from the target");
	assert(hits.portrait >= 1, "image was not requested from the target");
}, true);
`;

const contentScript = `
addEventListener("load", () => setTimeout(() => {
	const portrait = document.getElementById("portrait");
	parent.parent.postMessage({
		frameCheck: {
			charset: document.characterSet,
			text: document.getElementById("text").textContent,
			background: getComputedStyle(document.body).backgroundImage,
			portrait: portrait ? portrait.naturalWidth : 0,
		},
	}, "*");
}, 1000));
`;

export default [
	serverTest({
		name: "frame-destination-charset-and-background",
		scramjetOnly: true,
		async start(server) {
			const hits = { background: 0, portrait: 0 };
			server.on("request", (req, res) => {
				const url = req.url ?? "/";
				if (url === "/") {
					res.writeHead(200, {
						"Content-Type": "text/html; charset=utf-8",
						"Cache-Control": "no-store",
					});
					res.end(
						`<!doctype html><body><iframe src="/frameset"></iframe><script>${pageScript}</script></body>`
					);
					return;
				}
				if (url === "/frameset") {
					res.writeHead(200, {
						"Content-Type": "text/html; charset=utf-8",
						"Cache-Control": "no-store",
					});
					res.end(
						`<!doctype html><frameset rows="100%"><frame name="content" src="/content.html"></frameset>`
					);
					return;
				}
				if (url === "/content.html") {
					res.writeHead(200, {
						"Content-Type": "text/html; charset=shift_jis",
						"Cache-Control": "no-store",
					});
					res.end(
						Buffer.concat([
							Buffer.from(
								`<!doctype html><html><head><meta charset="shift_jis"></head><body background="/background.png"><span id="text">`
							),
							SHIFT_JIS_TEXT,
							Buffer.from(
								`</span><img id="portrait" src="/portrait.png"><script>${contentScript}</script></body></html>`
							),
						]),
					);
					return;
				}
				if (url === "/background.png" || url === "/portrait.png") {
					if (url === "/background.png") hits.background++;
					else hits.portrait++;
					res.writeHead(200, {
						"Content-Type": "image/png",
						"Cache-Control": "no-store",
					});
					res.end(Buffer.from(PNG, "base64"));
					return;
				}
				if (url === "/hits") {
					res.writeHead(200, {
						"Content-Type": "application/json",
						"Cache-Control": "no-store",
					});
					res.end(JSON.stringify(hits));
					return;
				}
				res.writeHead(404);
				res.end();
			});
		},
	}),
];
