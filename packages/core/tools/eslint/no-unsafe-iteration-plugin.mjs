/**
 * Array destructuring and spread run the iteration protocol, which goes through
 * two intrinsics a page can replace:
 *
 *   Array.prototype[Symbol.iterator]       writable, configurable
 *   %ArrayIteratorPrototype%.next          writable, configurable
 *
 * That holds even for an array scramjet built itself a line earlier. So either
 * of these, running while page script can have executed, hands the page control
 * of what scramjet believes it read. Reaching the object through
 * `client.native` does not help: the *iteration* never touches the native.
 *
 * `for...of` is not reported. In core it is for arrays only and compiles to an
 * indexed loop, and the build fails on any other operand: see
 * `tools/for-of-loader.mjs`. That covers the loop, not an array pattern in its
 * head, so `for (const [k, v] of entries)` still reports. Destructure an
 * object, or index the entry.
 *
 * Install-time code is not special-cased. It is safe on pristine intrinsics,
 * but an exemption would have to guess at which functions run before page
 * script - `saveNatives`, `hook` and `Intercept` are class methods, not the
 * module's default export, so the obvious "top-level default export" heuristic
 * would miss most of them.
 */

const noUnsafeIterationPlugin = {
	rules: {
		"no-unsafe-iteration": {
			meta: {
				type: "problem",
				docs: {
					description:
						"disallow the iteration protocol on values a page can reach",
				},
				schema: [],
				messages: {
					destructuring:
						"Array destructuring reads the page-replaceable `Array.prototype[Symbol.iterator]`. Index the value instead.",
					spread:
						"Spread reads @@iterator off the value, which the page can replace. Pass an argument list with `Reflect_apply(fn, this, args)`, or build the array by index.",
				},
			},
			create(context) {
				return {
					ArrayPattern(node) {
						context.report({ node, messageId: "destructuring" });
					},
					SpreadElement(node) {
						// `{...obj}` is an object spread, which copies own
						// enumerable properties and never touches @@iterator
						if (node.parent?.type === "ObjectExpression") return;

						context.report({ node, messageId: "spread" });
					},
				};
			},
		},
	},
};

export default noUnsafeIterationPlugin;
