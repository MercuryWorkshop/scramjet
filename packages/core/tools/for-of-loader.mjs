/**
 * In `packages/core/src/**`, `for...of` is for arrays only, and compiles to an
 * indexed loop:
 *
 *   for (const key of keys) use(key);
 *
 *   for (let $sjForOfIndex = 0, $sjForOfItems = keys; $sjForOfIndex < $sjForOfItems.length; $sjForOfIndex++) {
 *     const key = $sjForOfItems[$sjForOfIndex];
 *     use(key);
 *   }
 *
 * A native `for...of` finds its iterator through `Array.prototype` and
 * `%ArrayIteratorPrototype%`, both of which the page can write to. The indexed
 * loop looks nothing up there.
 *
 * On a `Set` or a `Headers` it would silently run zero times. So typescript is
 * asked for the type of each operand, and anything but an array fails the
 * build. The check and the rewrite are one step on purpose: no loop can get one
 * without the other.
 *
 * When it fails, look at the data first: a `Set` that is only looped over should
 * be an array. One that has to be a `Set`, a `Map` or a `Headers` has a
 * `forEach`; a string, a typed array or a platform list takes a classic loop.
 *
 * Only the loop itself is safe: `for (const [k, v] of entries)` still
 * destructures each entry through the page's iterator, which the
 * `no-unsafe-iteration` lint rule reports.
 *
 * Every edit stays on its line, so line numbers don't change.
 */
import { join, sep } from "node:path";
import ts from "typescript";

const CORE = join(import.meta.dirname, "..");

/** `transform(file, source)` for the files of one tsconfig. */
export function createForOfTransform(configFile) {
	const { fileNames, options } = ts.getParsedCommandLineOfConfigFile(
		configFile,
		{},
		ts.sys
	);
	const host = ts.createCompilerHost(options, true);
	const { getSourceFile } = host;
	let program;

	return function transform(file, source) {
		if (program?.getSourceFile(file)?.text !== source) {
			// the first file, or one that changed in watch mode: only that one is
			// parsed again, which takes 50 ms where all of core takes 2 s
			host.getSourceFile = (name, ...rest) =>
				(name !== file && program?.getSourceFile(name)) ||
				getSourceFile(name, ...rest);
			program = ts.createProgram(fileNames, options, host, program);
		}
		const sf = program.getSourceFile(file);
		const checker = program.getTypeChecker();

		const edits = [];
		const visit = (node) => {
			if (ts.isForOfStatement(node)) rewrite(node);
			ts.forEachChild(node, visit);
		};
		const rewrite = (loop) => {
			const { initializer, expression, statement } = loop;
			const type = checker.getTypeAtLocation(expression);
			if (loop.awaitModifier || !checker.isArrayType(type)) {
				const { line, character } = sf.getLineAndCharacterOfPosition(
					expression.getStart(sf)
				);
				throw new Error(
					`${file}:${line + 1}:${character + 1}: \`for...of\` in core is for arrays only, without \`await\`, and this is \`${checker.typeToString(type)}\`. If it is only looped over, make it an array (see tools/for-of-loader.mjs)`
				);
			}
			edits.push(
				{
					start: loop.getStart(sf),
					end: expression.getStart(sf),
					text: "for (let $sjForOfIndex = 0, $sjForOfItems = ",
				},
				{
					start: expression.getEnd(),
					end: statement.getFullStart(),
					text: `; $sjForOfIndex < $sjForOfItems.length; $sjForOfIndex++) { ${initializer.getText(sf)} = $sjForOfItems[$sjForOfIndex];`,
				},
				{ start: statement.getEnd(), end: statement.getEnd(), text: " }" }
			);
		};
		visit(sf);

		let out = source;
		for (const edit of edits.sort((a, b) => b.start - a.start)) {
			out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
		}

		return out;
	};
}

const transform = createForOfTransform(join(CORE, "tsconfig.json"));

export default function forOfLoader(source) {
	const file = this.resourcePath;
	if (!file.startsWith(join(CORE, "src") + sep)) return source;

	return transform(file, source);
}
