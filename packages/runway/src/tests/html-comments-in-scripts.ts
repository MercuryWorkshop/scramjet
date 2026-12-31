import { htmlTest } from "../testcommon.ts";

// Old pages hide their scripts from browsers without JavaScript: `<!--` and
// `-->` each comment out a line, and what is between them runs.
// https://tc39.es/ecma262/#sec-html-like-comments
export default [
	htmlTest({
		name: "html-comments-hidden-script",
		html: `
			<script language="javascript">
			<!--
			function setDates() {
				document.search.date.value = "2026-12-31";
			}
			//-->
			</script>
			<body onload="setDates()">
				<form name="search"><input name="date"></form>
				<script>
					addEventListener("load", () => {
						runTest(async () => {
							assertEqual(document.search.date.value, "2026-12-31");
						}, true);
					});
				</script>
			</body>
		`,
	}),
	htmlTest({
		name: "html-comments-in-a-string",
		html: `
			<div id="list"></div>
			<script>
				list.innerHTML = "<p>one</p><!-- ad --><p>two</p>";
				const markup = list.innerHTML;
			</script>
			<script>
				runTest(async () => {
					assertEqual(markup.length, 31, "the comment is still in the string");
					assertEqual(list.childNodes[1].data, " ad ");
				}, true);
			</script>
		`,
	}),
];
