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
	// an embedder's plugin may ask for a type check after the page has started
	basicTest({
		name: "second-realm-late-type-checks",
		scramjetOnly: true,
		js: `
			const client = window[Symbol.for("scramjet client global")];
			const add = () => {
				const frame = document.createElement("iframe");
				document.body.append(frame);
				return frame.contentWindow;
			};
			const isLink = (value) => client.box.instanceof(value, "HTMLAnchorElement");

			// a hooked frame that has moved to the browser's error page
			const gone = document.createElement("iframe");
			document.body.append(gone);
			gone.contentWindow;
			const loaded = new Promise((r) => (gone.onload = r));
			gone.src = "https://nothing.invalid:1/";
			await loaded;
			let readable = true;
			try { void gone.contentWindow.HTMLAnchorElement; } catch { readable = false; }
			assertEqual(readable, false, "its window can't be read");

			const before = add();
			assertEqual(isLink(document.createElement("a")), true, "the page's link");
			assertEqual(isLink(before.document.createElement("a")), true, "a link of a frame from before");
			assertEqual(isLink(add().document.createElement("a")), true, "a link of a frame from after");
			assertEqual(isLink(document.createElement("b")), false, "not a link");
			assertEqual(isLink(window), false, "not a node");
			assertEqual(client.box.instanceof(window, "NoSuchInterface"), false, "no such interface");
		`,
	}),
	basicTest({
		name: "second-realm-late-type-check-uses-cores",
		scramjetOnly: true,
		js: `
			const client = window[Symbol.for("scramjet client global")];
			const RealBlob = window.Blob;
			const RealHeaders = window.Headers;
			delete window.Headers;
			assertEqual(client.box.instanceof(new RealHeaders(), "Headers"), true, "a constructor the page deleted");
			window.Blob = class {};
			const fake = new window.Blob();

			assertEqual(client.box.instanceof(fake, "Blob"), false, "the page's own class");
			assertEqual(client.box.instanceof(new RealBlob(), "Blob"), true, "a real one");

			let refused = false;
			try { client.brand("Blob"); } catch { refused = true; }
			assertEqual(refused, true, "brand() after hook()");
		`,
	}),
];
