import { basicTest, type Test } from "../testcommon.ts";

// Vue's in-page templates run in a `with` whose object says it has every name.
// The names the rewriter puts there have to reach our helpers all the same
export default (["pst", "stamp", "lazystamp"] as const).map((mode) => {
	const test: Test = basicTest({
		name: `with-claims-every-name-${mode}`,
		js: `
			// all but eval, which is called below
			const o = new Proxy({
				out: {},
				n: 0,
				get count() { return this.n; },
				set count(x) { this.n = x; },
				i: 1,
				items: ["a", "b"],
				top: 3,
				code: "items[i] + top",
				port: { sent: [], postMessage(x) { this.sent.push(x); return this.sent; } },
			}, { has: (_, name) => name !== "eval" });
			function f(o) {
				with (o) {
					out.key = items[i];
					out.top = top;
					count = count + 1;
					port.postMessage(port.postMessage("first").length);
					out.later = () => items[i];
					with (items) out.nested = items[i] + length;
				}
				with (o) out.evaled = eval(code);
			}
			const source = f.toString();
			f(o);

			assertEqual(o.out.key, "b", "a computed key");
			assertEqual(o.out.top, 3, "a bare top is the object's");
			assertEqual(o.n, 1, "a getter and a setter");
			assertEqual(o.port.sent.join(), "first,1", "a method call inside another");
			assertEqual(o.out.later(), "b", "a closure that outlives the with");
			assertEqual(o.out.nested, "b2", "a with in a with");
			assertEqual(o.out.evaled, "b3", "a direct eval");

			const plain = { self() { return this; } };
			with (plain) assertEqual(self(), plain, "an ordinary object is this");
			with (window) assert(getComputedStyle(document.body).display, "a window");
			const frame = document.body.appendChild(document.createElement("iframe"));
			with (frame.contentWindow) {
				assert(getComputedStyle(document.body).display, "a frame's window");
				assertEqual(top, window.top, "a frame's top");
			}
			const fake = new Proxy({}, {
				has: (_, name) => name in frame.contentWindow,
				get: (_, name) => Reflect.get(frame.contentWindow, name),
			});
			with (fake) assertEqual(location, frame.contentWindow.location, "a fake window over a frame's");
			with ("abc") assertEqual(length, 3, "a primitive");
			assert(!source.includes("$scramjet"), "the page gets its own source");
		`,
	});
	test.scramjet = { strategies: { incumbency: mode } };
	return test;
});
