import { ScramjetContext } from "@/shared";
import { URLMeta } from "@rewriters/url";
import {
	String_startsWith,
	String_substring,
	TextDecoder_decode,
} from "@/shared/snapshot";
import { base64Encode } from "@/shared/util";

/** A worker's rewritten script, with what it takes to run scramjet before it. */
export function wrapWorker(
	js: string | Uint8Array,
	context: ScramjetContext,
	meta: URLMeta,
	isModule: boolean
) {
	const script = (script: string) => {
		if (isModule) {
			return `import "${script}";`;
		}
		return `importScripts("${script}");\n`;
	};
	const b64 = (script: string) =>
		`data:text/javascript;charset=utf-8;base64,${base64Encode(script)}`;
	let str = context.interface.getWorkerInjectScripts(meta, isModule, script);

	let rewritten = typeof js === "string" ? js : TextDecoder_decode(js);

	if (isModule) {
		// on the first line, so that the script's own lines keep their numbers.
		// a `#!` is only a comment at the very start
		if (String_startsWith(rewritten, "#!"))
			rewritten = "//" + String_substring(rewritten, 2);
		str += `${rewritten}\n//# sourceURL=${meta.origin.href}`;
	} else {
		// TODO: check if there's already a sourceURL/sourcemap before appending another?
		rewritten += `//# sourceURL=${meta.origin.href}`;
		str += script(b64(rewritten));
	}
	return str;
}
