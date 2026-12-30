//! The globals a rewritten script uses, which the client defines from its own
//! list, `src/shared/globals.ts`.

pub const WRAPFN: &str = "$scramjet$wrap";
pub const WRAPPROPERTYBASE: &str = "$scramjet__";
pub const WRAPPROPERTYFN: &str = "$scramjet$prop";
pub const CALLFN: &str = "$scramjet$call";
pub const CLEANRESTFN: &str = "$scramjet$clean";
pub const IMPORTFN: &str = "$scramjet$import";
pub const REWRITEFN: &str = "$scramjet$rewrite";
pub const METAFN: &str = "$scramjet$meta";
pub const PUSHSOURCEMAPFN: &str = "$scramjet$pushsourcemap";
pub const REGISTERREALMFN: &str = "$scramjet$registerrealm";
pub const TRYSETFN: &str = "$scramjet$tryset";
pub const TEMPLOCID: &str = "$scramjet$temploc";
pub const TEMPRECEIVERID: &str = "$scramjet$tempreceiver";
pub const TEMPCALLEEID: &str = "$scramjet$tempcallee";
pub const TEMPUNUSEDID: &str = "$scramjet$tempunused";

#[cfg(test)]
mod test {
	#[test]
	fn same_as_the_clients() {
		let rust = include_str!("globals.rs");
		let client = include_str!("../../../src/shared/globals.ts");

		for line in rust.lines().filter(|x| x.starts_with("pub const ")) {
			let (name, value) = line["pub const ".len()..].split_once(": &str = ").unwrap();
			let expected = format!("\t{}: {},", name.to_lowercase(), value.trim_end_matches(';'));
			assert!(client.contains(&expected), "globals.ts lacks {expected}");
		}
	}
}
