/**
 * The globals a rewritten script uses. The rewriter has its own copy, in
 * `rewriter/js/src/globals.rs`, and a test there that the two agree.
 */
export const globals = {
	wrapfn: "$scramjet$wrap",
	wrappropertybase: "$scramjet__",
	wrappropertyfn: "$scramjet$prop",
	callfn: "$scramjet$call",
	cleanrestfn: "$scramjet$clean",
	importfn: "$scramjet$import",
	rewritefn: "$scramjet$rewrite",
	metafn: "$scramjet$meta",
	pushsourcemapfn: "$scramjet$pushsourcemap",
	registerrealmfn: "$scramjet$registerrealm",
	standinfn: "$scramjet$standin",
	trysetfn: "$scramjet$tryset",
	templocid: "$scramjet$temploc",
	tempreceiverid: "$scramjet$tempreceiver",
	tempcalleeid: "$scramjet$tempcallee",
	tempunusedid: "$scramjet$tempunused",
};
