use std::{error::Error, str::FromStr};

use anyhow::{Context, Result};
use bytes::Buf;
use js::{
	RewriteResult, Rewriter,
	cfg::{Config, Flags, UrlRewriter},
};
use oxc::allocator::{Allocator, StringBuilder};
use url::Url;
use urlencoding::encode;

use crate::RewriterOptions;

struct NativeUrlRewriter;

impl UrlRewriter for NativeUrlRewriter {
	fn rewrite(
		&self,
		_cfg: &Config,
		flags: &Flags,
		url: &str,
		builder: &mut StringBuilder,
		_module: bool,
	) -> Result<(), Box<dyn Error + Sync + Send>> {
		let base = Url::from_str(&flags.base)?;
		builder.push_str(encode(base.join(url)?.as_str()).as_ref());

		Ok(())
	}
}

#[derive(Debug)]
enum RewriteType<'a> {
	Insert { pos: u32, size: u32 },
	Replace { start: u32, end: u32, str: &'a [u8] },
}

pub struct NativeRewriter {
	alloc: Allocator,

	rewriter: Rewriter,
}

impl NativeRewriter {
	#[allow(dead_code)]
	pub fn default() -> Self {
		Self::new(&RewriterOptions::default())
	}

	pub fn new(_cfg: &RewriterOptions) -> Self {
		Self {
			alloc: Allocator::new(),

			rewriter: Rewriter::new()
		}
	}

	#[allow(dead_code)]
	pub fn rewrite_default(&self, data: &str) -> Result<RewriteResult<'_>> {
		self.rewrite(data, &RewriterOptions::default())
	}

	pub fn rewrite(&self, data: &str, cfg: &RewriterOptions) -> Result<RewriteResult<'_>> {
		let rewriter = NativeUrlRewriter;
		self.rewriter
			.rewrite(
				&self.alloc,
				data,
				Config {
					prefix: cfg.prefix.clone(),

					wrapfn: cfg.wrapfn.clone(),
					wrappropertybase: cfg.wrappropertybase.clone(),
					wrappropertyfn: cfg.wrappropertyfn.clone(),
					callfn: cfg.callfn.clone(),
					cleanrestfn: cfg.cleanrestfn.clone(),
					importfn: cfg.importfn.clone(),
					rewritefn: cfg.rewritefn.clone(),
					metafn: cfg.metafn.clone(),
					pushsourcemapfn: cfg.pushsourcemapfn.clone(),
					registerrealmfn: cfg.registerrealmfn.clone(),

					trysetfn: cfg.trysetfn.clone(),
					templocid: cfg.templocid.clone(),
					tempreceiverid: cfg.tempreceiverid.clone(),
					tempcalleeid: cfg.tempcalleeid.clone(),
					tempunusedid: cfg.tempunusedid.clone(),
				},
				Flags {
					base: cfg.base.clone(),
					base_literal: js::cfg::escape_js_string(&cfg.base),
					sourcetag: cfg.sourcetag.clone(),
					script_id: String::from("0"),
					is_module: cfg.is_module,

					capture_errors: cfg.capture_errors,
					do_sourcemaps: cfg.do_sourcemaps,
					inline_sourcemap: cfg.inline_sourcemap,
					disable_computed_wrap: cfg.disable_computed_wrap,
					destructure_rewrites: cfg.destructure_rewrites,
					handler_prelude: String::new(),

					incumbency: cfg.incumbency,

					initiator_origin: String::new(),
				},
				&rewriter
			)
			.context("failed to rewrite file")
	}
	pub fn reset(&mut self) {
		self.alloc.reset();
	}

	pub fn unrewrite(res: &RewriteResult) -> Vec<u8> {
		// the map is in the units of a JavaScript string
		let js: Vec<u16> = str::from_utf8(&res.js).unwrap().encode_utf16().collect();
		let mut map = res.sourcemap.as_slice();
		let rewrite_cnt = map.get_u32_le();
		let mut rewrites = Vec::with_capacity(rewrite_cnt as usize);

		for x in 0..rewrite_cnt {
			let pos = map.get_u32_le();
			let size = map.get_u32_le();

			let ty = map.get_u8();
			if ty == 0 {
				rewrites.push(RewriteType::Insert { pos, size });
			} else if ty == 1 {
				let len = map.get_u32_le();

				let (str, new) = map.split_at(len as usize);
				map = new;

				rewrites.push(RewriteType::Replace {
					start: pos,
					end: pos + size,
					str,
				});
			} else {
				panic!(
					"{x} {ty} {:X?} {:#?}",
					&map[0..10],
					&rewrites.last_chunk::<3>()
				)
			}
		}

		let mut out: Vec<u16> = Vec::with_capacity(js.len());

		let mut cursor: u32 = 0;

		for rewrite in rewrites {
			match rewrite {
				RewriteType::Insert { pos, size } => {
					out.extend_from_slice(&js[cursor as usize..pos as usize]);
					cursor = pos + size;
				}
				RewriteType::Replace { start, end, str } => {
					out.extend_from_slice(&js[cursor as usize..start as usize]);
					out.extend(str::from_utf8(str).unwrap().encode_utf16());
					cursor = end;
				}
			}
		}

		out.extend_from_slice(&js[cursor as usize..]);

		String::from_utf16(&out).unwrap().into_bytes()
	}
}
