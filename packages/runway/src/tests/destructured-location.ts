import { basicTest, htmlTest } from "../testcommon.ts";

// `var { location: a } = window` reads the property `location` and binds `a`.
// Only a variable that is itself called `location` goes through
// $scramjet$temploc, whatever the property is called.
//
// One statement to a test: a `var` that does declare $scramjet$temploc is
// hoisted, and hides that another one uses it without declaring it.

const forms: Record<string, string> = {
	"var-key": `var { location: a } = window; check(a.pathname);`,
	"var-key-nested": `var { location: { pathname: a } } = window; check(a);`,
	"var-key-default": `var { location: a = 1 } = window; check(a.pathname);`,
	"var-string-key": `var { "location": a } = window; check(a.pathname);`,
	"var-in-function": `(function () { var { location: a } = window; check(a.pathname); })();`,
	"var-after-declarator": `var z = 1, { location: a } = window, y = 2; check(a.pathname); assertEqual(z + y, 3);`,
	"var-for": `for (var { location: a } = window, i = 0; i < 1; i++) check(a.pathname);`,
	"var-for-of": `for (var { location: a } of [window]) check(a.pathname);`,
	"var-for-of-block": `for (var { location: a } of [window]) { check(a.pathname); }`,
	"var-plain-object": `var { location: a } = { location: "/a" }; assertEqual(a, "/a"); check(location.pathname);`,
	let: `let { location: a } = window; check(a.pathname);`,
	const: `const { location: a } = window; check(a.pathname);`,
	assignment: `var a; ({ location: a } = window); check(a.pathname);`,
	"assignment-nested": `var a; ({ location: { pathname: a } } = window); check(a);`,
	"assignment-string-key": `var a; ({ "location": a } = window); check(a.pathname);`,
};

export default [
	...Object.entries(forms).map(([name, js]) =>
		basicTest({
			name: `destructured-location-${name}`,
			js: `
				let checked = 0;
				const check = (pathname) => {
					assertEqual(pathname, "/", "the page's own pathname");
					checked++;
				};
				${js}
				assertEqual(checked, 1, "the check ran");
			`,
		}),
	),

	// At the top level of a script this `location` is the page's, so the
	// value read is where the page goes.
	htmlTest({
		name: "destructured-location-var-location-to-location",
		html: `
			<script>var { location: location } = { location: "#there" };</script>
			<script>
				runTest(async () => {
					assertEqual(location.hash, "#there");
					assertEqual(location.pathname, "/");
				}, true);
			</script>
		`,
	}),
];
