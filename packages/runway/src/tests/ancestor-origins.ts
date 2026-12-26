import { basicTest, multiFrameTest, serverTest } from "../testcommon.ts";

// `location.ancestorOrigins`: the serialized origin of every document a frame
// is nested in, parent first, as a DOMStringList fixed when the Location is
// created. Under the proxy every frame really lives in the proxy's origin, so
// the list has to be rebuilt from the sites' own origins and must never name
// the frames the proxy itself runs in.
//
// The page under test is not always really top-level (natively it can sit in
// the harness's frame), so the length is checked against the frame's depth as
// `parent` reports it rather than against a constant: the list names exactly
// the frames above this one, the ones the test builds first.
//
// https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-location-ancestororigins

/** This frame's list and how many frames `parent` says are above it. */
const PROBE = `
	function ancestorOriginsProbe() {
		let depth = 0;
		for (let w = window; w !== w.parent; w = w.parent) depth++;
		return { list: [...location.ancestorOrigins], depth };
	}
`;

// each frame's script is built in tree order, parent first, so a descendant's
// script can name the origins of the frames above it
let rootOrigin = "";
let middleOrigin = "";

export default [
	multiFrameTest({
		name: "ancestororigins-cross-origin-chain",
		root: {
			js: ({ url }) => {
				rootOrigin = new URL(url).origin;

				return `
					${PROBE}
					const reports = {};
					addEventListener("message", (e) => {
						if (!e.data || !e.data.ancestorOriginsFrame) return;
						reports[e.data.ancestorOriginsFrame] = e.data;
						if (!reports.middle || !reports.leaf) return;

						const own = ancestorOriginsProbe();
						assertEqual(own.list.length, own.depth, "one entry per frame above the root");

						const { middle, leaf } = reports;
						assertEqual(middle.list[0], ${JSON.stringify(rootOrigin)},
							"a cross-origin child names its parent");
						assertEqual(middle.list.length, middle.depth, "and nothing more than what is above it");

						assertDeepEqual(leaf.list.slice(0, 2), [middle.origin, ${JSON.stringify(rootOrigin)}],
							"parent first, then on up, whatever each one's relation to the frame");
						assertEqual(leaf.list.length, leaf.depth, "one entry per frame above the leaf");
						assertDeepEqual(leaf.list.slice(2), own.list, "above the root, the root's own list");
						pass();
					});
				`;
			},
			subframes: [
				{
					id: "middle",
					originid: "middle",
					js: ({ url }) => {
						middleOrigin = new URL(url).origin;

						return `
							${PROBE}
							parent.postMessage({
								ancestorOriginsFrame: "middle",
								origin: location.origin,
								...ancestorOriginsProbe(),
							}, "*");
						`;
					},
					subframes: [
						{
							// same origin as the root, under a cross-origin parent
							id: "leaf",
							originid: "main",
							js: () => `
								${PROBE}
								const expected = [${JSON.stringify(middleOrigin)}, ${JSON.stringify(rootOrigin)}];
								const list = location.ancestorOrigins;
								const depth = ancestorOriginsProbe().depth;
								assertEqual(location.ancestorOrigins, list, "the same list on every read");

								assertEqual(list.length, depth, "length");
								assertEqual(list[0], expected[0], "index 0");
								assertEqual(list[1], expected[1], "index 1");
								assertEqual(list[depth], undefined, "nothing past the end");
								assertEqual(list.item(1), expected[1], "item()");
								assertEqual(list.item(depth), null, "item() past the end is null");
								assertEqual(list.item(-1), null, "item() takes an unsigned long");
								assertEqual(list.item("1"), expected[1], "and converts its argument");
								assert(list.contains(expected[1]), "contains() a listed origin");
								assert(!list.contains(expected[1] + "/"), "contains() is exact");
								assert(1 in list && !(depth in list), "indices are properties");

								const keys = [];
								for (let i = 0; i < depth; i++) keys.push(String(i));
								assertDeepEqual(Object.keys(list), keys, "own keys are the indices");
								const d = Object.getOwnPropertyDescriptor(list, "0");
								assertEqual(d.value, expected[0], "index descriptor value");
								assertEqual(d.writable, false, "indices are read-only");
								assertEqual(d.enumerable, true, "indices are enumerable");
								assertEqual(Object.getOwnPropertyDescriptor(list, String(depth)), undefined,
									"no descriptor past the end");
								assertEqual(JSON.stringify(list), JSON.stringify(Object.assign({}, [...list])),
									"serializes as its indices");
								assertDeepEqual(Array.from(list), [...list], "Array.from");
								assertEqual(Array.prototype.join.call(list), [...list].join(), "array-like");

								assert(list instanceof DOMStringList, "instanceof DOMStringList");
								assertEqual(Object.prototype.toString.call(list), "[object DOMStringList]", "brand");
								assertEqual(DOMStringList.prototype.item.call(list, 0), expected[0],
									"the prototype's item() accepts the list");
								assertEqual(
									Object.getOwnPropertyDescriptor(DOMStringList.prototype, "length").get.call(list),
									depth,
									"the prototype's length getter accepts the list"
								);
								let threw = false;
								try { DOMStringList.prototype.item.call({}, 0); } catch (e) { threw = e instanceof TypeError; }
								assert(threw, "item() still brand checks its receiver");

								list[0] = "https://elsewhere.example";
								assertEqual(list[0], expected[0], "an index cannot be overwritten");
								assertEqual(delete list[0], false, "or deleted");

								const ld = Object.getOwnPropertyDescriptor(location, "ancestorOrigins");
								assertEqual(typeof ld.get, "function", "an accessor");
								assertEqual(ld.set, undefined, "with no setter");
								assertEqual(ld.enumerable, true, "enumerable");
								assertEqual(ld.configurable, false, "unforgeable");

								parent.parent.postMessage({ ancestorOriginsFrame: "leaf", ...ancestorOriginsProbe() }, "*");
							`,
						},
					],
				},
			],
		},
	}),
	serverTest({
		// a sandboxed document's origin is opaque and serializes as "null",
		// which is what a document nested inside it sees for that ancestor
		name: "ancestororigins-sandboxed-ancestor",
		js: `
			${PROBE}
			const own = ancestorOriginsProbe();
			const seen = {};
			addEventListener("message", (e) => {
				if (!e.data || !e.data.ancestorOriginsFrame) return;
				seen[e.data.ancestorOriginsFrame] = e.data;
				if (!seen.outer || !seen.inner) return;
				const { outer, inner } = seen;
				assertDeepEqual(outer.list, [location.origin, ...own.list],
					"the sandboxed frame names its parent");
				assertEqual(outer.list.length, outer.depth, "one entry per frame above it");
				assertDeepEqual(inner.list, ["null", location.origin, ...own.list],
					"its child sees the sandboxed frame as an opaque origin");
				assertEqual(inner.list.length, inner.depth, "one entry per frame above it");
				pass();
			});
			const frame = document.createElement("iframe");
			frame.sandbox = "allow-scripts";
			frame.src = "/outer.html";
			document.body.appendChild(frame);
		`,
		start: async (server) => {
			const page = (name: string, target: string, body = "") =>
				`<!DOCTYPE html><body>${body}<script>${PROBE}
				${target}.postMessage({ ancestorOriginsFrame: "${name}", ...ancestorOriginsProbe() }, "*");
				</script></body>`;
			server.on("request", (req, res) => {
				if (res.headersSent) return;
				const path = (req.url || "/").split("?")[0];
				if (path === "/outer.html") {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(
						page("outer", "parent", '<iframe src="/inner.html"></iframe>')
					);
				} else if (path === "/inner.html") {
					res.writeHead(200, { "Content-Type": "text/html" });
					res.end(page("inner", "parent.parent"));
				}
			});
		},
	}),
	basicTest({
		// the list follows the frame tree, not what the page says about it
		name: "ancestororigins-frame-tree",
		js: `
			// this page, loaded in a frame of its own below
			if (location.search === "?first" || location.search === "?second") return;
			const own = [...location.ancestorOrigins];
			const add = () => document.body.appendChild(document.createElement("iframe"));

			const replaced = add().contentWindow;
			replaced.parent = replaced;
			assertDeepEqual([...replaced.location.ancestorOrigins], [location.origin, ...own],
				"replacing window.parent changes nothing");

			const frame = add();
			const childLocation = frame.contentWindow.location;
			const before = childLocation.ancestorOrigins;
			assertEqual(before.length, own.length + 1, "names this page while attached");
			frame.remove();
			assertEqual(childLocation.ancestorOrigins.length, 0, "empty once the frame is removed");
			assertEqual(before.length, own.length + 1, "the list read before that is unchanged");

			const navigated = add();
			const load = () => new Promise((r) => (navigated.onload = r));
			navigated.src = "/?first";
			await load();
			const firstLocation = navigated.contentWindow.location;
			assertEqual(firstLocation.ancestorOrigins.length, own.length + 1, "a loaded frame");
			navigated.src = "/?second";
			await load();
			assertEqual(firstLocation.ancestorOrigins.length, 0,
				"empty for a document the frame has navigated away from");
			pass();
		`,
	}),
];
