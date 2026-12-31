import { basicTest } from "../testcommon.ts";

export default [
	basicTest({
		name: "attribute-selectors-xlink",
		js: `const at = document.createElement("div");
at.innerHTML = '<svg><use xlink:href="#parsed"></use><use></use><a href="/p"></a></svg>';
at.querySelectorAll("use")[1].setAttribute("xlink:href", "#written");
const count = (selector) => at.querySelectorAll(selector).length;
const got = ["[xlink\\\\:href]", '[xlink\\\\:href="#written"]', '[xlink\\\\:href="#parsed"]', "[*|href]", '[href="/p"]', '[HREF="/p"]', "[fn]"].map(count).join();
assertConsistent("matches", got);`,
	}),
];
