import { serverTest } from "../testcommon.ts";

const pages: Record<string, string> = {
	"/": `<html><head><script>
		const loaded = (target) => new Promise((resolve) => target.addEventListener("load", resolve, { once: true }));
		const text = (frame) => frame.document.body.innerText.trim();
		runTest(async () => {
			await loaded(window);
			const frame = document.querySelector("frame[name=right]");
			assertEqual(text(frames[1]), "\\u65e5\\u672c\\u8a9e", "a frame's text");
			assertEqual(frames.right.document.images[0].naturalWidth, 1, "its picture");
			assertEqual(frames.right.location.pathname, "/dir/page", "its address");
			assertEqual(frames.right.document.characterSet, "Shift_JIS", "the encoding of the frameset");

			let next = loaded(frame);
			frames.left.document.links[0].click();
			await next;
			assertEqual(text(frames.right), "next", "a link from the other frame");

			next = loaded(frame);
			frames.right.document.forms[0].submit();
			await next;
			assertEqual(text(frames.right), "POST a=1", "a form in the frame");
		}, true);
	</script></head><frameset cols="50%,50%">
		<frame name="left" src="/menu"><frame name="right" src="/dir/page">
	</frameset></html>`,
	"/menu": `<a href="/next" target="right">next</a>`,
	"/next": `next<form method="post" action="/form"><input type="hidden" name="a" value="1"></form>`,
};

const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64"
);

export default [
	serverTest({
		name: "frames-are-documents",
		async start(server) {
			server.on("request", async (req, res) => {
				res.setHeader("content-type", "text/html; charset=utf-8");
				if (req.url === "/dir/picture.png") {
					res.setHeader("content-type", "image/png");
					res.end(png);
				} else if (req.url === "/") {
					res.setHeader("content-type", "text/html; charset=shift_jis");
					res.end(pages["/"]);
				} else if (req.url === "/dir/page") {
					res.setHeader("content-type", "text/html");
					res.end(
						Buffer.concat([
							Buffer.from("93fa967b8cea", "hex"),
							Buffer.from(`<img src="picture.png">`),
						])
					);
				} else if (req.url === "/form") {
					let body = "";
					for await (const chunk of req) body += chunk;
					res.end(`${req.method} ${body}`);
				} else {
					res.end(pages[req.url!] ?? "");
				}
			});
		},
	}),
];
