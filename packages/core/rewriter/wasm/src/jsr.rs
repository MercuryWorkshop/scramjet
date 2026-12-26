use std::error::Error;

use js::{
	RewriteResult, Rewriter,
	cfg::{Config, Flags, UrlRewriter},
};
use js_sys::{Function, Object, Uint8Array, encode_uri_component};
use oxc::allocator::StringBuilder;
use wasm_bindgen::{JsCast, JsValue, prelude::wasm_bindgen};
use web_sys::Url;

use crate::{
	error::{Result, RewriterError},
	 get_obj, get_str, set_obj,
};

// One draw of random bytes per tag, through a getRandomValues taken when the
// module loads: every rewrite makes a tag, and a page can replace `crypto`,
// `String.prototype.replace` and `Uint8Array` by the time a client-side
// rewrite (eval, new Function) asks for one.
#[wasm_bindgen(inline_js = r#"
const random = crypto.getRandomValues.bind(crypto);
const bytes = new Uint8Array(6);
const HEX = "0123456789abcdef";
export function scramtag() {
    random(bytes);
    let tag = "";
    for (let i = 0; i < 6; i++) tag += HEX[bytes[i] >> 4] + HEX[bytes[i] & 15];
    return tag;
}
"#)]
extern "C" {
	pub fn scramtag() -> std::string::String;
}

#[wasm_bindgen(typescript_custom_section)]
const REWRITER_OUTPUT: &'static str = r#"
export type JsRewriterOutput = {
	js: Uint8Array,
	map: Uint8Array,
	scramtag: string,
	errors: string[],
};
"#;

#[wasm_bindgen]
extern "C" {
	#[wasm_bindgen(typescript_type = "JsRewriterOutput")]
	pub type JsRewriterOutput;
}


/// The body of a JSON string literal, the way `JSON.stringify` writes it.
fn json_escape(value: &str) -> std::string::String {
	let mut escaped = std::string::String::with_capacity(value.len());
	for c in value.chars() {
		match c {
			'"' => escaped.push_str("\\\""),
			'\\' => escaped.push_str("\\\\"),
			c if (c as u32) < 0x20 => {
				escaped.push_str(&std::format!("\\u{:04x}", c as u32))
			}
			c => escaped.push(c),
		}
	}
	escaped
}

pub struct WasmUrlRewriter(Function);

impl UrlRewriter for WasmUrlRewriter {
	fn rewrite(
		&self,
		_cfg: &Config,
		flags: &Flags,
		url: &str,
		builder: &mut StringBuilder,
		module: bool,
	) -> std::result::Result<(), Box<dyn Error + Sync + Send>> {
		let url: std::string::String = Url::new_with_base(url, &flags.base)
			.map_err(RewriterError::from)?
			.href();

		// the fragment goes after the query, as it was written, the same way
		// `rewriteUrl` puts it - so `import "./m.js#a"` and `import("./m.js#a")`
		// load the one module, as they do natively. A module's identity is its
		// URL fragment and all. The serializer percent-encodes every other `#`,
		// so the first is the delimiter
		let (without_fragment, fragment) = match url.find('#') {
			Some(index) => url.split_at(index),
			None => (url.as_str(), ""),
		};

		let mut rewritten = self
			.0
			.call1(&JsValue::NULL, &without_fragment.into())
			.map_err(RewriterError::from)?
			.as_string()
			.ok_or_else(|| RewriterError::not_str("url rewriter output"))?;

		if module {
			// TODO: keep this in sync with QP.isModule or find a way to make this use the real rewriteUrl function
			// the same blob `rewriteUrl` puts on a module: the document's or
			// worker's origin, whichever module imports it, so a module's URL
			// is the same from every importer and from the import map
			let initiator = if flags.initiator_origin.is_empty() {
				Url::new(&flags.base).map_err(RewriterError::from)?.origin()
			} else {
				flags.initiator_origin.clone()
			};
			let params = std::format!(
				"{{\"isModule\":\"module\",\"initiatorOrigin\":\"{}\"}}",
				json_escape(&initiator)
			);
			let encoded: std::string::String = self
				.0
				.call1(&JsValue::NULL, &params.into())
				.map_err(RewriterError::from)?
				.as_string()
				.ok_or_else(|| RewriterError::not_str("url rewriter output"))?;
			let encoded: std::string::String = encode_uri_component(&encoded).into();
			rewritten.push('?');
			rewritten.push_str(&encoded);
		}

		// back inside the string literal it came out of. The fragment
		// percent-encode set covers `"`, line terminators and everything
		// outside ASCII, but leaves `\` and `'`
		rewritten.push_str(&js::cfg::escape_js_string(fragment));

		builder.push_str(&rewritten);

		Ok(())
	}
}

pub type JsRewriter = Rewriter;

pub fn create_js() -> Result<JsRewriter> {
	Ok(Rewriter::new())
}

pub fn get_url_rewriter(func: Object) -> Result<WasmUrlRewriter> {
	Ok(WasmUrlRewriter(
		func
			.dyn_into()
			.map_err(|_| RewriterError::not_fn("scramjet.codec.encode"))?,
	))
}

pub fn create_js_output(out: RewriteResult, url: String, src: String) -> Result<JsRewriterOutput> {
	let obj = Object::new();
	set_obj(&obj, "js", &Uint8Array::from(out.js.as_slice()).into())?;
	set_obj(
		&obj,
		"map",
		&Uint8Array::from(out.sourcemap.as_slice()).into(),
	)?;
	set_obj(&obj, "scramtag", &out.flags.sourcetag.into())?;

	#[cfg(feature = "debug")]
	{
		let src = std::sync::Arc::new(
			oxc::diagnostics::NamedSource::new(url, src).with_language("javascript"),
		);
		let errs: Vec<_> = out
			.errors
			.into_iter()
			.map(|x| format!("{}", x.with_source_code(src.clone())))
			.collect();
		set_obj(&obj, "errors", &errs.into())?;
	}
	#[cfg(not(feature = "debug"))]
	{
		let _ = (url, src);
		set_obj(&obj, "errors", &js_sys::Array::new())?;
	}

	Ok(JsRewriterOutput::from(JsValue::from(obj)))
}
