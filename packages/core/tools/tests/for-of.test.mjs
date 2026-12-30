import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { createForOfTransform } from "../for-of-loader.mjs";

const dir = mkdtempSync(join(tmpdir(), "for-of-"));
after(() => rmSync(dir, { recursive: true }));
const file = join(dir, "input.ts").replaceAll(sep, "/");
writeFileSync(
	join(dir, "tsconfig.json"),
	JSON.stringify({
		compilerOptions: { target: "esnext", lib: ["esnext", "dom"], types: [] },
		include: ["*.ts"],
	}),
);
writeFileSync(file, "");
const transform = createForOfTransform(join(dir, "tsconfig.json"));
function compile(code) {
	// a module, so its names don't meet the dom's
	const source = `${code}\nexport {};\n`;
	writeFileSync(file, source);

	return transform(file, source);
}

for (const [operand, setup] of [
	["a Set", "declare const xs: Set<string>;"],
	["Headers", "declare const xs: Headers;"],
	["entries()", "const xs = new Map<string, string>().entries();"],
	["a string", "declare const xs: string;"],
	["a typed array", "declare const xs: Uint8Array;"],
	["a NodeList", "declare const xs: NodeListOf<Element>;"],
	["any", "declare const xs: any;"],
	["array | Set", "declare const xs: string[] | Set<string>;"],
	["an array with a type error", "const xs = missing;"],
]) {
	test(`rejects ${operand}`, () =>
		assert.throws(
			() => compile(`${setup}\nfor (const x of xs) console.log(x);`),
			/input\.ts:2:17: `for\.\.\.of` in core is for arrays only/,
		));
}
test("rejects for await, over an array too", () =>
	assert.throws(
		() => compile("for await (const x of [1, 2]) console.log(x);"),
		/without `await`/,
	));
test("accepts a readonly array", () =>
	assert.match(
		compile("declare const xs: readonly string[];\nfor (const x of xs) x;"),
		/\$sjForOfItems = xs; \$sjForOfIndex < \$sjForOfItems\.length; \$sjForOfIndex\+\+/,
	));
test("sees a type that changed since the last file", () => {
	const loop = "for (const x of xs) console.log(x);";
	compile(`declare const xs: string[]; ${loop}`);
	assert.throws(() => compile(`declare const xs: Set<string>; ${loop}`));
});

// each body logs through `log`, run natively and compiled: same output, and
// compiled the protocol is never touched
for (const [name, code] of Object.entries({
	"continue, break and labels": `
		outer: for (const a of [1, 2, 3, 4]) {
			for (const b of [1, 2, 3]) {
				if (b === 2) continue;
				if (a === 2) continue outer;
				if (a === 4) break outer;
				log(a, b);
			}
		}`,
	"a binding per iteration": `
		const fns: (() => number)[] = [];
		for (let x of [1, 2, 3]) { fns[fns.length] = () => x++; }
		for (const f of fns) log(f(), f());`,
	"a body that declares the same name": `
		for (const x of [1, 2]) { const x = "inner"; log(x); }`,
	"an operand evaluated once": `
		const get = () => { log("get"); return [1, 2]; };
		for (const x of get()) log(x);`,
	"an array that grows, then shrinks": `
		const xs = [1, 2, 3];
		for (const x of xs) {
			log(x);
			if (x === 1) xs[xs.length] = 4;
			if (x === 3) xs.length = 0;
		}`,
	"a variable replaced in the loop": `
		let xs = [1, 2];
		for (const x of xs) { xs = [7, 8, 9]; log(x); }`,
	"short names of the source's own": `
		const $i = "i", $of = "of";
		for (const x of [1, 2]) log(x, $i, $of);`,
	"holes and undefined": `
		for (const x of [1, , undefined, null]) log(x);`,
	"object patterns": `
		for (const { a, b: { c = 5 } } of [{ a: 1, b: {} as { c?: number } }]) log(a, c);`,
	"bodies without braces": `
		for (const x of [1, 2]) if (x === 1) log("one"); else log("other")
		for (const x of [1]) for (const y of [2]) log(x, y)
		log("end")`,
	"a comment before the body": `
		for (const x of [1, 2]) // a
			// b
			log(x);`,
	"return and throw": `
		const f = (xs: number[]) => { for (const x of xs) { if (x > 1) return x; } return 0; };
		log(f([1, 2, 3]), f([]));
		try { for (const x of [1, 2]) throw x; } catch (e) { log(e); }`,
	"a null operand": `
		const xs: number[] = null!;
		try { for (const x of xs) log(x); } catch (e) { log(e instanceof TypeError); }`,
	"loops inside an operand": `
		for (const x of (() => { const out: number[] = []; for (const y of [1, 2]) out[out.length] = y * 2; return out; })())
			log(x);`,
})) {
	test(`runs the same: ${name}`, () => {
		const source = `declare const log: (...args: unknown[]) => void;${code}`;
		const compiled = compile(source);
		assert.equal(compiled.split("\n").length - 2, source.split("\n").length);
		const parse = (code) =>
			new Function("log", stripTypeScriptTypes(code).replace("export {};", ""));
		const logger = (out) =>
			function () {
				// by index: the protocol is counted while the compiled one runs
				const args = [];
				for (let i = 0; i < arguments.length; i++) args[i] = arguments[i];
				out[out.length] = args;
			};

		const expected = [];
		parse(source)(logger(expected));
		assert.ok(expected.length > 0);

		const body = parse(compiled);
		const actual = [];
		const iterator = Array.prototype[Symbol.iterator];
		const proto = Object.getPrototypeOf([][Symbol.iterator]());
		const { next } = proto;
		let touched = 0;
		Array.prototype[Symbol.iterator] = function () {
			touched++;
			return Reflect.apply(iterator, this, []);
		};
		proto.next = function () {
			touched++;
			return Reflect.apply(next, this, []);
		};
		try {
			body(logger(actual));
		} finally {
			Array.prototype[Symbol.iterator] = iterator;
			proto.next = next;
		}
		assert.deepEqual(actual, expected);
		assert.equal(touched, 0);
	});
}
test("keeps every statement on its line", () => {
	const out = compile(
		"const xs = [1];\nfor (const x of xs) {\n\tconsole.log(x);\n}\nconst after = 1;",
	).split("\n");
	assert.match(out[2], /console\.log/);
	assert.match(out[4], /const after/);
});
