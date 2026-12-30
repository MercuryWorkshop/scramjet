import { createHash } from "node:crypto";
import { serverTest } from "../testcommon.ts";

// A script's bytes are read by its byte order mark, then its header's charset,
// then its element's, then as its document. The rewriter only takes UTF-8, and
// one script it choked on used to turn it off for every script after.
//
// The cases, in the order of the list at the end:
//   1. a script's own bytes and header, on a page that is UTF-8 (`scripts`)
//   2. the other ways to load such a script: integrity, module, worker, fetch
//   3. scripts read as their element or page says (`sjisPage`)
//   4. one URL for one script: modules, preloads and what is cached

const JS = "text/javascript";
const hex = (s: string) => Buffer.from(s.replace(/ /g, ""), "hex");
const utf16 = (s: string, be = false) => {
	const bytes = Buffer.from(s, "utf16le");

	return be ? bytes.swap16() : bytes;
};
/** a script that leaves `text`, and what `location` it saw */
const script = (text: Buffer | string) =>
	Buffer.concat([
		Buffer.from("self.got = ['"),
		Buffer.from(text as string),
		Buffer.from("', location.pathname];"),
	]);
// both are テ表, and in Shift_JIS 表 ends in a backslash
const SJIS = hex("83 65 95 5c");
const TEXT = "テ表";

const scripts: Record<string, { type: string | null; body: Buffer }> = {
	"shift-jis": { type: `${JS}; charset=shift_jis`, body: script(SJIS) },
	"euc-jp": {
		type: `${JS}; charset=euc-jp`,
		body: script(hex("a5c6 c9bd")),
	},
	gbk: { type: `${JS};charset=gbk`, body: script(hex("d6d0 cec4")) },
	"windows-1251": {
		type: `${JS}; charset="windows-1251"`,
		body: script(hex("cff0e8e2e5f2")),
	},
	"iso-2022-jp": {
		type: `${JS}; charset=iso-2022-jp`,
		body: script(hex("1b2442 2546 493d 1b2842")),
	},
	"utf-16-header": {
		type: `${JS}; charset=utf-16`,
		body: utf16(script(TEXT).toString()),
	},
	"utf-16-bom-over-header": {
		type: `${JS}; charset=shift_jis`,
		body: Buffer.concat([hex("feff"), utf16(script(TEXT).toString(), true)]),
	},
	"utf-8-bom-over-header": {
		type: `${JS}; charset=shift_jis`,
		body: Buffer.concat([hex("efbbbf"), script(TEXT)]),
	},
	"unknown-label": { type: `${JS}; charset=klingon`, body: script(TEXT) },
	"invalid-under-utf-8": {
		type: `${JS}; charset=utf-8`,
		body: script(hex("e383 f09f98 41 c080 eda080 cff0")),
	},
	"invalid-without-charset": { type: JS, body: script(hex("e9 41")) },
	"no-type": { type: null, body: script(TEXT) },
};

const page = (
	name: string,
	html: string,
	files: Record<string, { type: string | null; body: Buffer }>
) =>
	serverTest({
		name: `script-encoding-${name}`,
		start: async (server) => {
			server.on("request", (req, res) => {
				const file = files[req.url!.slice(1)];
				const type = file ? file.type : "text/html; charset=utf-8";
				res.writeHead(200, type ? { "Content-Type": type } : {});
				res.end(file ? file.body : `<!doctype html>${html}`);
			});
		},
	});

// the script itself, and an ordinary one after it
const after = { type: JS, body: Buffer.from("self.after = location.pathname") };
const report = `<script src="/after.js"></script><script>
runTest(async () => {
	assertConsistent("script", String(self.got));
	assertConsistent("after", self.after);
}, true);
</script>`;

const inWorker = (name: string, options: string, main: string) => {
	const posts = Buffer.concat([
		scripts["shift-jis"].body,
		Buffer.from("postMessage(String(self.got));"),
	]);

	return page(
		name,
		`<script>
runTest(async () => {
	const got = await new Promise((resolve, reject) => {
		const worker = new Worker("/${main}", ${options});
		worker.onmessage = (e) => resolve(e.data);
		worker.onerror = (e) => reject(new Error(e.message || "worker failed"));
	});
	assertConsistent("script", got);
}, true);
</script>`,
		{
			"posts.js": { type: `${JS}; charset=shift_jis`, body: posts },
			"imports.js": {
				type: JS,
				body: Buffer.from(`importScripts("/posts.js")`),
			},
		}
	);
};

/** bytes that differ by encoding, left in `self.R` under the script's query */
const named = (name: string) =>
	Buffer.concat([
		Buffer.from(`(self.R ||= {})["${name}"] = "`),
		SJIS.subarray(0, 2),
		Buffer.from(`" + location.pathname;`),
	]);

/** A page in Shift_JIS, whose scripts say nothing in their headers. */
const sjisPage = (
	name: string,
	body: string,
	test: string,
	headers: Record<string, string> = {
		"Content-Type": "text/html; charset=shift_jis",
	}
) =>
	serverTest({
		name: `script-encoding-page-${name}`,
		start: async (server) => {
			// scramjet and the bare browser load the page at the same time
			const preloads: Record<string, string[]> = {};
			let pages = 0;
			server.on("request", (req, res) => {
				const [path, query, id] = req.url!.split(/[?&]/);
				if (path === "/") {
					const id = String(++pages);
					preloads[id] = [];
					const link = headers.Link && {
						Link: `${headers.Link}${id}>; rel=preload; as=script`,
					};
					res.writeHead(200, { ...headers, ...link });
					res.end(`<!doctype html>${body.replaceAll("PAGE", id)}<script>
const load = (node) => new Promise((resolve) => {
	node.onload = resolve;
	document.head.append(node);
});
const add = (set) => {
	const script = document.createElement("script");
	set(script);
	return load(script);
};
runTest(async () => {
	${test.replaceAll("PAGE", id)}
	assertConsistent("scripts", JSON.stringify(Object.entries(self.R).sort()));
}, true);
</script>`);
				} else if (path === "/count") {
					res.end(preloads[query].sort().join());
				} else if (path === "/frame") {
					res.writeHead(200, { "Content-Type": `text/html; charset=${query}` });
					res.end(`<!doctype html><script src="/s.js?same"></script>`);
				} else if (path === "/redirect") {
					res.writeHead(302, { Location: `/s.js?${query}` }).end();
				} else if (path === "/worker.js") {
					res.writeHead(200, { "Content-Type": JS });
					res.end(`importScripts("/s.js?imported"); postMessage(R.imported)`);
				} else if (path === "/s.js") {
					if (query.startsWith("preload")) preloads[id].push(query);
					const type = query.startsWith("euc") ? `${JS}; charset=euc-jp` : JS;
					res.writeHead(
						200,
						query.startsWith("no-type") ? {} : { "Content-Type": type }
					);
					res.end(named(query));
				} else {
					res.writeHead(404).end();
				}
			});
		},
	});

export default [
	// 1. a script's own bytes and header
	...Object.keys(scripts).map((name) =>
		page(name, `<script src="/script.js"></script>${report}`, {
			"script.js": scripts[name],
			"after.js": after,
		})
	),

	// 2. the other ways to load such a script
	page(
		"integrity",
		`<script src="/script.js" integrity="sha256-${createHash("sha256").update(scripts["shift-jis"].body).digest("base64")}"></script>${report}`,
		{ "script.js": scripts["shift-jis"], "after.js": after }
	),
	// a module is UTF-8, whatever its header says
	page(
		"module",
		`<script type="module" src="/script.js"></script><script type="module" src="/after.js"></script>
<script type="module">
runTest(async () => {
	assertConsistent("script", String(self.got));
	assertConsistent("after", self.after);
}, true);
</script>`,
		{ "script.js": scripts["euc-jp"], "after.js": after }
	),
	inWorker("classic-worker", "{}", "posts.js"),
	inWorker("module-worker", `{ type: "module" }`, "posts.js"),
	inWorker("import-scripts", "{}", "imports.js"),
	page(
		"fetch-and-xhr-keep-the-bytes",
		`<script>
runTest(async () => {
	const response = await fetch("/script.js");
	assertConsistent("fetch type", response.headers.get("content-type"));
	assertConsistent("fetch", new Uint8Array(await response.arrayBuffer()).join());
	const xhr = new XMLHttpRequest();
	xhr.open("GET", "/script.js");
	await new Promise((resolve) => { xhr.onload = resolve; xhr.send(); });
	assertConsistent("xhr", xhr.responseText);
}, true);
</script>`,
		{ "script.js": scripts["shift-jis"] }
	),

	// 3. scripts read as their element or page says
	sjisPage(
		"parsed",
		`<script src="/s.js?plain"></script>
<script src="/s.js?attribute" charset="utf-8"></script>
<script src="/s.js?unknown-attribute" charset="klingon"></script>
<script src="/s.js?euc-header" charset="shift_jis"></script>
<script src="/s.js?no-type"></script>
<script src="/redirect?redirected"></script>
<script type="module" src="/s.js?module"></script>
<svg><script href="/s.js?svg"></script></svg>
<script src="data:text/javascript,R.data='%83%65'"></script>`,
		`await new Promise((resolve) => setTimeout(resolve, 500));`
	),
	sjisPage(
		"meta-charset",
		`<meta charset="shift_jis"><script src="/s.js?plain"></script>`,
		``,
		{ "Content-Type": "text/html" }
	),
	// the attribute alone, on a page that is UTF-8
	sjisPage(
		"utf-8",
		`<script src="/s.js?plain"></script>
<script src="/s.js?attribute" charset="shift_jis"></script>
<script src="/s.js?no-type" charset="shift_jis"></script>`,
		`await add((s) => { s.src = "/s.js?charset-after"; s.charset = "shift_jis"; });
	await add((s) => { s.charset = "shift_jis"; s.src = "/s.js?charset-before"; });
	await add((s) => { s.src = "/s.js?set-attribute"; s.setAttribute("charset", "shift_jis"); });`,
		{ "Content-Type": "text/html; charset=utf-8" }
	),
	sjisPage(
		"from-script",
		`<script>document.write('<script src="/s.js?written"><\\/script>')</script>`,
		`await add((s) => { s.src = "/s.js?src"; });
	await add((s) => { s.setAttribute("src", "/s.js?set-attribute"); });
	await add((s) => { s.src = "/s.js?charset-after"; s.charset = "utf-8"; });
	await add((s) => {
		s.src = URL.createObjectURL(new Blob(["R.blob = '", new Uint8Array([0x83, 0x65]), "'"]));
	});
	await load(document.createRange()
		.createContextualFragment('<script src="/s.js?fragment"><\\/script>').firstChild);
	const box = document.createElement("div");
	box.innerHTML = '<script src="/s.js?inner"><\\/script>';
	assertConsistent("src", box.firstChild.src.replace(/:\\d+/, "") + box.innerHTML);`
	),
	// a srcdoc frame is UTF-8, and so is a worker
	sjisPage(
		"others-are-utf-8",
		`<script src="/s.js?plain"></script>
<iframe srcdoc="<script src='/s.js?srcdoc'></script>"></iframe>`,
		`while (!frames[0].R) await new Promise((resolve) => setTimeout(resolve, 50));
	R.srcdoc = frames[0].R.srcdoc.slice(0, 2);
	R.worker = await new Promise((resolve) => {
		new Worker("/worker.js").onmessage = (e) => resolve(e.data);
	});`
	),

	// 4. one URL for one script
	// a module has one URL, however it is loaded, or it runs twice
	sjisPage(
		"module",
		`<script src="/s.js?plain"></script>`,
		`await import("/s.js?preload&PAGE");
	await add((s) => { s.type = "module"; s.charset = "shift_jis"; s.src = "/s.js?preload&PAGE"; });
	assertConsistent("requests", await (await fetch("/count?PAGE")).text());`
	),
	sjisPage(
		"module-type-after-src",
		`<script src="/s.js?plain"></script>`,
		`await add((s) => { s.src = "/s.js?module"; s.type = "module"; });`
	),
	// the same bytes in two encodings, from what is kept of the first
	...["shift_jis,utf-8", "utf-8,shift_jis"].map((order) =>
		sjisPage(
			`cached-${order.split(",")[0]}-first`,
			`<script src="/s.js?plain"></script>`,
			`for (const charset of "${order},${order}".split(",")) {
		const frame = document.createElement("iframe");
		frame.src = "/frame?" + charset;
		await new Promise((resolve) => { frame.onload = resolve; document.head.append(frame); });
		R[document.querySelectorAll("iframe").length + charset] = frame.contentWindow.R.same;
	}`
		)
	),
	sjisPage(
		"preload",
		`<link rel="preload" as="script" href="/s.js?preload&PAGE">
<script src="/s.js?preload&PAGE"></script>`,
		`const link = document.createElement("link");
	link.href = "/s.js?preload-script&PAGE";
	link.rel = "preload";
	link.as = "script";
	await load(link);
	await add((s) => { s.src = "/s.js?preload-script&PAGE"; });
	await add((s) => { s.src = "/s.js?preload-header&PAGE"; });
	R["preload-header"] = "";
	assertConsistent("requests", await (await fetch("/count?PAGE")).text());`,
		{
			"Content-Type": "text/html; charset=shift_jis",
			Link: "</s.js?preload-header&",
		}
	),
];
