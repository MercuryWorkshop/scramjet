import { serverTest } from "../../testcommon.ts";

// A document is rewritten as it streams in and copied through as written
// wherever nothing changes, so wherever scramjet's parser reads markup
// differently from the browser's, a URL can reach the browser unrewritten.
// Each test serves one document to an iframe, in chunks it picks, and the
// parent compares with bare Chrome: which resources the server saw, how
// images fared, the document's mode and element tree, and a probe-specific
// value.
//
// Resource URLs in the documents are written `@name` (`@import` aside), which the server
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
		name: "streaming-hardening-" + p.name,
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
								? c.replace(/@(?!import)/g, at)
								: Buffer.from(
										c.toString("latin1").replace(/@(?!import)/g, at),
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
						res.end(p.files[name].replace(/@(?!import)/g, `/d/${m[1]}/r/`));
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
		name: "svg-selfclosing-script",
		chunks: [
			`<!doctype html><body><svg><script href="@a.js"/></svg><p>after</p>`,
		],
		files: { "a.js": `fetch("@ran-a")` },
		extra: `return d.querySelectorAll("script").length`,
	}),
	probe({
		name: "endtag-space",
		chunks: [`<!doctype html><body><div></div ><img src="@b.png"><p>after</p>`],
	}),
	probe({
		name: "endtag-space-textarea",
		chunks: [
			`<!doctype html><body><div></div ><textarea style="color:red"><img src="@c.png"></textarea>`,
		],
		extra: `return d.querySelector("textarea")?.value ?? "no-textarea"`,
	}),
	probe({
		name: "cdata-in-html",
		chunks: [
			`<!doctype html><body><![CDATA[><img src="@d.png">]]><p>after</p>`,
		],
	}),
	probe({
		name: "svg-title-selfclosing",
		chunks: [`<!doctype html><body><svg><title/><image href="@i.png"/></svg>`],
	}),
	probe({
		// a style's textContent reads back rewritten: that predates streaming
		skip: ["tree"],
		name: "svg-style-charref",
		chunks: [
			`<!doctype html><body><svg><style>body{background:u&#114;l(@e.png)}</style></svg>`,
		],
	}),
	probe({
		name: "svg-script-charref",
		chunks: [
			`<!doctype html><body><svg><script>window.s = "&amp;"</script></svg>`,
		],
		extra: `return [w.s, d.querySelector("script").textContent]`,
	}),
	probe({
		name: "annotation-xml-textarea",
		chunks: [
			`<!doctype html><body><math><annotation-xml><textarea><img src="@g.png"></textarea></annotation-xml></math>`,
		],
	}),
	probe({
		name: "template-nested-form",
		chunks: [
			`<!doctype html><body><form><template id="t"><form action="@x" target="sink"><button>Save</button></form></template></form><iframe name="sink"></iframe>`,
		],
		extra: `
			const form = d.importNode(d.getElementById("t").content, true).querySelector("form");
			if (!form) return "no-form";
			d.body.appendChild(form);
			form.querySelector("button").click();
			await new Promise((r) => setTimeout(r, 1000));
			return "submitted";
		`,
	}),
	probe({
		// a style's textContent reads back rewritten: that predates streaming
		skip: ["tree"],
		name: "chunk-false-style-end",
		chunks: [
			pad(1024) + `<!doctype html><body><style>/*x`,
			`\x1c/style>*/body{background:url(@j.png)}</style>`,
		],
	}),
	probe({
		// a style's textContent reads back rewritten: that predates streaming
		skip: ["tree"],
		name: "chunk-false-style-end-whole",
		chunks: [
			pad(1024) +
				`<!doctype html><body><style>/*x\x1c/style>*/body{background:url(@j.png)}</style>`,
		],
	}),
	probe({
		name: "eof-unfinished-tag",
		chunks: [`<!doctype html><img src="@k.png"`],
	}),
	probe({
		name: "eof-unfinished-comment",
		chunks: [`<!doctype html><!-- unfinished`],
		extra: `return [...d.childNodes].filter((n) => n.nodeType === 8).map((n) => n.data)`,
	}),
	probe({
		name: "eof-unclosed-script",
		chunks: [`<!doctype html><script>fetch("@ran-eof")`],
	}),
	probe({
		name: "head-attributes",
		chunks: [
			`<!doctype html><html><head style="display:block;height:10px;background:url(@l.png)" onclick="fetch('@m')"></head><body></body></html>`,
		],
		extra: `d.head.click(); await new Promise((r) => setTimeout(r, 500));`,
	}),
	probe({
		name: "leading-end-tag",
		chunks: [`</span><!doctype html><p>Hello</p>`],
	}),
	probe({
		name: "svg-unquoted-slash",
		chunks: [
			`<!doctype html><body><svg><a href=/docs/><text y="20">Doc</text></a></svg>`,
		],
		extra: `return d.querySelector("svg a")?.childNodes.length`,
	}),
	probe({
		name: "endtag-space-chunked",
		chunks: [
			`<!doctype html><body><div></div `,
			`><img src="@b.png"><p>after</p>`,
		],
	}),
	probe({
		name: "eof-endtag-cut",
		chunks: [`<!doctype html><p>a</p`],
	}),
	probe({
		name: "math-title-textarea",
		chunks: [
			`<!doctype html><body><math><title><textarea><img src="@o.png"></textarea></title></math>`,
		],
	}),
	probe({
		name: "math-svg-title-textarea",
		chunks: [
			`<!doctype html><body><math><svg><title><textarea><img src="@q.png"></textarea></title></svg></math>`,
		],
	}),
	probe({
		name: "annotation-xml-html-textarea",
		chunks: [
			`<!doctype html><body><math><annotation-xml encoding="TEXT/HTML"><textarea><img src="@r.png"></textarea></annotation-xml></math>`,
		],
	}),
	probe({
		name: "svg-breakout-cdata",
		chunks: [
			`<!doctype html><body><svg><img src="@s.png"><![CDATA[><img src="@t.png">]]>`,
		],
	}),
	probe({
		name: "svg-cdata-script",
		chunks: [
			`<!doctype html><body><svg><script><![CDATA[ window.c = 1 < 2 && "&amp;"; ]]></script></svg>`,
		],
		extra: `return [w.c, d.querySelector("script").textContent]`,
	}),
	probe({
		// a style's textContent reads back rewritten: that predates streaming
		skip: ["tree"],
		name: "svg-style-charref-chunked",
		chunks: [
			`<!doctype html><body><svg><style>body{background:u&#1`,
			`14;l(@e.png)}</style></svg>`,
		],
	}),
	probe({
		name: "frameset-noframes",
		chunks: [
			`<!doctype html><frameset><noframes><img src="@w.png"></noframes><frame src="@v.html"></frameset>`,
		],
	}),
	probe({
		name: "head-attributes-nonce",
		chunks: [
			`<!doctype html><html><head nonce="abc" data-x="1"><title>t</title></head><body></body></html>`,
		],
		extra: `return [d.head.getAttribute("nonce"), d.head.dataset.x]`,
	}),
	probe({
		name: "eof-unfinished-comment-dash",
		chunks: [`<!doctype html><!-- a -`],
		extra: `return [...d.childNodes].filter((n) => n.nodeType === 8).map((n) => n.data)`,
	}),
	probe({
		name: "eof-unfinished-bogus-comment",
		chunks: [`<!doctype html><!x bogus`],
		extra: `return [...d.childNodes].filter((n) => n.nodeType === 8).map((n) => n.data)`,
	}),
	probe({
		name: "eof-unfinished-comment-in-body",
		chunks: [`<!doctype html><title>t</title><p>x</p><!-- unfinished`],
		extra: `return [...d.body.childNodes].filter((n) => n.nodeType === 8).map((n) => n.data)`,
	}),
	probe({
		name: "selfclosing-svg-root-then-script",
		chunks: [
			`<!doctype html><body><svg/><script type="application/json" id="j">{"x":"a&b"}</script><script>fetch("@ran-" + JSON.parse(document.getElementById("j").textContent).x.length)</script>`,
		],
	}),
	probe({
		name: "selfclosing-svg-root-then-image",
		chunks: [`<!doctype html><body><svg/><image src="@sv.png">`],
	}),
	probe({
		name: "selfclosing-math-root-then-image",
		chunks: [`<!doctype html><body><math/><image src="@mv.png">`],
	}),
	probe({
		name: "selfclosing-html-style",
		chunks: [
			`<!doctype html><body><style/>body{background:url(@st.png)}</style>`,
		],
		skip: ["tree"],
	}),
	probe({
		name: "selfclosing-html-script",
		chunks: [`<!doctype html><body><script/>fetch("@ran-sc")</script>`],
	}),
	probe({
		name: "selfclosing-html-script-src",
		chunks: [`<!doctype html><body><script src="@sc.js"/></script>`],
		files: { "sc.js": `fetch("@ran-src")` },
	}),
	probe({
		name: "cdata-at-integration-point",
		chunks: [
			`<!doctype html><body><svg><desc><![CDATA[><textarea>]]></desc></svg><img src="@ci.png">`,
		],
	}),
	...Object.entries({
		desc: ["<svg><desc>", "</desc></svg>"],
		title: ["<svg><title>", "</title></svg>"],
		foreignobject: ["<svg><foreignObject>", "</foreignObject></svg>"],
		mi: ["<math><mi>", "</mi></math>"],
		"p-in-desc": ["<svg><desc><p>", "</p></desc></svg>"],
		g: ["<svg><g>", "</g></svg>"],
	}).map(([name, [open, close]]) =>
		probe({
			name: "cdata-chunked-" + name,
			chunks: [
				`<!doctype html><body>${open}<![CDA`,
				`TA[><img src="@in.png" onerror="document.title = location.href"><textarea>]]></textarea>${close}<img src="@after.png">`,
			],
		})
	),
	probe({
		name: "cdata-as-text",
		chunks: [
			"<!doctype html><body>",
			...[
				"a<![CDATA[b]]>c",
				"<![CDATA[&amp; &lt; & <]]>amp;",
				"&am<![CDATA[p;]]>",
				"&lt<![CDATA[;]]>",
				"&#6<![CDATA[5;]]>",
				"<<![CDATA[b>]]>",
				"<<![CDATA[]]>b>",
				"&am<![CDATA[]]>p;",
				"\r<![CDATA[\n]]>",
				"<![CDATA[\r]]>\n",
				"<![CDATA[\r\na\rb\n]]>",
				"x\0<![CDATA[\0a\0]]>",
				"<![CDATA[\0]]>",
				"<![CDATA[\u00e9 \u{1f600} ]] ]>]]]>",
				"<![CDATA[a]]><![CDATA[b]]>",
			].flatMap((s) => [
				`<svg><desc>${s}</desc><g>${s}</g></svg>`,
				`<math><mi>${s}</mi></math>`,
			]),
			`<svg><style>.a{}<![CDATA[.b>i{}]]><g></g><![CDATA[<i>]]></style></svg>`,
			`<img src="@after.png">`,
		],
		contentType: "text/html; charset=utf-8",
		extra: `return [...d.querySelectorAll("desc, g, mi")].map((e) => [[...e.childNodes].map((n) => n.data ?? n.nodeName), e.innerHTML])`,
	}),
	...["", "x", "><img src='@in.png' onerror='document.title = 1'>", "x]]"].map(
		(s, i) =>
			probe({
				name: "cdata-unfinished-" + i,
				chunks: [`<!doctype html><body><svg><desc>a<![CDATA[`, s],
				extra: `return [...d.querySelector("desc").childNodes].map((n) => n.data)`,
			})
	),
	probe({
		name: "cdata-fragment-sinks",
		chunks: [`<!doctype html><body><div id="h"></div><svg id="s"></svg>`],
		extra: `
			const h = d.getElementById("h"), s = d.getElementById("s");
			const cdata = "<![CDATA[><img src='@in.png' onerror='document.title = 1'>&amp;]]>";
			const markup = "<svg><desc>" + cdata + "</desc><g>" + cdata + "</g></svg><img src='@fr.png'>";
			const out = [];
			h.innerHTML = markup; out.push(h.innerHTML);
			h.innerHTML = ""; h.insertAdjacentHTML("beforeend", markup); out.push(h.innerHTML);
			h.innerHTML = "<p></p>"; h.firstChild.outerHTML = markup; out.push(h.innerHTML);
			h.replaceChildren(d.createRange().createContextualFragment(markup)); out.push(h.innerHTML);
			s.innerHTML = cdata; out.push(s.innerHTML);
			out.push(new w.DOMParser().parseFromString(markup, "text/html").body.innerHTML);
			const f = d.body.appendChild(d.createElement("iframe"));
			f.contentDocument.write("<body>" + markup.slice(0, 20)); f.contentDocument.write(markup.slice(20)); f.contentDocument.close();
			out.push(f.contentDocument.body.innerHTML);
			const g = d.createElement("iframe"); g.srcdoc = markup;
			await new Promise((r) => { g.onload = r; d.body.append(g); });
			out.push(g.contentDocument.body.innerHTML);
			return out`,
	}),
	probe({
		name: "svg-style-import-child",
		chunks: [
			`<!doctype html><body><svg><style>@import "@ic.css";<title></title></style></svg>`,
		],
		skip: ["tree"],
	}),
	probe({
		name: "selfclosing-slash-space",
		chunks: [
			`<!doctype html><body><svg><foreignObject/ ><image src="@fo.png"></foreignObject></svg>`,
		],
	}),
	probe({
		name: "fragment-svg-breakout-nesting",
		chunks: [`<!doctype html><body><svg id="s"></svg>`],
		extra: `const s = d.getElementById("s"); s.innerHTML = '<b><img src="@fr.png"></b>'; await new Promise((r) => setTimeout(r, 500)); return [...s.childNodes].map((c) => c.nodeName + "[" + c.childNodes.length + "]")`,
	}),
	probe({
		name: "domparser-annotation-xml-style",
		chunks: [`<!doctype html><body>`],
		extra: `const doc = new w.DOMParser().parseFromString("<math><annotation-xml><style>&lt;b&gt;</style></annotation-xml></math>", "text/html"); const ax = doc.querySelector("annotation-xml"); return [ax.innerHTML, ax.firstChild && ax.firstChild.textContent, doc.querySelectorAll("b").length]`,
	}),
	probe({
		name: "innerhtml-annotation-xml-style",
		chunks: [`<!doctype html><body><div id="h"></div>`],
		extra: `const h = d.getElementById("h"); h.innerHTML = "<math><annotation-xml><style>&lt;b&gt;</style></annotation-xml></math>"; return [h.querySelectorAll("b").length, h.querySelector("style") && h.querySelector("style").textContent]`,
	}),
	probe({
		name: "eof-inject-after-end-tag-attrs",
		chunks: [`<!doctype html><html></html x="y">`],
		extra: `return [d.head && d.head.childElementCount !== undefined, d.documentElement.attributes.length]`,
	}),
	probe({
		name: "eof-inject-after-end-tag-attrs-chunked",
		chunks: [" ".repeat(1024) + `<!doctype html><html></html x="`, `y">`],
		extra: `return d.documentElement.attributes.length`,
	}),
	probe({
		name: "eof-unfinished-end-tag-attrs",
		chunks: [`<!doctype html><html></html x="`],
		extra: `return d.documentElement.attributes.length`,
	}),
	probe({
		name: "svg-style-script-comment",
		chunks: [
			`<!doctype html><body><svg><style><!-- a --> .x { fill: red } <!-- b --></style><script>window.s = 1; <!-- c --></script></svg>`,
		],
		extra: `return [w.s, ...[...d.querySelectorAll("style, script")].map((e) => [...e.childNodes].map((n) => n.nodeType).join())]`,
	}),
	probe({
		name: "svg-innerhtml-readback",
		chunks: [`<!doctype html><body><svg id="s"></svg><div id="h"></div>`],
		extra: `
			const markup = '<image href="@rb.png"/><path data-x="\\u00e9 &lt;b&gt;"/><text>\\u00e9 &amp; &lt;</text>';
			const s = d.getElementById("s"), h = d.getElementById("h");
			s.innerHTML = markup;
			h.innerHTML = "<svg>" + markup + '</svg><img src="@rh.png" title="&lt;i&gt;">';
			return [s.innerHTML, h.innerHTML]`,
	}),
];
