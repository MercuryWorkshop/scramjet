use std::cmp::Ordering;

use oxc::{
	allocator::Allocator,
	ast::ast::AssignmentOperator,
	span::{Atom, Span},
};
use transform::{
	TransformResult, Transformer,
	transform::{Transform, TransformLL},
	transforms,
};

use crate::{
	RewriterError,
	cfg::Flags,
	globals::*,
	rewrite::Rewrite,
};

macro_rules! change {
    ($span:expr, $($ty:tt)*) => {
		$crate::changes::JsChange::new($span, $crate::changes::JsChangeType::$($ty)*)
    };
}
pub(crate) use change;

/// what a callee that is not an ordinary member access is called with
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum CallReceiver {
	/// a plain callee - `f()` - has no receiver
	Undefined,
	/// `super.m()` looks the method up on the home object but calls it with
	/// the `this` the method already has
	This,
}

impl CallReceiver {
	fn as_str(self) -> &'static str {
		match self {
			// `void 0` rather than `undefined`, which a local binding can shadow
			Self::Undefined => "void 0",
			Self::This => "this",
		}
	}
}

/// What a call whose chain short circuits evaluates to: `undefined`, or - for
/// a call of a parenthesized chain, `(a?.b)()`, which calls what the chain
/// evaluated to rather than being part of it - the TypeError calling
/// `undefined` throws.
///
/// https://tc39.es/ecma262/#sec-optional-chains
fn short_circuit(throws: bool) -> &'static str {
	if throws { "(void 0)()" } else { "void 0" }
}

#[derive(Debug, PartialEq, Eq)]
pub enum JsChangeType<'alloc: 'data, 'data> {
	/// insert `${wrapfn}(`
	WrapFnLeft {
		enclose: bool,
	},
	/// insert `)`
	WrapFnRight {
		enclose: bool,
	},

	WrapPropertyLeft,
	WrapPropertyRight,
	RewriteProperty {
		ident: Atom<'data>,
	},
	RebindProperty {
		ident: Atom<'data>,
		tempvar: bool,
	},
	TempVar,

	WrapObjectAssignmentLeft {
		restids: Vec<Atom<'data>>,
		location_assigned: bool,
	},

	/// insert `$scramerr(ident);`
	ScramErrFn {
		ident: Atom<'data>,
	},
	/// insert `eval(${rewritefn}(`
	EvalRewriteFn,
	/// insert `: ${wrapfn}(ident)`
	ShorthandObj {
		ident: Atom<'data>,
	},
	/// insert scramtag
	SourceTag,

	/// replace span with `${importfn}`
	ImportFn,
	/// replace span with `${metafn}("${cfg.base}")`
	MetaFn,
	/// replace span with `((t)=>$scramjet$tryset(${name},"${op}",t)||(${name}${op}t))(`
	AssignmentLeft {
		name: Atom<'data>,
		op: AssignmentOperator,
	},

	CallFnPrelude,
	/// replace span with `,${callfn}(${tempreceiverid},${tempreceiverid}[`
	CallFnLeft {
		computed: bool,
		optional: bool,
		optional_call: bool,
		throws: bool,
	},
	CallFnRight {
		computed: bool,
		optional_call: bool,
	},
	/// replace span with `${callfn}(${receiver},`
	LiteralCallFnLeft {
		receiver: CallReceiver,
		optional_call: bool,
	},
	/// replace span with `,${tempcalleeid}==null?void 0:${callfn}(${receiver},${tempcalleeid},`
	LiteralCallFnRight {
		receiver: CallReceiver,
	},
	/// replace span with `,${tempreceiverid}==null?void 0:(${tempreceiverid}=${tempreceiverid}.`
	ChainGuard {
		computed: bool,
		throws: bool,
	},
	OpeningParen,
	/// insert `)`
	ClosingParen {
		semi: bool,
		replace: bool,
	},
	/// insert `}`
	ClosingBrace {
		semi: bool,
		replace: bool,
	},
	/// insert `;`
	Semicolon,

	/// replace span with text
	Replace {
		text: &'alloc str,
	},
	/// replace span with ""
	Delete,
	// ;cleanrestfn(restids[0]); cleanrestfn(restids[1]);
	// or
	// (cleanrestfn(restids[0]), cleanrestfn(restids[1]),
	CleanFunction {
		restids: Vec<Atom<'data>>,
		expression: bool,
		location_assigned: bool,
		wrap: bool,
		declare_local_location: bool,
	},
	CleanVariableDeclaration {
		restids: Vec<Atom<'data>>,
		location_assigned: bool,
		declare_local_location: bool,
	},
}

#[derive(Debug, PartialEq, Eq)]
pub struct JsChange<'alloc: 'data, 'data> {
	pub span: Span,
	pub ty: JsChangeType<'alloc, 'data>,
}

impl<'alloc: 'data, 'data> JsChange<'alloc, 'data> {
	pub fn new(span: Span, ty: JsChangeType<'alloc, 'data>) -> Self {
		Self { span, ty }
	}
}

impl<'alloc: 'data, 'data> Transform<'data> for JsChange<'alloc, 'data> {
	type ToLowLevelData = &'data Flags;

	fn span(&self) -> Span {
		self.span
	}

	fn into_low_level(
		self,
		flags: &Self::ToLowLevelData,
		pos: u32,
	) -> TransformLL<'data> {
		use JsChangeType as Ty;
		use TransformLL as LL;
		match self.ty {
			Ty::WrapFnLeft { enclose } => LL::insert(if enclose {
				transforms!["(", WRAPFN, "("]
			} else {
				transforms![WRAPFN, "("]
			}),
			Ty::WrapFnRight { enclose } => LL::insert(if enclose {
				transforms!["))"]
			} else {
				transforms![")"]
			}),
			Ty::WrapPropertyLeft => LL::insert(transforms![WRAPPROPERTYFN, "(("]),
			Ty::WrapPropertyRight => LL::insert(transforms!["))"]),
			Ty::RewriteProperty { ident } => LL::replace(transforms![WRAPPROPERTYBASE, ident]),
			Ty::RebindProperty { ident, tempvar } => {
				if tempvar {
					LL::replace(transforms![
						WRAPPROPERTYBASE,
						ident,
						":",
						TEMPLOCID
					])
				} else {
					LL::replace(transforms![WRAPPROPERTYBASE, ident, ":", ident])
				}
			}
			Ty::TempVar => LL::replace(transforms![TEMPLOCID]),
			Ty::WrapObjectAssignmentLeft {
				restids,
				location_assigned,
			} => {
				let mut steps = String::new();
				for id in restids {
					steps.push_str(&format!("{}({}),", CLEANRESTFN, id.as_str()));
				}
				if location_assigned {
					steps.push_str(&format!(
						"{}(location,\"=\",{})||(location={}),",
						TRYSETFN, TEMPLOCID, TEMPLOCID
					));
				}
				let steps: &'static str = Box::leak(steps.into_boxed_str());
				LL::insert(transforms!["((t)=>(", &steps, "t))("])
			}
			Ty::CleanFunction {
				restids,
				expression,
				location_assigned,
				wrap,
				declare_local_location,
			} => {
				let mut steps = String::new();

				if expression {
					for id in restids {
						steps.push_str(&format!("{}({}),", CLEANRESTFN, id.as_str()));
					}
					if location_assigned {
						steps.push_str(&format!(
							"{}(location,\"=\",{})||(location={}),",
							TRYSETFN, TEMPLOCID, TEMPLOCID
						));
					}
					let steps: &'static str = Box::leak(steps.into_boxed_str());
					LL::insert(transforms!["(", &steps])
				} else {
					if declare_local_location {
						steps.push_str("var location;");
					}
					for id in restids {
						steps.push_str(&format!("{}({});", CLEANRESTFN, id.as_str()));
					}
					if location_assigned {
						steps.push_str(&format!(
							"{}(location,\"=\",{})||(location={});",
							TRYSETFN, TEMPLOCID, TEMPLOCID
						));
					}
					let steps: &'static str = Box::leak(steps.into_boxed_str());
					if wrap {
						LL::insert(transforms!["{", &steps])
					} else {
						LL::insert(transforms![";", &steps])
					}
				}
			}
			Ty::CleanVariableDeclaration {
				restids,
				location_assigned,
				declare_local_location,
			} => {
				let mut steps = String::new();
				for id in restids {
					steps.push_str(&format!("{}({}),", CLEANRESTFN, id.as_str()));
				}
				if location_assigned {
					steps.push_str(&format!(
						"{}(location,\"=\",{})||(location={}),",
						TRYSETFN, TEMPLOCID, TEMPLOCID
					));
				}
				let steps: &'static str = Box::leak(steps.into_boxed_str());
				if declare_local_location {
					LL::insert(transforms![",", TEMPUNUSEDID, "=(", &steps, "0),location"])
				} else {
					LL::insert(transforms![",", TEMPUNUSEDID, "=(", &steps, "0)"])
				}
			}
			Ty::ScramErrFn { ident } => LL::insert(transforms!["$scramerr(", ident, ");"]),
			Ty::EvalRewriteFn => LL::insert(transforms![REWRITEFN, "("]),
			Ty::ShorthandObj { ident } => {
				LL::insert(transforms![":", WRAPFN, "(", ident, ")"])
			}
			Ty::SourceTag => LL::insert(transforms![
				"/*scramtag ",
				pos,
				" ",
				&flags.sourcetag,
				"*/"
			]),
			Ty::ImportFn => LL::replace(transforms![IMPORTFN, "(\"", &flags.base_literal, "\","]),
			Ty::MetaFn => LL::replace(transforms![METAFN, "(import.meta,\"", &flags.base_literal, "\")"]),
			Ty::CallFnPrelude => LL::replace(transforms!["(", TEMPRECEIVERID, "="]),
			Ty::CallFnLeft { computed, optional, optional_call, throws } => {
				let access: &str = if computed { "[" } else { "." };
				let r = TEMPRECEIVERID;

				// a `?.` on this link short circuits the call, so the lookup
				// past the guard is an ordinary one: a method that is not
				// there still throws, which is what the chain would have done.
				// A `?.` on the call itself short circuits on the looked up
				// value instead, so that has to be parked before the arguments
				// are evaluated - `f?.(x)` never evaluates `x` when `f` is
				// nullish.
				//
				// The receiver is parked along with it, read before the lookup
				// runs: a getter, or a computed key, can make a rewritten call
				// of its own and reassign the receiver slot under this one
				match (optional, optional_call) {
					(false, false) => LL::replace(transforms![
						",", CALLFN, "(", r, ",", r, access
					]),
					(true, false) => LL::replace(transforms![
						",", r, "==null?", short_circuit(throws), ":",
						CALLFN, "(", r, ",", r, access
					]),
					(false, true) => LL::replace(transforms![
						",", TEMPCALLEEID, "=[", r, ",", r, access
					]),
					(true, true) => LL::replace(transforms![
						",", r, "==null?void 0:(", TEMPCALLEEID, "=[",
						r, ",", r, access
					]),
				}
			},
			Ty::CallFnRight { computed, optional_call } => {
				let c = TEMPCALLEEID;

				if optional_call {
					// both halves are read back before any argument can run
					// code and park something else
					LL::replace(transforms![
						if computed { "]]," } else { "]," },
						c, "[1]==null?void 0:", CALLFN, "(",
						c, "[0],", c, "[1],"
					])
				} else {
					LL::replace(transforms![if computed { "]," } else { "," }])
				}
			},
			Ty::ChainGuard { computed, throws } => {
				let r = TEMPRECEIVERID;

				LL::replace(transforms![
					",", r, "==null?", short_circuit(throws), ":(", r, "=", r,
					if computed { "[" } else { "." }
				])
			}
			Ty::LiteralCallFnLeft { receiver, optional_call } => {
				// a `?.` on the call short circuits on the callee itself, so
				// it is parked before the arguments are evaluated
				if optional_call {
					LL::replace(transforms!["(", TEMPCALLEEID, "="])
				} else {
					// the space keeps the helper from running into a keyword the
					// callee followed with no space of its own: `return(0,f)()`
					LL::replace(transforms![" ", CALLFN, "(", receiver.as_str(), ","])
				}
			}
			Ty::LiteralCallFnRight { receiver } => {
				let c = TEMPCALLEEID;

				LL::replace(transforms![
					",", c, "==null?void 0:", CALLFN, "(",
					receiver.as_str(), ",", c, ","
				])
			}
			// worth what was assigned, whether or not it was the location
			Ty::AssignmentLeft { name, op: AssignmentOperator::Assign } => LL::replace(transforms![
				"((t)=>(", TRYSETFN, "(", name, ",\"=\",t)||(", name, "=t),t))("
			]),
			Ty::AssignmentLeft { name, op } => LL::replace(transforms![
				"((t)=>",
				TRYSETFN,
				"(",
				name,
				",\"",
				op,
				"\",t)||(",
				name,
				op,
				"t))("
			]),
			Ty::OpeningParen => LL::insert(transforms!["("]),
			Ty::ClosingParen { semi, replace } => {
				let vec = if semi {
					transforms![");"]
				} else {
					transforms![")"]
				};

				if replace {
					LL::replace(vec)
				} else {
					LL::insert(vec)
				}
			}
			Ty::Semicolon => LL::insert(transforms![";"]),
			Ty::ClosingBrace { semi, replace } => {
				let vec = if semi {
					transforms!["};"]
				} else {
					transforms!["}"]
				};

				if replace {
					LL::replace(vec)
				} else {
					LL::insert(vec)
				}
			}
			Ty::Replace { text } => LL::replace(transforms![text]),
			Ty::Delete => LL::replace(transforms![]),
		}
	}
}

impl PartialOrd for JsChange<'_, '_> {
	fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
		Some(self.cmp(other))
	}
}

impl Ord for JsChange<'_, '_> {
	fn cmp(&self, other: &Self) -> std::cmp::Ordering {
		use JsChangeType as Ty;

		match self.span.start.cmp(&other.span.start) {
			Ordering::Equal => match (&self.ty, &other.ty) {
				// a statement separator belongs to the boundary itself, ahead of
				// anything the statement after it opens with
				(Ty::Semicolon, Ty::Semicolon) => Ordering::Equal,
				(Ty::Semicolon, _) => Ordering::Less,
				(_, Ty::Semicolon) => Ordering::Greater,
				(Ty::CleanFunction { .. }, _) => Ordering::Less,
				(_, Ty::CleanFunction { .. }) => Ordering::Greater,
				(Ty::ScramErrFn { .. }, _) => Ordering::Less,
				(_, Ty::ScramErrFn { .. }) => Ordering::Greater,
				(Ty::WrapFnRight { .. }, _) => Ordering::Less,
				(_, Ty::WrapFnRight { .. }) => Ordering::Greater,
				// an insert at this position has to land before a replace that
				// consumes text starting here, or the cursor moves past it and
				// the insert can no longer be applied. Two rewrites meeting at
				// one offset is the normal case once calls nest: the inner
				// call's closing paren sits exactly where the outer call's
				// member access begins
				_ => match (self.span.is_empty(), other.span.is_empty()) {
					(true, false) => Ordering::Less,
					(false, true) => Ordering::Greater,
					_ => Ordering::Equal,
				},
			},
			x => x,
		}
	}
}

pub(crate) struct JsChanges<'alloc: 'data, 'data> {
	inner: Transformer<'alloc, 'data, JsChange<'alloc, 'data>>,
}

impl<'alloc: 'data, 'data> JsChanges<'alloc, 'data> {
	#[inline]
	pub fn new() -> Self {
		Self {
			inner: Transformer::new(),
		}
	}

	#[inline]
	pub fn add(&mut self, rewrite: Rewrite<'alloc, 'data>) {
		self.inner.add(rewrite.into_inner());
	}

	/// a mark to pass to [`Self::rewrites_at_since`]
	#[inline]
	pub fn mark(&self) -> usize {
		self.inner.changes().len()
	}

	/// whether anything was changed after `mark` with no scramtag to undo it by
	pub fn untagged_since(&self, mark: usize) -> bool {
		let changes = &self.inner.changes()[mark..];
		!changes.is_empty() && !changes.iter().any(|c| c.ty == JsChangeType::SourceTag)
	}

	/// whether a change added after `mark` rewrites the source starting at `pos`
	pub fn rewrites_at_since(&self, mark: usize, pos: u32) -> bool {
		self.inner.changes()[mark..]
			.iter()
			.any(|c| c.span.start == pos)
	}

	#[inline]
	pub fn set_alloc(&mut self, alloc: &'alloc Allocator) -> Result<(), RewriterError> {
		Ok(self.inner.set_alloc(alloc)?)
	}

	#[inline]
	pub fn perform(
		&mut self,
		js: &'data str,
		flags: &'data Flags,
	) -> Result<TransformResult<'alloc>, RewriterError> {
		Ok(self.inner.perform(js, &flags, true)?)
	}
}
