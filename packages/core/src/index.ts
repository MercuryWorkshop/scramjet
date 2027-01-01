// NOTE: this is the entrypoint for scramjet.bundle.js
// as such it exports everything in scramjet
// the entry point for scramjet.all.js (what most sites wil use) is entry.ts

import "./global.d";
import { base64ToBytes } from "@/shared/util";
import { setWasm } from "@rewriters/wasm";
import { prepareStackTraceAvailable, pstAvailable } from "@/shared/incumbency";
import { ScramjetVersionInfo, ScramjetConfig, ScramjetOptions } from "./types";

declare const VERSION: string;
declare const COMMITHASH: string;
declare const BUILDDATE: string;
export const versionInfo: ScramjetVersionInfo = {
	version: VERSION,
	build: COMMITHASH,
	date: BUILDDATE,
};

export const defaultConfig: ScramjetConfig = {
	globals: {
		wrapfn: "$scramjet$wrap",
		wrappropertybase: "$scramjet__",
		wrappropertyfn: "$scramjet$prop",
		callfn: "$scramjet$call",
		withfn: "$scramjet$with",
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
	},
	strategies: {
		incumbency: pstAvailable ? "pst" : "lazystamp",
		computedKeys: "checked",
		functionSource: "scramtags",
		stackLeaks: prepareStackTraceAvailable ? "pst" : "none",
		invalidScripts: "run",
	},
	debug: {
		debugTrampolines: false,
		debugSourceURL: false,
		antiAntiDebugger: false,
		logRewrites: false,
		interceptHiddenErrors: false,
	},
	maskedfiles: [],
};

/** For working on scramjet: everything a page's scripts do is easier to see. */
export const devOptions: ScramjetOptions = {
	strategies: { stackLeaks: "none", invalidScripts: "block" },
	debug: {
		debugTrampolines: true,
		debugSourceURL: true,
		antiAntiDebugger: true,
		interceptHiddenErrors: true,
	},
};

declare const REWRITERWASM: string | undefined;
// bundled build will have the wasm binary inlined as a base64 string
if (REWRITERWASM) {
	setWasm(base64ToBytes(REWRITERWASM));
}

export * from "./symbols";
export * from "./types";
export * from "./Tap";
export * from "./shared";
export { settleConfig } from "./shared/config";
export * from "./fetch";
export * from "./client";
