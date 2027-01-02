import { htmlTest } from "../testcommon.ts";

// Rules added to a rule, not to the sheet. A URL in one that was not rewritten
// resolves to the proxy's origin.
export default [
	htmlTest({
		name: "css-insert-rule-nested",
		html: `<!doctype html><html><head><style>
			@media all { b { --a: 1 } }
			body { & b { --a: 2 } }
			@keyframes k { from { --a: 3 } }
			#keyframes { animation: k 100s }
		</style></head><body>
<div id="media">x</div><div id="nested">x</div><div id="keyframes">x</div>
<script>
runTest(async () => {
	const [media, style, keyframes] = document.styleSheets[0].cssRules;
	assertEqual(media.insertRule("#media { background: url(/media.png) }"), 0, "index left out");
	assertEqual(style.insertRule("#nested { background: url(/nested.png) }", 1), 1, "index given");
	keyframes.appendRule("from, to { background-image: url(/keyframes.png) }");

	const wanted = ["/keyframes.png", "/media.png", "/nested.png"].map((p) => location.origin + p);
	let loaded = [];
	for (let i = 0; i < 40 && loaded.length < 3; i++) {
		await new Promise((r) => setTimeout(r, 50));
		loaded = performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.endsWith(".png")).sort();
	}
	assertEqual(loaded.join(), wanted.join(), "loaded: " + loaded);

	// a sheet's URLs read back absolute
	const text = (rule) => rule.cssText.replaceAll(location.origin, "");
	assertConsistent("media", text(media.cssRules[0]));
	assertConsistent("nested", text(style.cssRules[1]));
	assertConsistent("keyframes", text(keyframes.cssRules[1]));
	for (const write of [
		() => media.insertRule(""),
		() => media.insertRule("b {}", 9),
		() => style.insertRule("@import 'x'"),
		() => keyframes.appendRule(),
	]) {
		let error = null;
		try { write(); } catch (e) { error = e.name; }
		assertConsistent("error of " + write, error);
	}
}, true);
</script></body></html>`,
	}),
];
