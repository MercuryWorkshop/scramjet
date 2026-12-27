import { serverTest } from "../../testcommon.ts";

// client/shared/sourcemaps.ts undoes the rewrite of a function's source when
// the page stringifies it. Pages compare that text, and build workers and
// scripts out of it, so it has to be what was written, to the character.
// https://tc39.es/ecma262/#sec-function.prototype.tostring

/**
 * A function as written, `§` marking where text can go in it, and how to get
 * at it when it is not an expression by itself.
 */
type Sample = string | { text: string; wrap: (text: string) => string };

const inObject = (text: string): Sample => ({
	text,
	wrap: (t) => `member({ ${t} })`,
});
const inClass = (text: string): Sample => ({
	text,
	wrap: (t) => `member((class { ${t} }).prototype)`,
});
const inStatic = (text: string): Sample => ({
	text,
	wrap: (t) => `member(class { static ${t} }, true)`,
});

const SAMPLES: Sample[] = [
	// a rewrite that ends where the function does
	"(o, k) =>§ o[k]",
	"(o, k) =>§ o[k]()",
	"(o, k) =>§ o[k](1)",
	"(o, k) =>§ o.p[k]",
	"(o, k) =>§ o?.[k]",
	"(o, k) =>§ o?.[k]?.()",
	"(o, k) =>§ o.a?.b.location()",
	"(f) =>§ f?.()",
	"(f) =>§ (0, f)()",
	"(o, k) =>§ (o[k])",
	"(o, k) =>§ o[k]++",
	"(o, k) =>§ delete o[k]",
	"(o, k) =>§ new o[k]",
	"(o, k) =>§ new o[k]()",
	"() =>§ location",
	"() =>§ (location)",
	"() =>§ location.href",
	"() =>§ window.location",
	"() =>§ top",
	"() =>§ typeof location",
	"() =>§ [location, top][0]",
	"() =>§ `${location}`",
	"() =>§ (location = '#a')",
	"() =>§ location = '#a'",
	"() =>§ eval('1')",
	"() =>§ postMessage('a', '*')",
	"() =>§ import('./a.js')",
	"() =>§ ({ location })",
	"(o, x) =>§ ({ location: x } = o)",
	"async (o, k) =>§ await o[k]",
	// functions in functions, ending together
	"(o) => (k) =>§ o[k]",
	"(o) => (k) => () =>§ o[k]()",
	"(o, k) => function () {§ return o[k] }",
	"(o, k) => class { m() {§ return o[k] } }",
	"(o, k) => (function () {§ return o[k] })()",
	"(o, k = () => o[k]) =>§ k()",
	"(o, k) =>§ o[(() => o[k])()]",
	// and those that do not
	"function (o, k) {§ return o[k] }",
	"function (o, k) {§ return o[k] + o[k] + o[k]() }",
	"function f(o, k = o[location]) {§ return k }",
	"function f(a = function () { return location }, b = () => top) {§ return a() }",
	"function ({ location, ...rest }) {§ return rest }",
	"function ({ location: x, ['top']: y }) {§ return x }",
	"function ({ a: { location } } = {}, [top] = []) {§ return top }",
	"({ location }) =>§ location",
	"({ a, ...rest }) =>§ rest",
	"function* (o, k) {§ yield* o[k]() }",
	"async function* (o, k) {§ for await (const x of o[k]) yield x[k] }",
	"async function (o) {§ await import('./a.js'); }",
	"function (o, k) {§ var { location, [k]: x } = o; return location }",
	"function (o, k) {§ for (var location in o) o[k] = location }",
	"function (o, k) {§ for (const [location] of o) o[k](location) }",
	"function (o, k) {§ try { o[k]() } catch (e) { return e[k] } }",
	"function (o, k) {§ with (o) { return location } }",
	"function () {§ return function (o, k) { return () => o[k] } }",
	"function () {§}",
	"() => {§}",
	"function () {§ a\n(b)\n;location\n}",
	// a rewrite where the function starts
	inObject("[k](o) {§ return o[k] }"),
	inObject("['location'](o) {§ return o[k] }"),
	inObject("location(o) {§ return o[k] }"),
	inObject("get location() {§ return location }"),
	inObject("get [k]() {§ return location }"),
	inObject("set [k](v) {§ location[k] = v }"),
	inObject("async *[k](o) {§ yield o[k] }"),
	inClass("[k](o) {§ return o[k] }"),
	inClass("location(o) {§ return super.location(o[k]) }"),
	inClass("get location() {§ return location }"),
	inClass("set [k](v) {§ super[k] = v }"),
	inStatic("[k](o) {§ return o[k] }"),
	inStatic("get location() {§ return location }"),
	inStatic("async location() {§ return location }"),
	// what surrounds a function is not its own
	{ text: "(o, k) =>§ o[k]", wrap: (t) => `same(${t})` },
	{ text: "(o, k) =>§ o[k]", wrap: (t) => `box[(${t}, 'same')](${t})` },
	{ text: "function (o, k) {§ return o[k] }", wrap: (t) => `box[k](${t})` },
	{ text: "function (o, k) {§ return o[k] }", wrap: (t) => `(0, same)(${t})` },
	{ text: "(o, k) =>§ o[k]", wrap: (t) => `({ f: ${t}, location }).f` },
	{ text: "(o, k) =>§ o[k]", wrap: (t) => `[location, ${t}, location][1]` },
	{ text: "(o, k) =>§ o[k]", wrap: (t) => `(class { f = ${t}; }, ${t})` },
	// classes
	"class {§ m(o, k) { return o[k] } }",
	"class {§ constructor() { this[location] = top } get location() { return location } }",
	"class extends (location, Object) {§ m(o, k) { return o[k] } }",
	"class { [k] =§ location; m() {} }",
	"class {§ x = location }",
	"class {§ static x = location; static y = [top] }",
	"class {§ static { box[k](location) } }",
	"class {§ x = () => location[k] }",
	"class extends (location, Object) {§}",
	"class { ['location'] =§ 1 }",
	"class {§}",
];

/** 1, 2, 3 and 4 bytes of UTF-8, the last of which is two in a string */
const FILLERS = ["", "x", "é", "漢", "😀", "aé漢😀".repeat(9)];

const written = (sample: Sample, filler: string) => {
	const { text, wrap } =
		typeof sample === "string"
			? { text: sample, wrap: (t: string) => `(${t})` }
			: sample;
	const source = text.replace("§", filler && `/*${filler}*/ "${filler}";`);
	// where a string is no statement, the comment is enough
	const fits =
		!text.includes("=>§") && !text.includes("=§") && !/class.*{§/.test(text);
	const out = fits ? source : text.replace("§", filler && `/*${filler}*/`);

	return { text: out, expr: wrap(out) };
};

/** ASCII, so that no decoding can change what is expected */
const literal = (text: string) =>
	JSON.stringify(text).replace(
		/[^\x20-\x7e]/g,
		(c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")
	);

const HELPERS = `
	var k = "same";
	var same = (x) => x;
	var box = { same };
	var bad = [];
	var checked = 0;
	function member(object, own) {
		for (const key of Reflect.ownKeys(object)) {
			if (["constructor", "length", "name", "prototype"].includes(key)) continue;
			const d = Object.getOwnPropertyDescriptor(object, key);
			return d.value || d.get || d.set;
		}
	}
	function check(expected, fn, how) {
		checked++;
		const got = Function.prototype.toString.call(fn);
		if (got !== expected) bad.push((how || "") + JSON.stringify(expected) + " gave " + JSON.stringify(got));
	}
	function report(expected) {
		assertEqual(bad.slice(0, 5).join("\\n") + (bad.length > 5 ? "\\n+" + (bad.length - 5) : ""), "", bad.length + " of " + checked);
		assertEqual(checked, expected, "every sample was looked at");
	}
`;

/** Every sample with every filler before, inside and after it. */
function everySample(fillers = FILLERS, samples = SAMPLES) {
	const lines: string[] = [];
	for (const filler of fillers) {
		for (const sample of samples) {
			const { text, expr } = written(sample, filler);
			lines.push(
				`/*${filler}*/ check(${literal(text)}, ${expr}); "${filler}";`
			);
		}
	}
	// and in functions of their own, two to each
	for (let i = 0; i + 1 < samples.length; i++) {
		const filler = fillers[i % fillers.length];
		const a = written(samples[i], filler);
		const b = written(samples[i + 1], filler);
		const outer = `function () { /*${filler}*/ return [${a.expr}, ${b.expr}] }`;
		lines.push(
			`{ const f = ${outer}; check(${literal(outer)}, f);`,
			`const [a, b] = f(); check(${literal(a.text)}, a); check(${literal(b.text)}, b); }`
		);
	}

	return {
		js: lines.join("\n"),
		count: fillers.length * samples.length + (samples.length - 1) * 3,
	};
}

function sourceTest(
	name: string,
	html: string,
	files: Record<string, { type: string; body: string | Buffer }> = {}
) {
	return serverTest({
		name: `function-source-${name}`,
		autoPass: true,
		start: async (server) => {
			server.on("request", (req, res) => {
				const file =
					req.url === "/"
						? { type: "text/html; charset=utf-8", body: html }
						: files[req.url!];
				res.writeHead(file ? 200 : 404, {
					"content-type": file?.type ?? "text/plain",
				});
				res.end(file?.body);
			});
		},
	});
}

const UTF8 = "text/javascript; charset=utf-8";
const page = (body: string) =>
	`<!doctype html><script>${HELPERS}</script>${body}`;
const finish = (count: number) =>
	`<script>addEventListener("load", () => runTest(async () => report(${count}), true));</script>`;

const every = everySample();
// `with`, and the names strict code may not bind, have no place in a module
const strict = everySample(
	FILLERS,
	SAMPLES.filter((s) => !(typeof s === "string" && s.includes("with (")))
);
// what windows-1252 has: each is one byte, and one that no UTF-8 starts with or
// that starts a sequence the next byte does not go on with
const latin = everySample(["", "é", "ö", "ñü", "ÿ"]);

const lone = everySample(["\ud800", "\udc00x", "😀\ud83d"]);

export default [
	sourceTest(
		"script",
		page(`<script src="/s.js"></script>${finish(every.count)}`),
		{ "/s.js": { type: UTF8, body: every.js } }
	),
	sourceTest(
		"module",
		page(`<script type="module" src="/s.js"></script>${finish(strict.count)}`),
		{ "/s.js": { type: UTF8, body: strict.js } }
	),
	sourceTest(
		"inline",
		page(`<script>${every.js}</script>${finish(every.count)}`)
	),
	// a script file's bytes are its own encoding's
	sourceTest(
		"windows-1252",
		page(`<script src="/s.js"></script>${finish(latin.count)}`),
		{
			"/s.js": {
				type: "text/javascript; charset=windows-1252",
				body: Buffer.from(latin.js, "latin1"),
			},
		}
	),
	sourceTest(
		"eval",
		page(`<script>
			(0, eval)(${literal(every.js)});
			new Function(${literal(every.js)})();
		</script>${finish(every.count * 2)}`)
	),
	// a lone surrogate is one code unit whatever becomes of it on the way
	sourceTest(
		"lone-surrogate",
		page(`<script>
			const checkAsIs = check;
			check = (expected, fn) => {
				checked++;
				const got = String(fn).toWellFormed();
				if (got !== expected.toWellFormed()) bad.push(JSON.stringify(expected) + " gave " + JSON.stringify(got));
			};
			(0, eval)(${literal(lone.js)});
		</script>${finish(lone.count)}`)
	),
	// the parser makes each CRLF one character
	sourceTest(
		"inline-crlf",
		page(`<script>
			const f = (o, k) => {\r\n\treturn o[k]\r\n\t\t+ o[k]\r\n};\r\n
			check("(o, k) => {\\n\\treturn o[k]\\n\\t\\t+ o[k]\\n}", f);
			const g = (o, k) =>\r\n\to[k];
			check("(o, k) =>\\n\\to[k]", g);
		</script>${finish(2)}`)
	),
	sourceTest("crlf", page(`<script src="/s.js"></script>${finish(1)}`), {
		"/s.js": {
			type: UTF8,
			body: `check("(o, k) =>\\r\\n\\to[k]\\r\\n\\t\\t+ o[k]", (o, k) =>\r\n\to[k]\r\n\t\t+ o[k]);`,
		},
	}),
	// a byte order mark is not a character of the script, but is one in it
	sourceTest("bom", page(`<script src="/s.js"></script>${finish(2)}`), {
		"/s.js": {
			type: UTF8,
			body: `\ufeffcheck("(o, k) =>\\ufeff o[k]", (o, k) =>\ufeff o[k]);
				check("(o, k) => o\\ufeff[k](1)", (o, k) => o\ufeff[k](1));`,
		},
	}),
	sourceTest(
		"worker",
		page(`<script>
			const from = (fn) => new Promise((resolve) => {
				const worker = new Worker(URL.createObjectURL(new Blob(["postMessage((" + fn + ")({ a: '1' }, 'a'))"])));
				worker.onmessage = (e) => resolve(e.data);
				worker.onerror = (e) => { e.preventDefault(); resolve("error: " + e.message); };
			});
			runTest(async () => {
				assertEqual(await from((o, k) => o[k]), "1", "an arrow");
				assertEqual(await from((o, k) => o[k].toString()), "1", "an arrow ending in a call");
				assertEqual(await from(function (o, k) { return "é" + o[k] + o[k]; }), "é11", "an accent");
				assertEqual(await from(function (o, k) { return "éèêëàâäôöûüç" + o[k] + "😀" + o[k]; }), "éèêëàâäôöûüç1😀1", "many");
			}, true);
		</script>`)
	),
];
