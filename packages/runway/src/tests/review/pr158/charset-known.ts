import { serverTest } from "../../../testcommon.ts";

// KNOWN FAILURE, pre-existing (base e4f9b396 fails the same): a charset
// <meta> that starts before byte 1024 and ends after it is missed even when
// the document arrives whole. Kept opt-in so it is seen, not fixed here.
//
// Each test serves one document to an iframe, in chunks it picks, and the
// parent compares with bare Chrome: which resources the server saw, how
// images fared, the document's mode and element tree, and a probe-specific
// value.
//
// Resource URLs in the documents are written `@name`, which the server
// expands to a root-relative `/d/<nonce>/r/name`: if one reaches the browser
// unrewritten it resolves against the proxy's origin and never gets here.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
	"base64"
);

type Probe = {
	name: string;
	// the document's chunks; `@` is expanded in each
	chunks: (string | Buffer)[];
	contentType?: string;
	// evaluated in the parent with `d` (the document) and `w` (its window),
	// awaited; the result is compared with bare Chrome
	extra?: string;
	files?: Record<string, string>;
	// values not compared: a difference from Chrome that predates streaming
	skip?: string[];
};

const parent = (extra: string, skip: string[]) => `<!doctype html><body><script>
const skip = ${JSON.stringify(skip)};
const check = (label, value) => { if (!skip.includes(label)) assertConsistent(label, value); };
function tree(n) {
	let out = "";
	for (const c of n.childNodes) {
		if (c.nodeType === 1) {
			out += "<" + String(c.namespaceURI).slice(-4) + ":" + c.localName + ">" + tree(c);
			if (c.localName === "template" && c.content) out += "[" + tree(c.content) + "]";
			out += "</>";
		} else if (c.nodeType === 3) {
			const t = c.data.trim();
			if (t) out += JSON.stringify(t.slice(0, 60));
		} else if (c.nodeType === 8) out += "#c";
	}
	return out;
}
runTest(async () => {
	const n = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
	const f = document.createElement("iframe");
	f.name = "probe";
	f.src = "/d/" + n + "/doc";
	document.body.appendChild(f);
	await new Promise((r) => (f.onload = r));
	await new Promise((r) => setTimeout(r, 1200));
	const d = f.contentDocument, w = f.contentWindow;
	const norm = (v) => String(v).split("/d/" + n + "/r/").join("@").split(location.host).join("HOST");
	const result = await (async () => { ${extra} })();
	await new Promise((r) => setTimeout(r, 800));
	check("extra", norm(JSON.stringify(result === undefined ? null : result)));
	check("mode", d.compatMode);
	check("tree", norm(tree(d)));
	check("images", norm([...d.images].map((i) => i.getAttribute("src") + ":" + (i.complete && i.naturalWidth > 0)).join(" ")));
	check("requests", await (await fetch("/seen/" + n)).text());
}, true);
</script>`;

const probe = (p: Probe) =>
	serverTest({
		name: "pr158-known-" + p.name,
		start: async (server) => {
			const seen = new Map<string, Set<string>>();
			server.on("request", async (req, res) => {
				const url = req.url!.split("?")[0];
				let m;
				if (url === "/") {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(parent(p.extra ?? "", p.skip ?? []));
				} else if ((m = url.match(/^\/seen\/(\w+)$/))) {
					res.writeHead(200, { "Content-Type": "text/plain" });
					res.end([...(seen.get(m[1]) ?? [])].sort().join(" "));
				} else if ((m = url.match(/^\/d\/(\w+)\/doc$/))) {
					res.writeHead(200, { "Content-Type": p.contentType ?? "text/html" });
					const at = `/d/${m[1]}/r/`;
					for (const c of p.chunks) {
						res.write(
							typeof c === "string"
								? c.replaceAll("@", at)
								: Buffer.from(
										c.toString("latin1").replaceAll("@", at),
										"latin1"
									)
						);
						await new Promise((r) => setTimeout(r, 40));
					}
					res.end();
				} else if ((m = url.match(/^\/d\/(\w+)\/r\/(.*)$/))) {
					if (!seen.has(m[1])) seen.set(m[1], new Set());
					seen.get(m[1])!.add(m[2]);
					const name = m[2];
					if (p.files && name in p.files) {
						res.writeHead(200, {
							"Content-Type": name.endsWith(".css")
								? "text/css"
								: name.endsWith(".html")
									? "text/html"
									: "text/javascript",
						});
						res.end(p.files[name].replaceAll("@", `/d/${m[1]}/r/`));
					} else if (name.endsWith(".css")) {
						res.writeHead(200, { "Content-Type": "text/css" });
						res.end("");
					} else if (name.endsWith(".js")) {
						res.writeHead(200, { "Content-Type": "text/javascript" });
						res.end("");
					} else if (
						name.endsWith(".html") ||
						req.method === "POST" ||
						name === "x"
					) {
						res.writeHead(200, { "Content-Type": "text/html" });
						res.end("<p>ok");
					} else {
						res.writeHead(200, { "Content-Type": "image/png" });
						res.end(PNG);
					}
				} else {
					res.writeHead(404);
					res.end();
				}
			});
		},
	});

const pad = (n: number) => " ".repeat(n);

export default [
	probe({
		name: "charset-split-1024",
		chunks: [
			Buffer.from(
				pad(1000) + `<meta charset="windows-1252">`,
				"latin1"
			).subarray(0, 1024),
			Buffer.from(`52"><img src="@caf\xe9.png">`, "latin1"),
		],
		extra: `return d.characterSet`,
	}),
	probe({
		name: "charset-whole",
		chunks: [
			Buffer.from(
				pad(1000) + `<meta charset="windows-1252"><img src="@caf\xe9.png">`,
				"latin1"
			),
		],
		extra: `return d.characterSet`,
	}),
];
