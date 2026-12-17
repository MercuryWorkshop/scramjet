import { htmlTest } from "../testcommon.ts";

// `<!--` and `-->` in a classic script are comments, not markup: `<!--` runs
// to the end of its line anywhere, `-->` does at the start of a line. Old
// pages still wrap inline scripts in them, and the script runs as if they
// weren't there. In a string they are just characters, in any script.
// https://tc39.es/ecma262/#sec-html-like-comments

export default [
	htmlTest({
		name: "script-html-comments",
		html: `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body>
<script><!--
function go() { return "went"; }
//--></script>
<script>
<!-- this whole line is a comment, --> included
var afterOpen = "ran";
  --> so is this one
var midLine = 1 <!-- 2;
</script>
<script>
var markup = "<!-- in a string -->";
</script>
<script type="module">
const inModule = "<!-- in a module -->";
assertEqual(typeof go, "function", "a script wrapped in <!-- //--> runs");
assertEqual(go(), "went", "the wrapped script's function works");
assertEqual(afterOpen, "ran", "<!-- comments out only its own line");
assertEqual(midLine, 1, "<!-- in the middle of a line comments out the rest");
assertEqual(markup, "<!-- in a string -->", "<!-- --> in a string is kept");
assertEqual(inModule, "<!-- in a module -->", "and kept in a module too");
pass();
</script>
</body>
</html>`,
	}),
];
