import { css, type Component } from "dreamland/core";
import type { DebugSwitches, Strategies } from "@mercuryworkshop/scramjet";
import { cachePlugin } from "..";
import { browserState } from "../pages/BrowserView";
import {
	defaultPreset,
	devPreset,
	normalizeHomeUrl,
	optionStore,
	prodPreset,
} from "../store";

const strategies: {
	[K in keyof Strategies]: { about: string; values: Strategies[K][] };
} = {
	incumbency: {
		about: "How scramjet finds out which window called postMessage",
		values: ["pst", "lazystamp", "stamp", "none"],
	},
	computedKeys: {
		about: 'What a[b] does, where b may be "location"',
		values: ["checked", "unchecked"],
	},
	functionSource: {
		about: "How a function's toString() gives what the site wrote",
		values: ["scramtags", "none"],
	},
	stackLeaks: {
		about: "How the proxy is kept out of the stack traces a site reads",
		values: ["pst", "none"],
	},
	invalidScripts: {
		about: "What happens to a script scramjet can't parse",
		values: ["run", "block"],
	},
};

const debug: Record<keyof DebugSwitches, string> = {
	debugTrampolines: "Name the called API in stack traces",
	debugSourceURL: "Show external scripts under their real URL in devtools",
	antiAntiDebugger:
		"Keep sites from clearing the console or replacing console.log",
	logRewrites: "Log how long rewrites take, and parse errors",
	interceptHiddenErrors: "Log every error a site's script catches",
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
> = function () {
	this.isOpen = false;
	this.cacheBustStatus = "";

	// a controller keeps the options it was made with
	const apply = () => {
		try {
			const url = normalizeHomeUrl(browserState.url);
			location.search = `?goto=${encodeURIComponent(url)}`;
		} catch {
			location.reload();
		}
	};

	const presetButton = (name: string, preset: typeof prodPreset) => {
		const keys = Object.keys(preset) as Array<keyof typeof prodPreset>;
		const [first, ...rest] = keys.map((key) => use(optionStore[key]));
		return (
			<button
				class="reset-button"
				aria-pressed={first
					.zip(...rest)
					.map(
						() => `${keys.every((key) => optionStore[key] === preset[key])}`,
					)}
				on:click={() => Object.assign(optionStore, preset)}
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
						<h3>Scramjet Options</h3>
						<div class="header-actions">
							<button
								class="reset-button"
								title="Loads the demo again with these options"
								on:click={apply}
							>
								Apply
							</button>
							<button class="cache-bust-button" on:click={bustCache}>
								Bust Cache
							</button>
							{import.meta.env.DEV ? (
								<div class="preset-switch">
									{presetButton("Prod", prodPreset)}
									{presetButton("Dev", devPreset)}
								</div>
							) : (
								<button
									class="reset-button"
									on:click={() => Object.assign(optionStore, defaultPreset)}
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
						<h4>Strategies</h4>
						{(Object.keys(strategies) as Array<keyof Strategies>).map(
							(name) => (
								<label class="flag-item">
									<div class="flag-info">
										<span class="flag-name">{name}</span>
										<span class="flag-desc">{strategies[name].about}</span>
										<select
											on:change={(e: Event) =>
												Object.assign(optionStore, {
													[name]: (e.target as HTMLSelectElement).value,
												})
											}
										>
											{strategies[name].values.map((value) => (
												<option
													value={value}
													selected={use(optionStore[name]).map(
														(chosen) => chosen === value,
													)}
												>
													{value}
												</option>
											))}
										</select>
									</div>
								</label>
							),
						)}
						<h4>Debug</h4>
						{(Object.keys(debug) as Array<keyof DebugSwitches>).map((name) => (
							<label class="flag-item">
								<input
									type="checkbox"
									attr:checked={use(optionStore[name])}
									on:change={(e: Event) =>
										Object.assign(optionStore, {
											[name]: (e.target as HTMLInputElement).checked,
										})
									}
								/>
								<div class="flag-info">
									<span class="flag-name">{name}</span>
									<span class="flag-desc">{debug[name]}</span>
								</div>
							</label>
						))}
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

	.flags-list h4 {
		margin: 0;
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
