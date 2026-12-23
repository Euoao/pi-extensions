import { homedir } from "node:os";
import { join, sep } from "node:path";
import { cleanTranslationCache, readTranslation, showSettings, translate, TranslationError, type CommandGroups, type TranslationSettings, type Translations } from "./src/i18n.ts";
import type { ExtensionAPI, ExtensionCommandContext, SlashCommandInfo, Theme } from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";

type Argument = SlashCommandInfo & { argumentLabel: string };
type Expansion = Map<SlashCommandInfo, Argument[]>;

export async function getArguments(provider: AutocompleteProvider, command: SlashCommandInfo, signal: AbortSignal) {
	const line = `/${command.name} `;
	const result = await provider.getSuggestions([line], 0, line.length, { signal });
	if (!result || result.prefix !== "") return [];
	const clean = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
	return result.items.flatMap(({ value, label, description, trigger }): Argument[] => {
		// Pi mixes subcommands, file completions and resource identifiers in the same list.
		if (trigger === "@" || /[/\\]/.test(value) || /^(?:npm|git):/i.test(value.trimStart())) return [];
		if (!value.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return [];
		const argumentLabel = clean(label ?? "") || value;
		const help = description && clean(description);
		// Some extensions put all help text in the label, without a description.
		return [{
			...command, name: `${command.name} ${value}`, argumentLabel: help ? argumentLabel : value,
			description: help || (argumentLabel !== value ? argumentLabel : undefined),
		}];
	});
}

function pluginName({ sourceInfo }: SlashCommandInfo) {
	if (sourceInfo.origin === "package") return sourceInfo.source;
	// Standalone extensions share generic sources such as "auto" and "cli".
	const home = homedir();
	return sourceInfo.path.startsWith(home + sep) ? `~${sourceInfo.path.slice(home.length)}` : sourceInfo.path;
}

export function searchCommands(groups: CommandGroups, value: string, translations?: Translations, expanded?: Expansion): CommandGroups {
	const query = value.trim().toLowerCase();
	if (!query && !expanded?.size) return groups;
	const results: CommandGroups = [];
	for (const [plugin, commands] of groups) {
		const showAll = plugin.toLowerCase().includes(query);
		const matches = (cmd: SlashCommandInfo) => showAll ||
			`/${cmd.name} ${cmd.description ?? ""} ${translations?.get(cmd) ?? ""}`.toLowerCase().includes(query);
		const hits = commands.flatMap(cmd => {
			const hit = matches(cmd);
			const children = expanded?.get(cmd);
			if (!children) return hit ? [cmd] : [];
			const items = hit ? children : children.filter(item => matches(item) || item.argumentLabel.toLowerCase().includes(query));
			return hit || items.length ? [cmd, ...items] : [];
		});
		if (hits.length) results.push([plugin, hits]);
	}
	return results;
}

async function showCommands(ctx: ExtensionCommandContext, plugins: CommandGroups, filter: string, config?: TranslationSettings, provider?: AutocompleteProvider) {
	const query = filter.trim().toLowerCase();
	const all = plugins.filter(([name]) => name.toLowerCase().includes(query));
	for (const [, commands] of all) commands.sort((a, b) => a.name.localeCompare(b.name));
	let groups = all;
	const translations: Translations = new Map();
	let translated = false;
	let expanded: Expansion = new Map();
	const cache: Expansion = new Map();
	const loading = new Set<SlashCommandInfo>();
	const failed = new Set<SlashCommandInfo>();
	const isCommand = (cmd: SlashCommandInfo) => !("argumentLabel" in cmd);
	function commandCount(commands: SlashCommandInfo[]) {
		return expanded.size ? commands.filter(isCommand).length : commands.length;
	}
	type Row = { text: string; plugin?: string; command?: SlashCommandInfo };
	function sections(theme?: Theme, details = false): Row[] {
		if (!groups.length) return [{ text: all.length ? "No matches. Press Esc to clear search." : "No matching extension commands. Run /commands to see all." }];
		return groups.flatMap(([plugin, commands]) => {
			const title = `${plugin} (${commandCount(commands)})`;
			const lines = commands.map(cmd => {
				const marker = loading.has(cmd) ? "… " : expanded.has(cmd) ? "▾ " : cache.get(cmd)?.length ? "▸ " : "";
				const label = "argumentLabel" in cmd ? `    ${cmd.argumentLabel}` :
					marker + (theme?.bold(`/${cmd.name}`) ?? `/${cmd.name}`);
				const help = translated ? translations.get(cmd) ?? cmd.description : cmd.description;
				return { command: cmd, text: `  ${label}${help ? `  ${help}` : ""}` };
			});
			return details ? lines : [{ plugin, text: theme?.fg("accent", title) ?? title }, ...lines];
		});
	}
	if (ctx.mode !== "tui") return ctx.ui.notify(sections().map((row, i) => (i && row.plugin ? "\n" : "") + row.text).join("\n"), "info");

	const { Input, matchesKey, ScrollView, Text, truncateToWidth, visibleWidth } = await import("@earendil-works/pi-tui");
	const input = await ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
		let scope = all;
		let selected = 0;
		let parent: { query: string; selected: number; top: number; translated: boolean; expanded: Expansion } | undefined;
		let restoreTop: number | undefined;
		const starts: number[] = [];
		function buildBlocks() {
			return sections(theme, !!parent).map(row => ({ ...row, block: new Text(row.text, 1, 0) }));
		}
		let blocks = buildBlocks();
		const view = new ScrollView({
			invalidate() { blocks = buildBlocks(); },
			render(width) {
				const lines: string[] = [];
				starts.length = 0;
				for (const { block, plugin } of blocks) {
					if (lines.length && plugin) lines.push("");
					starts.push(lines.length);
					lines.push(...block.render(width));
				}
				return lines;
			},
		});
		const searchPrompt = " Search: ";
		const search = new Input({ prompt: searchPrompt, placeholder: "Plugin, command, or description", placeholderStyle: s => theme.fg("dim", s) });
		let editing = false;
		let pending: AbortController | undefined;
		let status = "";
		const refreshLabel = "[r Retranslate]";
		let refreshX = -1;
		let lookup: { controller: AbortController; batch: boolean; total: number; completed: number } | undefined;
		let revealSelection = false;
		function cancelLookup() {
			if (!lookup) return;
			lookup.controller.abort();
			lookup = undefined;
			loading.clear();
			view.invalidate();
		}
		function current() { return blocks[selected]?.command; }
		function owner() {
			const cmd = current();
			if (!cmd || isCommand(cmd)) return cmd;
			return blocks.slice(0, selected).findLast(row => row.command && isCommand(row.command))?.command;
		}
		function refresh(focus?: SlashCommandInfo | string) {
			groups = searchCommands(scope, search.getValue(), translations, expanded);
			view.invalidate();
			const index = focus === undefined ? -1 : blocks.findIndex(row => row.command === focus || row.plugin === focus);
			selected = Math.max(0, index);
			revealSelection = index >= 0;
			if (!revealSelection) view.scrollToStart();
		}
		function selection() { return current() ?? blocks[selected]?.plugin; }
		function visibleCommands() { return groups.flatMap(([, commands]) => commands.filter(isCommand)); }
		function targets(commands: SlashCommandInfo[]) {
			const open = commands.some(cmd => expanded.has(cmd));
			return commands.filter(cmd => !expanded.has(cmd) && (!open || !failed.has(cmd)) && cache.get(cmd)?.length !== 0);
		}
		async function expand(commands: SlashCommandInfo[], batch: boolean) {
			if (!provider || lookup || !commands.length) {
				if (!provider) status = "Completions unavailable";
				return;
			}
			status = "";
			const queue: SlashCommandInfo[] = [];
			for (const command of commands) {
				const items = cache.get(command);
				if (!items) queue.push(command);
				else if (items.length) expanded.set(command, items);
				else status = "No completions";
			}
			if (!queue.length) return refresh(selection());
			const request = { controller: new AbortController(), batch, total: queue.length, completed: 0 };
			lookup = request;
			const { signal } = request.controller;
			let failures = 0;
			let scheduled = false;
			const work = queue.values();
			const worker = async () => {
				for (const command of work) {
					loading.add(command);
					try {
						const items = await getArguments(provider, command, signal);
						if (signal.aborted) return;
						failed.delete(command);
						cache.set(command, items);
						if (items.length) expanded.set(command, items);
					} catch {
						if (signal.aborted) return;
						failed.add(command);
						failures++;
					}
					loading.delete(command);
					request.completed++;
					if (batch && !scheduled) {
						scheduled = true;
						setImmediate(() => {
							scheduled = false;
							if (lookup !== request) return;
							refresh(selection());
							tui.requestRender();
						});
					}
				}
			};
			const workers = Array.from({ length: Math.min(4, queue.length) }, worker);
			refresh(selection());
			await Promise.all(workers);
			if (signal.aborted) return;
			lookup = undefined;
			if (failures) status = batch ? `${failures} lookups failed` : "Completion lookup failed";
			else if (!commands.some(cmd => expanded.has(cmd))) status = "No completions";
			refresh(selection());
			tui.requestRender();
		}
		function toggleOne(open?: boolean) {
			const command = owner();
			if (!command || lookup?.batch) return;
			status = "";
			if (open ?? !(expanded.has(command) || loading.has(command))) {
				if (!expanded.has(command)) void expand([command], false);
			} else {
				cancelLookup();
				expanded.delete(command);
				refresh(command);
			}
		}
		function toggleAll() {
			const commands = visibleCommands();
			const cancel = lookup?.batch;
			cancelLookup();
			status = "";
			const remaining = targets(commands);
			if (!cancel && remaining.length) return void expand(remaining, true);
			const focus = owner() ?? selection();
			for (const command of commands) {
				expanded.delete(command);
				failed.delete(command);
			}
			refresh(focus);
		}
		function switchPanel(index?: number) {
			if (index !== undefined) {
				const group = all.find(([name]) => name === blocks[index]?.plugin);
				if (!group || parent) return;
				parent = { query: search.getValue(), selected: index, top: view.scrollTop, translated, expanded };
				expanded = new Map();
				scope = [group];
				search.setValue("");
				refresh();
			} else {
				if (!parent) return done(undefined);
				scope = all;
				search.setValue(parent.query);
				translated = parent.translated;
				const previous = parent;
				parent = undefined;
				expanded = previous.expanded;
				refresh();
				selected = Math.min(previous.selected, blocks.length - 1);
				restoreTop = previous.top;
			}
			cancelLookup();
			pending?.abort();
			pending = undefined;
			editing = false;
			status = "";
			tui.requestRender();
		}
		function move(delta: number) {
			const count = blocks.length;
			if (editing || count < 2) return scroll(delta);
			if (!lookup?.batch) cancelLookup();
			status = "";
			selected = Math.max(0, Math.min(count - 1, selected + delta));
			revealSelection = true;
		}
		function scroll(delta: number) {
			if (!lookup?.batch) cancelLookup();
			revealSelection = false;
			view.scrollBy(delta);
			if (groups.length) {
				const first = starts.findIndex(row => row >= view.scrollTop && row < view.scrollTop + view.viewportHeight);
				selected = first >= 0 ? first : starts.findLastIndex(row => row <= view.scrollTop);
			}
		}
		const missing = (cmd: SlashCommandInfo) => !!cmd.description?.trim() && !translations.has(cmd);
		function needsTranslation() {
			return scope.some(([, cmds]) => cmds.some(missing)) || [...expanded.values()].some(items => items.some(missing));
		}
		async function toggleTranslation(force = false) {
			if (!config || pending) return;
			status = "";
			if (!force && !needsTranslation()) {
				translated = !translated;
			} else {
				const request = new AbortController();
				const timeout = AbortSignal.timeout(60_000);
				pending = request;
				tui.requestRender();
				try {
					const plugins = force ? scope : scope.filter(([, cmds]) => cmds.some(missing));
					const items = [...expanded.values()].flat().filter(item => force || missing(item));
					const result = await translate(ctx.modelRegistry, config, plugins,
						AbortSignal.any([request.signal, timeout]), force, [...Map.groupBy(items, pluginName)]);
					if (request.signal.aborted) return;
					for (const [cmd, value] of result.translations) translations.set(cmd, value);
					translated = true;
					status = result.saveFailed ? "Cache write failed" : force ? "Retranslated" : "";
				} catch (error) {
					if (request.signal.aborted) return;
					status = timeout.aborted ? "Translation timed out" :
						error instanceof TranslationError ? error.message : "Model request failed";
				}
				pending = undefined;
			}
			refresh(selection());
			tui.requestRender();
		}
		return {
			dispose() { cancelLookup(); pending?.abort(); },
			get focused() { return search.focused; },
			set focused(value: boolean) { search.focused = value; },
			invalidate() { view.invalidate(); },
			handleInput(data) {
				const previous = search.getValue();
				if (keys.matches(data, "tui.select.cancel")) {
					if (!editing && !previous) return switchPanel();
					editing = false;
					search.setValue("");
				} else if (keys.matches(data, "tui.select.up")) move(-1);
				else if (keys.matches(data, "tui.select.down")) move(1);
				else if (keys.matches(data, "tui.select.pageUp")) scroll(-view.viewportHeight);
				else if (keys.matches(data, "tui.select.pageDown")) scroll(view.viewportHeight);
				else if (editing) {
					if (keys.matches(data, "tui.input.submit")) editing = false;
					else search.handleInput(data);
				} else if (matchesKey(data, "/")) editing = true;
				else if (matchesKey(data, "j")) move(1);
				else if (matchesKey(data, "k")) move(-1);
				else if (matchesKey(data, "q")) return switchPanel();
				else if (matchesKey(data, "space")) toggleOne();
				else if (matchesKey(data, "a")) toggleAll();
				else if (matchesKey(data, "right") || matchesKey(data, "l")) toggleOne(true);
				else if (matchesKey(data, "left") || matchesKey(data, "h")) toggleOne(false);
				else if (keys.matches(data, "tui.select.confirm")) {
					if (blocks[selected]?.plugin) return switchPanel(selected);
					const cmd = current();
					if (cmd) return done(`/${cmd.name}`);
				} else if (matchesKey(data, "t")) void toggleTranslation();
				else if (matchesKey(data, "r")) void toggleTranslation(true);
				if (previous !== search.getValue()) {
					cancelLookup();
					status = "";
					refresh();
				}
				tui.requestRender();
			},
			handleMouse(event) {
				if (event.type === "wheel") {
					scroll(event.wheelDelta ?? 0);
					return { handled: true };
				}
				if (!parent && !editing && event.button === "left" && event.y < event.height - 2) {
					const row = event.y - (search.getValue() ? 2 : 1);
					const index = starts.indexOf(view.scrollTop + row);
					if (row >= 0 && blocks[index]?.plugin) {
						if (event.type === "click") switchPanel(index);
						return { handled: true };
					}
				}
				if (event.button === "left" && event.y === event.height - 2 && refreshX >= 0 &&
					event.x >= refreshX && event.x < refreshX + visibleWidth(refreshLabel)) {
					if (event.type === "click") void toggleTranslation(true);
					return { handled: true };
				}
			},
			render(width) {
				refreshX = -1;
				if (width < 4) return [truncateToWidth("Esc", width)];
				const inner = width - 2;
				const lines = view.render(inner);
				const query = search.getValue();
				const searchRow = editing ? search.render(inner)[0] : query && searchPrompt + query;
				const height = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - (searchRow ? 4 : 3));
				view.updateLayout(lines.length, height, () => tui.requestRender());
				if (restoreTop !== undefined) {
					view.scrollTo(restoreTop);
					restoreTop = undefined;
				}
				if (revealSelection) {
					const start = starts[selected];
					if (start < view.scrollTop || start + 1 >= view.scrollTop + height) view.scrollTo(start);
					revealSelection = false;
				}
				const top = view.scrollTop;
				const visible = lines.slice(top, top + height);
				const marker = starts[selected] - top;
				if (groups.length && visible[marker]) {
					visible[marker] = theme.fg("accent", "›") + visible[marker].replace(/^ /, "");
				}
				const progress = lines.length > height ? `  ${top + 1}–${top + visible.length}/${lines.length}` : "";
				const count = groups.reduce((sum, [, commands]) => sum + commandCount(commands), 0);
				const stats = inner >= 48 ? ` · ${groups.length} plugins · ${count} commands` : "";
				const heading = parent ? `${scope[0][0]} (${count})` : `Plugin commands${stats}`;
				const title = truncateToWidth(` ${heading}${progress} `, inner);
				const available = visibleCommands();
				const batchAction = lookup?.batch ? "Cancel" : targets(available).length ? "Expand All" :
					available.some(cmd => expanded.has(cmd)) ? "Collapse All" : "";
				let actions = ` Space Toggle${batchAction ? `  a ${batchAction}` : ""}  Enter ${current() ? "Fill" : "Details"}  / Search  q ${parent ? "Back" : "Close"}`;
				if (inner >= 90) actions = " ↑↓ j/k " + actions;
				if (editing) actions = " Enter Keep  Esc Clear";
				if (pending) actions = " Translating…  " + actions.trimStart();
				else if (lookup) actions = ` Loading ${lookup.completed}/${lookup.total}… ${actions}`;
				else if (status) actions = ` ${status}  ${actions.trimStart()}`;
				if (!editing && config && !pending) {
					const action = translated && needsTranslation() ? "Translate missing" : translated ? "Original" : config.language;
					actions = ` t ${action}  ${actions.trimStart()}  `;
					if (visibleWidth(actions + refreshLabel) <= inner) refreshX = 1 + visibleWidth(actions);
					actions += refreshX >= 0 ? refreshLabel : "r Redo";
				}
				if (!editing && query) actions += "  Esc Clear";
				const scrollHint = "  PgUp/PgDn";
				const hint = progress && visibleWidth(actions + scrollHint) <= inner ? actions + scrollHint : actions;
				const edge = theme.fg("border", "│");
				return [
					theme.fg("border", `╭${title}${"─".repeat(inner - visibleWidth(title))}╮`),
					...(searchRow ? [edge + truncateToWidth(searchRow, inner, "", true) + edge] : []),
					...visible.map(line => edge + truncateToWidth(line, inner, "", true) + edge),
					edge + theme.fg("dim", truncateToWidth(hint, inner, "", true)) + edge,
					theme.fg("border", `╰${"─".repeat(inner)}╯`),
				];
			},
		};
	}, { overlay: true, overlayOptions: { anchor: "center", width: 100, margin: { left: 2, right: 2 } } });
	if (input) ctx.ui.setEditorText(input);
}

async function loadSettings(ctx: ExtensionCommandContext) {
	const { getAgentDir } = await import("@earendil-works/pi-coding-agent");
	const directory = join(getAgentDir(), "pi-command-browser");
	const path = join(directory, "settings.json");
	let current;
	try {
		current = readTranslation(path);
	} catch {
		ctx.ui.notify(`Translation disabled. Check settings: ${path}`, "warning");
	}
	return { path, cacheDir: join(directory, "translations"), current };
}

export default function (pi: ExtensionAPI) {
	let provider: AutocompleteProvider | undefined;
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		// Keep Pi's provider intact, including when it is rebuilt after loading extensions.
		ctx.ui.addAutocompleteProvider?.(current => {
			provider = current;
			return current;
		});
	});

	function groups() {
		const commands = pi.getCommands().filter((cmd) => cmd.source === "extension");
		return [...Map.groupBy(commands, pluginName)].sort(([a], [b]) => a.localeCompare(b));
	}

	pi.registerCommand("commands", {
		description: "Browse extension commands by plugin. Use /commands <keyword> to filter by plugin name.",
		getArgumentCompletions(prefix) {
			// Enter accepts an argument suggestion instead of submitting a partial search.
			if (prefix) return null;
			return groups().map(([name, cmds]) => ({
				value: name, label: name, description: `${cmds.length} commands`,
			}));
		},
		async handler(args, ctx) {
			const plugins = groups();
			if (ctx.mode !== "tui") return showCommands(ctx, plugins, args);
			const { cacheDir, current } = await loadSettings(ctx);
			try {
				cleanTranslationCache(cacheDir, new Set(plugins.map(([name]) => name)));
			} catch {
				ctx.ui.notify(`Cache cleanup failed. Check ${cacheDir}`, "warning");
			}
			return showCommands(ctx, plugins, args, current && { ...current, cacheDir }, provider);
		},
	});

	pi.registerCommand("commands-settings", {
		description: "Configure command description translation or clear the translation cache.",
		async handler(_args, ctx) {
			if (ctx.mode !== "tui") return ctx.ui.notify("Open Command Browser settings in the TUI.", "warning");
			return showSettings(ctx, await loadSettings(ctx));
		},
	});
}
