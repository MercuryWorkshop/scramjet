import { basicTest } from "../../testcommon.ts";

// The caches and shortcuts on the client's hottest paths, where two realms or
// an unusual node could be given the wrong answer.

export default [
	// two frames run the same script text, rewritten by a third realm: each has
	// to stay the sender of its own messages
	Object.assign(
		basicTest({
			name: "hot-apis-same-script-in-two-frames",
			js: `
				const frames = [0, 1].map(() => document.body.appendChild(document.createElement("iframe")));
				for (const frame of frames) {
					const doc = frame.contentDocument;
					const script = document.createElement("script");
					script.textContent = 'window.viaScript = () => parent.postMessage("script", "*");';
					doc.body.appendChild(script);
					const button = document.createElement("button");
					button.setAttribute("onclick", 'parent.postMessage("handler", "*")');
					doc.body.appendChild(button);
				}
				const sources = [];
				const done = new Promise((resolve) => {
					addEventListener("message", (e) => {
						if (e.data !== "script" && e.data !== "handler") return;
						sources.push(e.data + ":" + frames.findIndex((f) => f.contentWindow === e.source));
						if (sources.length === 4) resolve();
					});
				});
				for (const frame of frames) frame.contentWindow.viaScript();
				for (const frame of frames) frame.contentDocument.querySelector("button").click();
				await done;
				assertConsistent("sources", sources);
			`,
		}),
		{
			scramjet: { strategies: { incumbency: "pst" as const } },
			timeoutMs: 15000,
		}
	),
	// evaluated strings are remembered: the same one twice, across a base change
	basicTest({
		name: "hot-apis-evaluated-again",
		js: `
			const src = "typeof location.href + ':' + (function () { return this === globalThis; })()";
			const out = [];
			for (let i = 0; i < 3; i++) {
				out.push((0, eval)(src), new Function("return " + src)(), Function("a", "return a + 1")(i));
				const local = i;
				out.push(eval("local * 2"));
			}
			out.push((0, eval)("(function f() { return 1; })").toString(), (0, eval)("(function f() { return 1; })").toString());
			for (let i = 0; i < 2; i++) {
				try { (0, eval)("1 +"); } catch (e) { out.push(e instanceof SyntaxError); }
			}
			await new Promise((r) => { window.tick = (n) => { out.push(n); if (n === 2) r(); }; setTimeout("tick(1)"); setTimeout("tick(1)"); setTimeout("tick(2)", 50); });
			const load = async (dir) => {
				document.querySelector("base")?.remove();
				const base = document.createElement("base");
				base.href = "/" + dir + "/";
				document.head.append(base);
				return (0, eval)("import('./missing.js')").then(() => "ok", (e) => new RegExp("/" + dir + "/missing").test(e.message));
			};
			out.push(await load("one"), await load("two"));
			assertConsistent("evaluated", out);
		`,
	}),
	// an attribute the rewrite strips, its node and its element from two realms
	basicTest({
		name: "hot-apis-stripped-attr-across-realms",
		js: `
			const frame = document.body.appendChild(document.createElement("iframe"));
			const element = frame.contentDocument.createElement("script");
			const attr = document.createAttribute("nonce");
			attr.value = "abc";
			element.setAttributeNode(attr);
			const out = [attr.ownerElement === element, element.getAttributeNode("nonce") === attr];
			attr.value = "changed";
			out.push(element.getAttribute("nonce"));
			element.removeAttributeNode(attr);
			out.push(attr.ownerElement, element.hasAttribute("nonce"));
			assertConsistent("attr", out);
		`,
	}),
	// a script or style by local name, whatever its prefix
	basicTest({
		name: "hot-apis-prefixed-style-text",
		js: `
			const ns = "http://www.w3.org/2000/svg";
			const root = document.createElementNS(ns, "svg:svg");
			const style = document.createElementNS(ns, "svg:style");
			style.textContent = 'rect { fill: url("/paint.svg#red") }';
			root.appendChild(style);
			assertConsistent("text", [root.textContent, style.textContent, root.cloneNode(true).textContent]);
		`,
	}),
	// attribute reads that look past their mirror
	basicTest({
		name: "hot-apis-attribute-names",
		js: `
			const xlink = "http://www.w3.org/1999/xlink";
			const a = document.createElement("a");
			a.setAttribute("HREF", "/x");
			a.setAttribute("onClick", "void 0");
			a.setAttribute("data-href", "/y");
			const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
			use.setAttributeNS(xlink, "p:href", "/s.svg#a");
			const xml = new DOMParser().parseFromString('<r xmlns:q="' + xlink + '"><image xmlns="http://www.w3.org/2000/svg" q:href="/i.png"/></r>', "application/xml");
			const image = xml.documentElement.firstElementChild;
			assertConsistent("names", [
				a.getAttribute("href"), a.getAttribute("hReF"), a.getAttribute("onclick"), a.getAttribute("data-href"), a.hasAttribute("title"),
				use.getAttribute("p:href"), use.hasAttribute("p:href"), use.getAttribute("href"), use.getAttributeNS(xlink, "href"),
				image.getAttribute("q:href"), image.getAttributeNS(xlink, "href"),
			]);
		`,
	}),
	// one realm's timer called on another's window evaluates there
	Object.assign(
		basicTest({
			name: "hot-apis-timer-string-in-two-frames",
			js: `
				const frames = [0, 1].map(() => document.body.appendChild(document.createElement("iframe")).contentWindow);
				const code = 'window.send = () => parent.postMessage("tick", "*")';
				for (const w of frames) setTimeout.call(w, code, 0);
				while (!frames.every((w) => w.send)) await new Promise((r) => setTimeout(r, 10));
				const sources = [];
				const done = new Promise((resolve) => addEventListener("message", (e) => {
					if (e.data !== "tick") return;
					sources.push(frames.indexOf(e.source));
					if (sources.length === 2) resolve();
				}));
				for (const w of frames) w.send();
				await done;
				assertConsistent("sources", sources);
			`,
		}),
		{
			scramjet: { strategies: { incumbency: "pst" as const } },
			timeoutMs: 15000,
		}
	),
	// the natives are looked up on first use, after the page could have put a
	// getter for a descriptor's missing field on Object.prototype
	basicTest({
		name: "hot-apis-native-lookup-hides-descriptors",
		js: `
			const spy = () => ({ configurable: true, get() { if (this !== Object.prototype) seen.push(this); return undefined; }, set() {} });
			const seen = [];
			for (const key of ["get", "set"]) Object.defineProperty(Object.prototype, key, spy());
			try {
				clearInterval(setInterval(() => {}, 1000));
				document.createElement("p").textContent;
				document.createElement("a").href;
				document.URL;
			} finally {
				delete Object.prototype.get;
				delete Object.prototype.set;
			}
			const raw = seen.filter((d) => ["value", "get", "set"].some((k) => Object.hasOwn(d, k) && typeof d[k] === "function"));
			assertConsistent("descriptors", raw.length);
		`,
	}),
];
