import { createStore, css, type Component } from "dreamland/core";
import type { UnresolvedScramjetFlags } from "@mercuryworkshop/scramjet";
import {
	defaultConfig,
	defaultConfigDev,
	resolveFlags,
} from "@mercuryworkshop/scramjet";
import { cachePlugin, controller } from "..";
import { defaultScramjetConfig } from "../store";

const flagStore = createStore<UnresolvedScramjetFlags>(
	{
		...defaultScramjetConfig.flags,
	},
	{
		ident: "scramjet-flags",
		backing: "localstorage",
		autosave: "auto",
	},
);

const incumbencyModes: Record<UnresolvedScramjetFlags["incumbency"], string> = {
	auto: "auto (pst where the browser can, else lazystamp)",
	pst: "pst (V8 stack traces)",
	stamp: "stamp (every call)",
	lazystamp: "lazystamp (calls that look like they need it)",
	none: "none (no attribution)",
};

// an older build of this editor stored `incumbency` as a checkbox boolean
if (!Object.hasOwn(incumbencyModes, flagStore.incumbency as string)) {
	flagStore.incumbency = defaultScramjetConfig.flags.incumbency;
}

// the controller resolves the flags it is given, not ones set on it later
const applyFlags = () => {
	Object.assign(controller.scramjetConfig.flags, resolveFlags(flagStore));
};

// Flag descriptions for better UX
const flagDescriptions: Record<keyof UnresolvedScramjetFlags, string> = {
	syncxhr: "Enable synchronous XMLHttpRequest support",
	disableComputedWrap: "Skip deep js interception for better runtime speed",
	cleanErrors: "prevent sites from noticing scramjet stack frames",
	sourcemaps:
		"prevent sites from noticing javascript transformations (at a performance cost)",
	destructureRewrites:
		"enable support for rewriting es6 destructure syntax (currently experimental)",
	allowInvalidJs:
		"if invalid javascript is evaluated, pass through unsafely instead of throwing",
	encapsulateWorkers:
		"wrap web worker scripts in data urls to prevent scope issues (potentially buggy)",
	rewriterLogs: "Enable rewriter logging (debug feature)",
	captureErrors: "Capture and handle JavaScript errors (debug feature)",
	debugTrampolines: "Show proxied api in stack traces (debug feature)",
	debugSourceURL:
		"Make debugger recognize javascript source urls consistently (debug feature)",
	antiAntiDebugger:
		"keep sites from clearing the console or replacing console.log (debug feature)",
	incumbency:
		"how a stack frame is traced back to the script that owns it, for identifying the incumbent settings object",
};

const FlagEditor: Component<
	{
		inline?: boolean;
	},
	{},
	{
		isOpen: boolean;
		cacheBustStatus: string;
	}
> = function (cx) {
	this.isOpen = false;
	this.cacheBustStatus = "";

	const setFlag = <K extends keyof UnresolvedScramjetFlags>(
		flag: K,
		value: UnresolvedScramjetFlags[K],
	) => {
		(flagStore as UnresolvedScramjetFlags)[flag] = value;
		applyFlags();
	};

	const setAllFlags = (flags: UnresolvedScramjetFlags) => {
		Object.assign(flagStore, flags);
		applyFlags();
	};

	const presetButton = (name: string, flags: UnresolvedScramjetFlags) => {
		const keys = Object.keys(flags) as Array<keyof UnresolvedScramjetFlags>;
		const [first, ...rest] = keys.map((flag) => use(flagStore[flag]));
		return (
			<button
				class="reset-button"
				aria-pressed={first
					.zip(...rest)
					.map(() => `${keys.every((flag) => flagStore[flag] === flags[flag])}`)}
				on:click={() => setAllFlags(flags)}
			>
				{name}
			</button>
		);
	};

	const bustCache = async () => {
		this.cacheBustStatus = "Busting…";
		try {
			const ok = await cachePlugin.bust();
			this.cacheBustStatus = ok ? "Cache cleared" : "Nothing to clear";
		} catch (err) {
			console.error("[FlagEditor] cache bust failed:", err);
			this.cacheBustStatus = "Bust failed (see console)";
		}
		setTimeout(() => {
			this.cacheBustStatus = "";
		}, 2000);
	};
	cx.mount = async () => {
		await controller.wait();
		applyFlags();
	};

	return (
		<div
			class={use(this.inline).map(
				(inline) => `flag-editor ${inline ? "inline" : ""}`,
			)}
		>
			<button
				class="toggle-button"
				on:click={() => {
					this.isOpen = !this.isOpen;
				}}
			>
				{use(this.isOpen).map((open) => (open ? "▼" : "▶"))} Flag Editor
			</button>
			{use(this.isOpen).andThen(
				<div class="editor-panel">
					<div class="header">
						<h3>Scramjet Feature Flags</h3>
						<div class="header-actions">
							<button class="cache-bust-button" on:click={bustCache}>
								Bust Cache
							</button>
							{import.meta.env.DEV ? (
								<div class="preset-switch">
									{presetButton("Prod", defaultConfig.flags)}
									{presetButton("Dev", defaultConfigDev.flags)}
								</div>
							) : (
								<button
									class="reset-button"
									on:click={() => setAllFlags(defaultScramjetConfig.flags)}
								>
									Reset to Defaults
								</button>
							)}
						</div>
					</div>
					{use(this.cacheBustStatus).andThen(
						<div class="cache-bust-status">{use(this.cacheBustStatus)}</div>,
					)}
					<div class="flags-list">
						{(
							Object.keys(flagStore) as Array<keyof UnresolvedScramjetFlags>
						).map((flag) =>
							flag === "incumbency" ? (
								<label class="flag-item">
									<div class="flag-info">
										<span class="flag-name">{flag}</span>
										<span class="flag-desc">{flagDescriptions[flag]}</span>
										<select
											value={use(flagStore.incumbency)}
											on:change={(e: Event) =>
												setFlag(
													"incumbency",
													(e.target as HTMLSelectElement)
														.value as UnresolvedScramjetFlags["incumbency"],
												)
											}
										>
											{(
												Object.keys(
													incumbencyModes,
												) as UnresolvedScramjetFlags["incumbency"][]
											).map((mode) => (
												<option
													value={mode}
													selected={use(flagStore.incumbency).map(
														(m) => m === mode,
													)}
												>
													{incumbencyModes[mode]}
												</option>
											))}
										</select>
									</div>
								</label>
							) : (
								<label class="flag-item">
									<input
										type="checkbox"
										attr:checked={use(flagStore[flag])}
										on:change={(e: Event) =>
											setFlag(flag, (e.target as HTMLInputElement).checked)
										}
									/>
									<div class="flag-info">
										<span class="flag-name">{flag}</span>
										<span class="flag-desc">{flagDescriptions[flag]}</span>
									</div>
								</label>
							),
						)}
					</div>
				</div>,
			)}
		</div>
	);
};

FlagEditor.style = css`
	:scope {
		position: fixed;
		top: 1em;
		right: 1em;
		z-index: 1000;
		background: rgba(0, 0, 0, 0.9);
		border: 1px solid #444;
		border-radius: 8px;
		color: white;
		font-family:
			system-ui,
			-apple-system,
			sans-serif;
		font-size: 14px;
		max-width: 400px;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
	}

	:scope.inline {
		position: relative;
		display: flex;
		align-items: center;
		background: transparent;
		border: none;
		box-shadow: none;
		max-width: none;
	}

	.toggle-button {
		width: 100%;
		padding: 0.75em 1em;
		background: #333;
		border: none;
		border-radius: 8px 8px 0 0;
		color: white;
		cursor: pointer;
		font-size: 14px;
		font-weight: 500;
		text-align: left;
		transition: background 0.2s;
	}

	:scope.inline .toggle-button {
		padding: 0.35em 0.7em;
		background: #1a1a1a;
		border: 1px solid #2a2a2a;
		border-radius: 0;
		font-size: 0.8em;
		line-height: 1.2;
		min-height: 28px;
		display: inline-flex;
		align-items: center;
	}

	:scope.inline .toggle-button:hover {
		background: #222;
	}

	.toggle-button:hover {
		background: #444;
	}

	.editor-panel {
		padding: 1em;
		border-top: 1px solid #444;
		max-height: 60vh;
		overflow-y: auto;
	}

	:scope.inline .editor-panel {
		position: absolute;
		top: calc(100% + 0.35em);
		right: 0;
		min-width: 320px;
		background: rgba(0, 0, 0, 0.95);
		border: 1px solid #444;
		border-radius: 8px;
		box-shadow: 0 8px 20px rgba(0, 0, 0, 0.4);
		z-index: 1000;
	}

	.header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 1em;
	}

	.header h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 600;
	}

	.reset-button {
		padding: 0.4em 0.8em;
		background: #555;
		border: 1px solid #666;
		border-radius: 4px;
		color: white;
		cursor: pointer;
		font-size: 12px;
		transition: background 0.2s;
	}

	.reset-button:hover {
		background: #666;
	}

	.preset-switch {
		display: flex;
	}

	.preset-switch .reset-button:first-child {
		border-radius: 4px 0 0 4px;
	}

	.preset-switch .reset-button:last-child {
		border-left: none;
		border-radius: 0 4px 4px 0;
	}

	.preset-switch .reset-button[aria-pressed="true"] {
		background: #ddd;
		color: #111;
	}

	.header-actions {
		display: flex;
		gap: 0.4em;
	}

	.cache-bust-button {
		padding: 0.4em 0.8em;
		background: #7a2e2e;
		border: 1px solid #9a3a3a;
		border-radius: 4px;
		color: white;
		cursor: pointer;
		font-size: 12px;
		transition: background 0.2s;
	}

	.cache-bust-button:hover {
		background: #9a3a3a;
	}

	.cache-bust-status {
		font-size: 12px;
		color: #aaa;
		text-align: right;
		margin-bottom: 0.5em;
		font-family: "Courier New", monospace;
	}

	.flags-list {
		display: flex;
		flex-direction: column;
		gap: 0.75em;
	}

	.flag-item {
		display: flex;
		align-items: flex-start;
		gap: 0.75em;
		cursor: pointer;
		padding: 0.5em;
		border-radius: 4px;
		transition: background 0.2s;
	}

	.flag-item:hover {
		background: rgba(255, 255, 255, 0.05);
	}

	.flag-item input[type="checkbox"] {
		margin-top: 0.2em;
		cursor: pointer;
		flex-shrink: 0;
	}

	.flag-item select {
		margin-top: 0.35em;
		padding: 0.3em 0.4em;
		background: #1a1a1a;
		border: 1px solid #444;
		border-radius: 4px;
		color: white;
		font-family: "Courier New", monospace;
		font-size: 12px;
		cursor: pointer;
	}

	.flag-info {
		display: flex;
		flex-direction: column;
		gap: 0.25em;
		flex: 1;
	}

	.flag-name {
		font-weight: 500;
		color: #fff;
		font-family: "Courier New", monospace;
		font-size: 13px;
	}

	.flag-desc {
		font-size: 12px;
		color: #aaa;
		line-height: 1.4;
	}
`;

export default FlagEditor;
