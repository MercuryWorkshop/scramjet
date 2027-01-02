import { serverTest } from "../testcommon.ts";

// A page that isn't UTF-8 is still in its own encoding when it gets to the
// browser: `characterSet` says so, and its forms are sent in it.

const encodings: Record<string, number[]> = {
	// 表, whose second byte is a backslash
	shift_jis: [0x95, 0x5c],
	"euc-jp": [0xb5, 0xfe],
	gbk: [0xbe, 0xa9],
	// four bytes, two of them digits
	gb18030: [0x81, 0x39, 0xee, 0x39],
	"euc-kr": [0xbc, 0xad],
	big5: [0xa8, 0xca],
	"windows-1251": [0xdf],
	"windows-1252": [0xe9],
	"iso-8859-2": [0xb1],
	"utf-8": [0xe4, 0xba, 0xac],
};

// @ stands for the character, and ! for a byte that isn't one
const html = `<title>@ &hearts;</title><!--@!--><meta name="description" content="@&hearts;">
<style>#text::before { content: "@"; background: url(/none) }</style>
<p id="text" title="@ &hearts; &amp;hearts;">a@b &hearts; &#x1f600; !</p>
<a id="link" href="/x" title="@&hearts;" @="@">@</a><svg><script>const inSvg = "@" + location.search;</script><title><![CDATA[@ < &]]></title></svg>
<form id="get" action="/echo?old=1" target="answer"><input name="q" value="@&hearts;"><input name="$" value="+ &amp;"></form>
<form id="post" action="/echo" method="post" target="answer"><input name="q" value="@&hearts;"></form>
<iframe name="answer"></iframe>
<script>const inScript = "@!" + location.search; // !</script>
<script>
runTest(async () => {
	const el = (id) => document.getElementById(id);
	assertConsistent("characterSet", document.characterSet + document.charset + document.inputEncoding);
	assertConsistent("title", document.title + document.querySelector("svg title").textContent);
	assertConsistent("text", el("text").outerHTML + getComputedStyle(el("text"), "::before").content);
	assertConsistent("link", el("link").title + el("link").getAttributeNames());
	assertConsistent("script", inScript + inSvg);
	const submit = (id) => new Promise((resolve) => {
		addEventListener("message", (e) => resolve(e.data), { once: true });
		el(id).submit();
	});
	assertConsistent("GET", await submit("get"));
	assertConsistent("POST", await submit("post"));
}, true);
</script>`;

export default Object.entries(encodings).map(([encoding, character]) =>
	serverTest({
		name: `page-encoding-${encoding}`,
		start: async (server) => {
			const page = Buffer.concat(
				[...html].map((c) => {
					if (c === "@") return Buffer.from(character);
					if (c === "!" && encoding !== "utf-8") return Buffer.from([0xff]);

					return Buffer.from(c);
				})
			);
			server.on("request", (req, res) => {
				let body = "";
				req.setEncoding("latin1").on("data", (chunk) => (body += chunk));
				req.on("end", () => {
					const isEcho = req.url!.startsWith("/echo");
					res.writeHead(200, {
						"Content-Type": `text/html; charset=${isEcho ? "utf-8" : encoding}`,
					});
					res.end(
						isEcho
							? `<script>parent.postMessage("${req.url} ${body}", "*")</script>`
							: page
					);
				});
			});
		},
	})
);
