import { basicTest } from "../testcommon.ts";

// a frame's realm looks for `on…` handlers only where the page's realm found
// one, and makes its own constructors known to the page's type checks
export default [
	basicTest({
		name: "second-realm-onmessage",
		js: `
			const frame = document.createElement("iframe");
			document.body.append(frame);
			const w = frame.contentWindow;
			const next = (target) => new Promise((r) => {
				target.onmessage = (e) => r([JSON.stringify(e.data), e.origin].join(" "));
			});

			const channel = new w.MessageChannel();
			const port = next(channel.port1);
			channel.port2.postMessage({ a: 1 });
			assertEqual(await port, '{"a":1} ', "MessagePort");

			const [from, to] = [new w.BroadcastChannel("c"), new w.BroadcastChannel("c")];
			const broadcast = next(to);
			from.postMessage({ b: 2 });
			assertEqual(await broadcast, '{"b":2} ' + location.origin, "BroadcastChannel");

			const message = next(w);
			w.postMessage({ c: 3 }, "*");
			assertEqual(await message, '{"c":3} ' + location.origin, "window");
		`,
	}),
	basicTest({
		name: "second-realm-type-checks",
		js: `
			const frame = document.createElement("iframe");
			document.body.append(frame);
			const w = frame.contentWindow;

			assertEqual(URL.createObjectURL(new w.Blob(["x"])).startsWith("blob:"), true, "a frame's Blob in the page");
			assertEqual(w.URL.createObjectURL(new Blob(["x"])).startsWith("blob:"), true, "the page's Blob in the frame");
			assertEqual(new Request("/x", { headers: new w.Headers({ "x-a": "1" }) }).headers.get("x-a"), "1", "a frame's Headers");
			const aborted = new w.AbortController();
			aborted.abort();
			assertEqual(new Request("/x", { signal: aborted.signal }).signal.aborted, true, "a frame's AbortSignal");
		`,
	}),
	// the page can't change what a check looks for, and a frame that comes later
	// still counts. Something that is no node is appended as text
	basicTest({
		name: "second-realm-type-checks-page-changed-constructor",
		js: `
			const RealNode = window.Node;
			const frameLink = () => {
				const frame = document.createElement("iframe");
				document.body.append(frame);
				return frame.contentWindow.document.createElement("a");
			};
			const appended = (value) => {
				const box = document.createElement("div");
				box.append(value);
				return box.firstChild.nodeName;
			};

			window.Node = class {};
			assertEqual(appended(document.createElement("a")), "A", "a node, replaced constructor");
			assertEqual(appended(new window.Node()), "#text", "the page's own class");
			assertEqual(appended(frameLink()), "A", "a node of a later frame");
			delete window.Node;
			assertEqual(appended(document.createElement("a")), "A", "a node, deleted constructor");
			assertEqual(appended(frameLink()), "A", "a node of a later frame, deleted constructor");
			window.Node = RealNode;

			for (const value of [null, undefined, 1, "a", true, {}, () => {}, Object.create(null)]) {
				if (typeof value === "object" && value && !("toString" in value)) value.toString = () => "x";
				assertEqual(appended(value), "#text", "no node: " + typeof value);
			}
		`,
	}),
	basicTest({
		name: "brand-after-hook",
		scramjetOnly: true,
		js: `
			const client = window[Symbol.for("scramjet client global")];
			let refused = false;
			try { client.brand("Blob"); } catch { refused = true; }
			assertEqual(refused, true, "the page may have replaced the constructor by now");
		`,
	}),
];
