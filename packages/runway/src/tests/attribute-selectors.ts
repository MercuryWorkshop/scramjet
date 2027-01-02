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
	basicTest({
		name: "attribute-selectors-target-case",
		js: `const at = document.createElement("div");
at.innerHTML = '<a target="_blank" href="/x"></a><a target="_BLANK" href="/X"></a><a target="_top i"></a>';
const count = (selector) => at.querySelectorAll(selector).length;
const got = ["[target=_BLANK]", "[target^='_BL']", "[target='_BLANK'i]", "[target='_TOP i']", "[target]", "[href='/X']"].map(count).join();
assertConsistent("matches", got);`,
	}),
	basicTest({
		// neither the quote nor the bracket in a comment opens anything
		name: "attribute-selectors-comments",
		js: `const at = document.createElement("div");
at.innerHTML = '<a href="/x"></a><b></b>';
const count = (selector) => at.querySelectorAll(selector).length;
const got = ["/* it's */ a[href='/x']", "b /* [ */, a[href='/x']", "a[href/**/='/x']", "a[h\\\\72 ef='/x']", "a[href='/* x']"].map(count).join();
assertConsistent("matches", got);`,
	}),
];
