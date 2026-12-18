import { incumbenceTest } from "../../incumbence.ts";
import { serverTest } from "../../testcommon.ts";

// `pst` registration defers hashing a script's own top-level frame until a
// stack walk meets a frame of the same name (#156). These pin that the lookup
// still finds the realm, and that a page's array setters or stack formatters
// can neither see a registration nor stop one.

// --- H1: lookups through code whose script name isn't the document's -------
// postMessage's source is the incumbent, so a frame callback run by the top's
// timer is attributed to the frame by a stack walk (the `settimeout-cb` row)
const pmTop = `addEventListener('message', function (e) {
	__report(e.source === frames[0] ? 'frame' : e.source === window ? 'top' : 'unknown');
})`;
const pm = `__top.postMessage('ping', '*')`;
const h1 = [
	["plain", `parent.setTimeout(function () { ${pm} })`],
	["eval", `parent.setTimeout(eval("(function () { ${pm} })"))`],
	[
		"eval-sourceurl",
		`parent.setTimeout(eval("(function () { ${pm} })\\n//# sourceURL=z.js"))`,
	],
	[
		"function-sourceurl",
		`parent.setTimeout(new Function("${pm}\\n//# sourceURL=y.js"))`,
	],
	[
		// over 64 registrations under the callback's name before the lookup
		"eval-loop-after",
		`var cb = eval("(function () { ${pm} })\\n//# sourceURL=w.js"); for (var i = 0; i < 100; i++) eval("0\\n//# sourceURL=w.js"); parent.setTimeout(cb)`,
	],
	[
		"eval-loop-before",
		`for (var i = 0; i < 100; i++) eval("0"); parent.setTimeout(eval("(function () { ${pm} })"))`,
	],
].map(([name, frame]) =>
	incumbenceTest({
		name: `pst-deferred-pm-${name}`,
		docs: { top: pmTop, frame },
		expect: "frame",
	})
);

// --- page-controlled arrays and stack formatters ----------------------------
const page = (name: string, body: string) =>
	serverTest({
		name,
		start: async (server) => {
			server.on("request", (req, res) => {
				res.writeHead(200, { "Content-Type": "text/html" });
				if (req.url!.startsWith("/child")) {
					res.end(`<!doctype html><script>parent.postMessage('ready', '*');
//# sourceURL=child.js
</script>`);
					return;
				}
				res.end(`<!doctype html>${body}`);
			});
		},
	});

const codex = [
	// an inherited index setter sees the registration
	page(
		"pst-deferred-array-index-setter",
		`<script>
window.seen = "none";
for (let k = 0; k < 64; k++) Object.defineProperty(Array.prototype, k, {
	configurable: true,
	set(v) {
		if (Array.isArray(v) && v[0] && typeof v[0].getScriptHash === "function") seen = "callsite";
		Object.defineProperty(this, k, { value: v, writable: true, configurable: true, enumerable: true });
	},
});
</script><script>
for (let k = 0; k < 64; k++) delete Array.prototype[k];
runTest(async () => { assertConsistent("seen", seen); }, true);
</script>`
	),
	// a formatter that renames frames, then a child's postMessage
	page(
		"pst-deferred-renaming-formatter-source",
		`<script>
Object.defineProperty(Error, "prepareStackTrace", {
	configurable: true,
	value(_e, sites) {
		for (const s of sites) Object.defineProperty(s, "getScriptNameOrSourceURL", { value: () => "redacted.js" });
		return sites;
	},
});
runTest(async () => {
	const ok = await new Promise((r) => {
		addEventListener("message", (e) => { if (e.data === "ready") r(e.source === frames[0]); });
		document.documentElement.appendChild(Object.assign(document.createElement("iframe"), { src: "/child" }));
	});
	assertConsistent("source-is-child", ok);
}, true);
</script>`
	),
	// a formatter returning records whose name is a string
	page(
		"pst-deferred-record-formatter",
		`<script>
window.ran = false;
Object.defineProperty(Error, "prepareStackTrace", {
	configurable: true,
	value(_e, sites) {
		return sites.map((s) => ({ getScriptNameOrSourceURL: s.getScriptNameOrSourceURL() || "anonymous" }));
	},
});
</script><script>ran = true;</script><script>
delete Error.prepareStackTrace;
runTest(async () => { assertConsistent("second-script-ran", ran); }, true);
</script>`
	),
	// wrappers that expire, then 64 more registrations under their name
	page(
		"pst-deferred-expired-wrapper",
		`<script>
let active = true;
Object.defineProperty(Error, "prepareStackTrace", {
	configurable: true,
	value(_e, sites) {
		return sites.map((s) => ({
			getScriptNameOrSourceURL() { return s.getScriptNameOrSourceURL(); },
			getScriptHash() { if (!active) throw Error("expired"); return s.getScriptHash(); },
		}));
	},
});
const code = "1\\n//# sourceURL=repeat.js";
eval(code);
delete Error.prepareStackTrace;
active = false;
let result = "completed";
try { for (let i = 0; i < 64; i++) eval(code); } catch (e) { result = String(e && e.message); }
runTest(async () => { assertConsistent("result", result); }, true);
</script>`
	),
];

const round2 = [
	// a formatter that wraps frames and forwards their methods
	page(
		"pst-deferred-forwarding-formatter-source",
		`<script>
Object.defineProperty(Error, "prepareStackTrace", {
	configurable: true,
	value(_e, sites) {
		return sites.map((s) => ({
			getScriptHash: () => s.getScriptHash(),
			getScriptNameOrSourceURL: () => s.getScriptNameOrSourceURL(),
		}));
	},
});
runTest(async () => {
	const ok = await new Promise((r) => {
		addEventListener("message", (e) => { if (e.data === "ready") r(e.source === frames[0]); });
		document.documentElement.appendChild(Object.assign(document.createElement("iframe"), { src: "/child" }));
	});
	assertConsistent("source-is-child", ok);
}, true);
</script>`
	),
	// a setter for the script's own hash, installed after registration
	page(
		"pst-deferred-scripthashes-setter",
		`<script>
let hits = 0;
Object.defineProperty(Error, "prepareStackTrace", { configurable: true, value: (_e, sites) => sites });
const hash = new Error().stack[0].getScriptHash();
delete Error.prepareStackTrace;
Object.defineProperty(Object.prototype, hash, { configurable: true, set() { hits++; } });
addEventListener("message", () => {});
postMessage("ping", "*");
delete Object.prototype[hash];
runTest(async () => { assertConsistent("hits", hits); }, true);
</script>`
	),

	// a forwarding formatter that redacts names
	page(
		"pst-deferred-redacting-wrapper-source",
		`<script>
Object.defineProperty(Error, "prepareStackTrace", {
	configurable: true,
	value(_e, sites) {
		return sites.map((s) => ({
			getScriptHash: () => s.getScriptHash(),
			getScriptNameOrSourceURL: () => "redacted.js",
		}));
	},
});
runTest(async () => {
	const ok = await new Promise((r) => {
		addEventListener("message", (e) => { if (e.data === "ready") r(e.source === frames[0]); });
		document.documentElement.appendChild(Object.assign(document.createElement("iframe"), { src: "/child" }));
	});
	assertConsistent("source-is-child", ok);
}, true);
</script>`
	),
	// a lookup asks a page's frame for nothing but what it always asked
	page(
		"pst-deferred-wrapper-name-not-read",
		`<script>
let reads = 0;
Object.defineProperty(Error, "prepareStackTrace", {
	configurable: true,
	value(_e, sites) {
		return sites.map((s) => ({
			getScriptHash: () => s.getScriptHash(),
			getScriptNameOrSourceURL() { reads++; return s.getScriptNameOrSourceURL(); },
		}));
	},
});
addEventListener("message", () => {});
postMessage("ping", "*");
delete Error.prepareStackTrace;
runTest(async () => { assertConsistent("reads", reads); }, true);
</script>`
	),
];

export default [...h1, ...codex, ...round2];
