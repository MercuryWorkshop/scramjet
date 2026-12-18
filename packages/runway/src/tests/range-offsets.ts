import { basicTest } from "../testcommon.ts";

/**
 * `startOffset` and `endOffset` are intercepted on AbstractRange (see
 * `client/dom/fragments.ts`), but the containers they are measured in may be
 * declared on NodeRange instead, and an OpaqueRange has none. Only a Chromium
 * with that layout exercises it - point RUNWAY_CHROMIUM at one.
 */
export default [
	basicTest({
		name: "range-offsets-text-static-selection",
		js: `
			document.body.insertAdjacentHTML("beforeend", "<div id=ed contenteditable>hello <b>world</b></div>");
			const t = document.getElementById("ed").firstChild;

			const r = document.createRange();
			r.setStart(t, 1);
			r.setEnd(t, 4);
			assertEqual(r.startOffset + "," + r.endOffset, "1,4", "Range offsets in a Text");

			const el = document.createRange();
			el.selectNodeContents(document.getElementById("ed"));
			assertEqual(el.startOffset + "," + el.endOffset, "0,2", "Range offsets in an element");

			const s = new StaticRange({ startContainer: t, startOffset: 2, endContainer: t, endOffset: 5 });
			assertEqual(s.startOffset + "," + s.endOffset, "2,5", "StaticRange offsets");

			// a selection set from a Range's own boundary
			const sel = getSelection();
			sel.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
			assertEqual(sel.getRangeAt(0).startOffset + "," + sel.getRangeAt(0).endOffset, "1,4", "selection range offsets");

			const g = Object.getOwnPropertyDescriptor(AbstractRange.prototype, "startOffset").get;
			let threw = "";
			try { g.call({}); } catch (e) { threw = e.constructor.name; }
			assertEqual(threw, "TypeError", "a non-range receiver still throws");
		`,
	}),
	basicTest({
		name: "range-offsets-in-script-text",
		js: `
			const script = document.createElement("script");
			script.type = "text/plain";
			script.text = "location.href";
			const live = document.createElement("script");
			live.text = "window.__x = location.href";
			document.body.append(script, live);

			const r = document.createRange();
			r.selectNodeContents(live.firstChild);
			assertEqual(r.startOffset + "," + r.endOffset, "0," + "window.__x = location.href".length, "offsets count the page's text, not the rewritten code");
		`,
	}),
	basicTest({
		name: "range-offsets-opaque-range",
		js: `
			const input = document.createElement("input");
			input.value = "hello world";
			document.body.append(input);
			if (typeof input.createValueRange !== "function") return;

			const r = input.createValueRange(2, 7);
			assertEqual(r.startOffset + "," + r.endOffset + "," + r.collapsed, "2,7,false", "OpaqueRange offsets");
		`,
	}),
];
