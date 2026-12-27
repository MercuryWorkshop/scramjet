import http from "node:http";
import type { AddressInfo } from "node:net";
import { serverTest } from "../testcommon.ts";

// An iframe's `allow` names the origins a feature is delegated to, and the
// browser compares them with the frame's. Under the proxy that is the proxy's
// origin for every frame, so scramjet has to make the comparison itself. What
// each frame may use, as the browser reports it to the frame, has to be the
// same in both browsers.
//
// https://w3c.github.io/webappsec-permissions-policy/#iframe-allow-attribute

// Features every document has by default: natively the harness's own frame is
// cross-origin and delegates nothing, so the page has no camera to give.
const FRAME = `<!DOCTYPE html><body><script>
	parent.postMessage({ allowTest: name, granted: ["gamepad", "picture-in-picture", "sync-xhr"]
		.filter((f) => document.featurePolicy.allowsFeature(f)).join() }, "*");
</script></body>`;

const frameServer = (req: http.IncomingMessage, res: http.ServerResponse) => {
	if (res.headersSent || !req.url!.startsWith("/frame")) return;
	res.writeHead(200, { "Content-Type": "text/html" });
	res.end(FRAME);
};

const SETUP = `
	const OTHER = "http://localhost:" + await (await fetch("/other-port")).text();
	const THIRD = "http://localhost:1";
	const FRAME = ${JSON.stringify(FRAME).replaceAll("</", "<\\/")};
	const seen = {}, waiting = {};
	addEventListener("message", (e) => {
		if (!e.data?.allowTest) return;
		seen[e.data.allowTest] = e.data.granted;
		waiting[e.data.allowTest]?.();
	});
	const report = (name) => new Promise((res, rej) => {
		delete seen[name];
		waiting[name] = () => res(seen[name]);
		setTimeout(() => rej(new Error("no report from " + name)), 10000);
	});
	const make = (name, attrs) => {
		const f = document.createElement("iframe");
		f.name = name;
		for (const k in attrs) f.setAttribute(k, attrs[k]);
		return f;
	};
	/** loads each { name: attributes } and compares what it was granted */
	const compare = async (frames) => {
		const out = {};
		await Promise.all(Object.keys(frames).map(async (name) => {
			const r = report(name);
			document.body.append(make(name, frames[name]));
			assertConsistent(name, out[name] = await r);
		}));
		return out;
	};
`;

const allowTest = (name: string, js: string) => {
	let other: http.Server;
	const test = serverTest({
		name: `iframe-allow-${name}`,
		js: SETUP + js,
		autoPass: true,
		start: async (server) => {
			other = http.createServer(frameServer);
			await new Promise<void>((resolve) => other.listen(0, resolve));
			const { port } = other.address() as AddressInfo;
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				if (req.url === "/other-port") res.end(String(port));
				else if (req.url === "/parsed") {
					res.writeHead(200, { "Content-Type": "text/html" });
					const src = `http://localhost:${port}/frame`;
					// the page's own HTML, in both orders, which the parser rewrites
					res.end(`<!DOCTYPE html><body><script>
						addEventListener("message", (e) => parent.postMessage(e.data, "*"));
					</script>
					<iframe name="parsed named" allow="gamepad http://localhost:${port}" src="${src}"></iframe>
					<iframe name="parsed src first" src="${src}" allow="gamepad http://localhost:${port}"></iframe>
					<iframe name="parsed self" allow="gamepad 'self'" src="${src}"></iframe>
					<iframe name="parsed sandboxed" sandbox="allow-scripts" allow="gamepad http://localhost:${port}; sync-xhr" src="${src}"></iframe>
					</body>`);
				} else frameServer(req, res);
			});
		},
	});
	const stop = test.stop;
	test.stop = async () => {
		other.closeAllConnections();
		other.close();
		await stop();
	};
	return test;
};

export default [
	allowTest(
		"named-origin",
		`
		const src = OTHER + "/frame";
		const rest = "; picture-in-picture 'none'; sync-xhr 'none'";
		const got = await compare({
			named: { src, allow: "gamepad " + OTHER + "; picture-in-picture " + OTHER + "; sync-xhr 'none'" },
			"with a path": { src, allow: "gamepad " + OTHER + "/x/y" + rest },
			"another origin": { src, allow: "gamepad " + THIRD + rest },
			several: { src, allow: "gamepad " + THIRD + " " + OTHER + rest },
			"self, cross-origin": { src, allow: "gamepad 'self'" + rest },
			"self and named": { src, allow: "gamepad 'self' " + OTHER + rest },
			"no list": { src, allow: "gamepad" + rest },
			src: { src, allow: "gamepad 'src'" + rest },
			star: { src, allow: "gamepad *" + rest },
			none: { src, allow: "gamepad 'none'" + rest },
			"none among others": { src, allow: "gamepad 'none' " + OTHER + rest },
			"first of two": { src, allow: "gamepad 'none'; gamepad *" + rest },
			"keywords in capitals": { src, allow: "gamepad 'SRC'" + rest },
			"feature in capitals": { src: "/frame", allow: "GAMEPAD 'none'" + rest },
			"not an origin": { src, allow: "gamepad self" + rest },
			"white space": { src, allow: "\\n gamepad\\t" + OTHER + " ;; " + rest },
			"self, same-origin": { src: "/frame", allow: "gamepad 'self'" + rest },
			"named, same-origin": { src: "/frame", allow: "gamepad " + location.origin + rest },
			"other, same-origin": { src: "/frame", allow: "gamepad " + OTHER + rest },
		});
		assertEqual(got.named, "gamepad,picture-in-picture", "granted to the named origin");
		assertEqual(got["another origin"], "", "and to no other");
		`
	),
	allowTest(
		"frame-origins",
		`
		const all = (list) => "gamepad " + list + "; picture-in-picture " + list + "; sync-xhr " + list;
		const data = "data:text/html," + encodeURIComponent(FRAME);
		const got = await compare({
			"srcdoc self": { srcdoc: FRAME, allow: all("'self'") },
			"srcdoc named": { srcdoc: FRAME, allow: all(location.origin) },
			"srcdoc over src": { srcdoc: FRAME, src: OTHER + "/frame", allow: all(OTHER) },
			"data self": { src: data, allow: all("'self'") },
			"data src": { src: data, allow: all("'src'") },
			"sandboxed named": { sandbox: "allow-scripts", src: OTHER + "/frame", allow: all(OTHER) },
			"sandboxed src": { sandbox: "allow-scripts", src: OTHER + "/frame", allow: all("'src'") },
			"allow-same-origin": {
				sandbox: "allow-scripts allow-same-origin", src: OTHER + "/frame", allow: all(OTHER),
			},
		});
		assertEqual(got["allow-same-origin"], "gamepad,picture-in-picture,sync-xhr", "a named origin");
		`
	),
	allowTest(
		"parsed",
		`
		const names = ["parsed named", "parsed src first", "parsed self", "parsed sandboxed"];
		const reports = names.map(report);
		document.body.append(make("page", { src: "/parsed" }));
		const got = await Promise.all(reports);
		names.forEach((n, i) => assertConsistent(n, got[i].includes("gamepad")));
		assertConsistent("sandboxed sync-xhr", got[3].includes("sync-xhr"));
		assert(got[0].includes("gamepad"), "granted to the named origin");
		`
	),
	allowTest(
		"changes",
		`
		const named = (o) => "gamepad " + o + "; picture-in-picture 'none'; sync-xhr 'none'";
		const next = async (label, f, change) => {
			const r = report(f.name);
			change();
			const granted = await r;
			assertConsistent(label, granted);
			return granted;
		};
		const f = make("frame", { src: OTHER + "/frame", allow: named(OTHER) });
		assertEqual(await next("first", f, () => document.body.append(f)), "gamepad", "first");
		await next("src to another origin", f, () => { f.src = "/frame?2"; });
		await next("and back", f, () => { f.src = OTHER + "/frame?3"; });
		await next("allow set after src", f, () => { f.src = "/frame?4"; f.allow = named(location.origin); });
		await next("the navigation after it", f, () => { f.src = "/frame?5"; });
		await next("srcdoc", f, () => { f.srcdoc = FRAME; });
		await next("allow, then a new src", f, () => {
			f.allow = named(OTHER); f.removeAttribute("srcdoc"); f.src = OTHER + "/frame?6";
		});
		`
	),
	allowTest(
		"reads-back",
		`
		const value = " Gamepad " + OTHER + ";picture-in-picture  'self' ";
		const f = make("x", { src: OTHER + "/frame", allow: value });
		document.body.append(f);
		assertEqual(f.allow, value, "iframe.allow");
		assertEqual(f.getAttribute("allow"), value, "getAttribute");
		assertEqual(f.attributes.allow.value, value, "attributes");
		assert(f.outerHTML.includes("allow=\\"" + value + "\\""), "outerHTML: " + f.outerHTML);
		assertEqual(document.querySelector('iframe[allow*="' + OTHER + '"]'), f, "a selector");
		f.allow = "gamepad 'self'";
		assertEqual(f.getAttribute("allow"), "gamepad 'self'", "set through the property");
		f.removeAttribute("allow");
		assertEqual(f.allow, "", "removed");
		assertEqual(f.hasAttribute("allow"), false, "and gone");
		`
	),
];
