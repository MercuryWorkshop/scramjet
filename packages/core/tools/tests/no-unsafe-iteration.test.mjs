import assert from "node:assert/strict";
import { test } from "node:test";
import { Linter } from "eslint";
import plugin from "../eslint/no-unsafe-iteration-plugin.mjs";

const linter = new Linter();
function check(code) {
	return linter.verify(code, [
		{
			plugins: { local: plugin },
			rules: { "local/no-unsafe-iteration": "error" },
			languageOptions: { ecmaVersion: 2022, sourceType: "module" },
		},
	]);
}

for (const code of [
	"const [a, b] = pair;",
	"f(...args);",
	"const copy = [...xs];",
	// the loop itself is compiled away, the pattern in its head is not
	"for (const [k, v] of entries) f(k, v);",
]) {
	test(`rejects: ${code}`, () => assert.ok(check(code).length > 0));
}
for (const code of [
	"for (const x of xs) f(x);",
	"for (const { a } of xs) f(a);",
	"for (let i = 0; i < xs.length; i++) f(xs[i]);",
	"const copy = { ...obj };",
	"const { a, b } = obj;",
]) {
	test(`accepts: ${code}`, () => assert.deepEqual(check(code), []));
}
