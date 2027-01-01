#[cfg(test)]
mod test {
	use std::fs;

	use crate::{RewriterOptions, rewriter::NativeRewriter};
	use boa_engine::{
		Context, NativeFunction, Source, js_str, js_string,
		object::ObjectInitializer,
		property::{Attribute, PropertyDescriptorBuilder},
	};
	use js::cfg::IncumbencyMode;

	fn create_context() -> Context {
		let mut context = Context::default();

		let window = ObjectInitializer::new(&mut context).build();
		context
			.register_global_property(js_str!("window"), window, Attribute::READONLY)
			.unwrap();
		let top = ObjectInitializer::new(&mut context).build();
		context
			.register_global_property(js_str!("top"), top, Attribute::READONLY)
			.unwrap();
		context
			.global_object()
			.define_property_or_throw(
				js_str!("location"),
				PropertyDescriptorBuilder::new()
					.get(
						NativeFunction::from_copy_closure(|_, _, _| Ok(js_str!("location").into()))
							.to_js_function(context.realm()),
					)
					.set(
						NativeFunction::from_copy_closure(|_, _, _| {
							panic!("fail: window.location got set")
						})
						.to_js_function(context.realm()),
					)
					.build(),
				&mut context,
			)
			.unwrap();

		context
			.register_global_callable(
				js_string!("fail"),
				0,
				NativeFunction::from_copy_closure(|_, _, _| {
					panic!("fail");
				}),
			)
			.unwrap();

		context
			.eval(Source::from_bytes(
				br#"
const self = window;
function $wrap(val) {
	if (val === window || val == "location" || val == top) return "";

    return val;
}

function $prop(prop) {
    if (prop === "location" || prop === "top" || prop === "eval") {
        return "$sj_"+prop
    }
    return prop
}

const $gwrap = $wrap;

function assert(val) {
	if (!val) fail();
}

function $tryset(target, op, value) {
    if (target == "location") return true;
    return false;
}
function $clean() {

}

function check(val) {
    if (val === window || val === top || val === "location") fail();
}
			    "#,
			))
			.unwrap();

		context
	}

	#[test]
	fn google() {
		let source_text = include_str!("../sample/google.js");

		let rewriter = NativeRewriter::default();
		rewriter.rewrite_default(source_text).unwrap();
	}

	/// A bare specifier is the import map's to resolve, in whichever statement
	/// it is written.
	#[test]
	fn module_specifiers() {
		let opts = RewriterOptions {
			prefix: String::from("/scrammedjet/"),
			base: String::from("https://google.com/glorngle/si.js"),
			is_module: true,
			..RewriterOptions::default()
		};

		for statement in [
			"import x from",
			"import",
			"export { x } from",
			"export * from",
			"export * as x from",
		] {
			for (specifier, expected) in [
				("bare", "bare"),
				("@scope/pkg/file.js", "@scope/pkg/file.js"),
				(
					"./a.js",
					"/scrammedjet/https%3A%2F%2Fgoogle.com%2Fglorngle%2Fa.js",
				),
				("/a.js", "/scrammedjet/https%3A%2F%2Fgoogle.com%2Fa.js"),
				(
					"https://b.example/a.js",
					"/scrammedjet/https%3A%2F%2Fb.example%2Fa.js",
				),
			] {
				let rewriter = NativeRewriter::new(&opts);
				let source = format!("{statement} \"{specifier}\";");
				let rewritten = rewriter.rewrite(&source, &opts).unwrap();
				let js = std::str::from_utf8(&rewritten.js).unwrap();
				assert!(
					js.contains(&format!("{statement} \"{expected}\"")),
					"{source} became {js}"
				);
			}
		}
	}

	#[test]
	fn rewrites_after_a_failed_one() {
		let opts = RewriterOptions {
			is_module: true,
			..RewriterOptions::default()
		};
		let rewriter = NativeRewriter::new(&opts);

		rewriter
			.rewrite("top; import \"http://[\";", &opts)
			.unwrap_err();

		let rewritten = rewriter.rewrite("x = location;", &opts).unwrap();
		assert_eq!(
			std::str::from_utf8(&rewritten.js).unwrap(),
			"x = $wrap(location);"
		);
	}

	#[test]
	fn rewrite_tests() {
		let files = fs::read_dir("./tests").unwrap();

		let opts = RewriterOptions {
			prefix: String::from("/scrammedjet/"),
			wrapfn: String::from("$wrap"),
			wrappropertybase: String::from("$sj_"),
			wrappropertyfn: String::from("$prop"),
			callfn: String::from("$call"),
			withfn: String::from("$with"),
			cleanrestfn: String::from("$clean"),
			importfn: String::from("$import"),
			rewritefn: String::from("$rewrite"),
			metafn: String::from("$meta"),
			pushsourcemapfn: String::from("$pushsourcemap"),
			registerrealmfn: String::from("$registerrealm"),
			trysetfn: String::from("$tryset"),
			templocid: String::from("$temploc"),
			tempreceiverid: String::from("$tempreceiver"),
			tempcalleeid: String::from("$tempcallee"),
			tempunusedid: String::from("$tempunused"),

			base: String::from("https://google.com/glorngle/si.js"),
			sourcetag: String::from("glongle1"),
			is_module: false,

			intercept_hidden_errors: false,
			scramtags: false,
			inline_sourcemap: false,
			unchecked_computed_keys: false,
			incumbency: IncumbencyMode::None,
		};

		let mut rewriter = NativeRewriter::new(&opts);

		for file in files.map(|x| x.unwrap()) {
			if !file.path().extension().unwrap().eq_ignore_ascii_case("js") {
				continue;
			}

			let content = fs::read_to_string(file.path()).unwrap();

			let rewritten = rewriter.rewrite(&content, &opts).unwrap();
			println!("{}", std::str::from_utf8(&rewritten.js).unwrap());

			let mut ctx = create_context();

			ctx.eval(Source::from_bytes(rewritten.js.as_slice()))
				.unwrap();

			println!("PASS");

			rewriter.reset();
		}
	}
}
