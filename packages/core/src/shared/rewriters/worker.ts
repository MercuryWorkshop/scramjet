import { ScramjetContext } from "@/shared";
import { URLMeta } from "@rewriters/url";
import {
	JSON_stringify,
	String_startsWith,
	String_substring,
	TextDecoder_decode,
} from "@/shared/snapshot";

/** A worker's rewritten script, with what it takes to run scramjet before it. */
export function wrapWorker(
	js: string | Uint8Array,
	context: ScramjetContext,
	meta: URLMeta,
	isModule: boolean
): string {
	const ours = context.interface.getWorkerInjectScripts(
		meta,
		isModule,
		(url) => (isModule ? `import "${url}";` : `importScripts("${url}");\n`)
	);
	let script = typeof js === "string" ? js : TextDecoder_decode(js);
	// so that errors name the site's file
	const sourceURL = `\n//# sourceURL=${meta.origin.href}`;

	if (isModule) {
		// on the first line, so that the script's own lines keep their numbers.
		// a `#!` is only a comment at the very start
		if (String_startsWith(script, "#!"))
			script = "//" + String_substring(script, 2);

		return ours + script + sourceURL;
	}

	// a classic script has to stay a script of its own: in one with ours, its
	// `var window` or `const URL` would be declared before ours runs. so it goes
	// in as a string and is imported from a `blob:` URL. what that takes is the
	// browser's own, kept from before ours replaces it, and the block keeps the
	// names out of the script's global scope
	return `{
	const nativeImportScripts = importScripts;
	const nativeRevokeObjectURL = URL.revokeObjectURL;
	const siteScript = ${JSON_stringify(script + sourceURL)};
	const siteScriptURL = URL.createObjectURL(
		new Blob([siteScript], { type: "text/javascript" })
	);
	try {
		${ours}
		nativeImportScripts(siteScriptURL);
	} finally {
		nativeRevokeObjectURL(siteScriptURL);
	}
}`;
}
