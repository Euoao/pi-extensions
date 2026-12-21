import { homedir } from "node:os";
import { join, sep } from "node:path";
import { cleanTranslationCache, configureTranslation, readTranslation, translate, TranslationError, type CommandGroups, type TranslationSettings, type Translations } from "./src/i18n.ts";
import type { ExtensionAPI, ExtensionCommandContext, SlashCommandInfo, Theme } from "@earendil-works/pi-coding-agent";

function pluginName({ sourceInfo }: SlashCommandInfo) {
	if (sourceInfo.origin === "package") return sourceInfo.source;
	// Standalone extensions share generic sources such as "auto" and "cli".
	const home = homedir();
	return sourceInfo.path.startsWith(home + sep) ? `~${sourceInfo.path.slice(home.length)}` : sourceInfo.path;
}

export function searchCommands(groups: CommandGroups, value: string, translations?: Translations): CommandGroups {
	const query = value.trim().toLowerCase();
	if (!query) return groups;
	const results: CommandGroups = [];
	for (const [plugin, commands] of groups) {
		const hits = plugin.toLowerCase().includes(query) ? commands : commands.filter(cmd =>
			`/${cmd.name} ${cmd.description ?? ""} ${translations?.get(cmd) ?? ""}`.toLowerCase().includes(query));
		if (hits.length) results.push([plugin, hits]);
	}
	return results;
}

async function showCommands(ctx: ExtensionCommandContext, plugins: CommandGroups, filter: string, config?: TranslationSettings) {
	const query = filter.trim().toLowerCase();
	const all = plugins.filter(([name]) => name.toLowerCase().includes(query));
	for (const [, commands] of all) commands.sort((a, b) => a.name.localeCompare(b.name));
	let groups = all;
	const translations: Translations = new Map();
	let translated = false;
	function sections(theme?: Theme) {
		if (!groups.length) return [all.length ? "No matches. Press Esc to clear search." : "No matching extension commands. Run /commands to see all."];
		return groups.map(([plugin, commands]) => {
			const title = `${plugin} (${commands.length})`;
			const lines = commands.map(cmd => {
				const label = theme?.bold(`/${cmd.name}`) ?? `/${cmd.name}`;
				const help = translated ? translations.get(cmd) ?? cmd.description : cmd.description;
				return `  ${label}${help ? `  ${help}` : ""}`;
			});
			return [theme?.fg("accent", title) ?? title, ...lines].join("\n");
		});
	}
	if (ctx.mode !== "tui") return ctx.ui.notify(sections().join("\n\n"), "info");

	const { Input, matchesKey, ScrollView, Text, truncateToWidth, visibleWidth } = await import("@earendil-works/pi-tui");
	await ctx.ui.custom<void>((tui, theme, keys, done) => {
		let scope = all;
		let selected = 0;
		let parent: { query: string; selected: number; top: number; translated: boolean } | undefined;
		let restoreTop: number | undefined;
		const starts: number[] = [];
		function buildBlocks() { return sections(theme).map(s => new Text(s, 1, 0)); }
		let blocks = buildBlocks();
		const view = new ScrollView({
			invalidate() { blocks = buildBlocks(); },
			render(width) {
				const lines: string[] = [];
				starts.length = 0;
				for (const block of blocks) {
					if (lines.length) lines.push("");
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
		function refresh() {
			groups = searchCommands(scope, search.getValue(), translations);
			selected = 0;
			view.invalidate();
			view.scrollToStart();
		}
		function switchPanel(index?: number) {
			if (index !== undefined) {
				const group = all.find(([name]) => name === groups[index]?.[0]);
				if (!group || parent) return;
				parent = { query: search.getValue(), selected: index, top: view.scrollTop, translated };
				scope = [group];
				search.setValue("");
				refresh();
			} else {
				if (!parent) return done();
				scope = all;
				search.setValue(parent.query);
				translated = parent.translated;
				refresh();
				selected = Math.min(parent.selected, Math.max(0, groups.length - 1));
				restoreTop = parent.top;
				parent = undefined;
			}
			pending?.abort();
			pending = undefined;
			editing = false;
			status = "";
			tui.requestRender();
		}
		function move(delta: number) {
			if (parent || editing || groups.length < 2) return view.scrollBy(delta);
			selected = Math.max(0, Math.min(groups.length - 1, selected + delta));
			const start = starts[selected];
			if (start < view.scrollTop || start + 1 >= view.scrollTop + view.viewportHeight) view.scrollTo(start);
		}
		function scroll(delta: number) {
			view.scrollBy(delta);
			if (!parent && groups.length) {
				const first = starts.findIndex(row => row >= view.scrollTop && row < view.scrollTop + view.viewportHeight);
				selected = first >= 0 ? first : starts.findLastIndex(row => row <= view.scrollTop);
			}
		}
		async function toggleTranslation(force = false) {
			if (!config || pending) return;
			status = "";
			if (!force && (translated || scope.every(([, cmds]) => cmds.every(c => !c.description || translations.has(c))))) {
				translated = !translated;
			} else {
				const request = new AbortController();
				const timeout = AbortSignal.timeout(60_000);
				pending = request;
				tui.requestRender();
				try {
					const result = await translate(ctx.modelRegistry, config, scope,
						AbortSignal.any([request.signal, timeout]), force);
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
			refresh();
			tui.requestRender();
		}
		return {
			dispose() { pending?.abort(); },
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
				else if (keys.matches(data, "tui.select.confirm")) return switchPanel(selected);
				else if (matchesKey(data, "t")) void toggleTranslation();
				else if (matchesKey(data, "r")) void toggleTranslation(true);
				if (previous !== search.getValue()) refresh();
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
					if (row >= 0 && groups[index]) {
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
				const top = view.scrollTop;
				const visible = lines.slice(top, top + height);
				const marker = starts[selected] - top;
				if (!parent && groups.length && visible[marker]) {
					visible[marker] = theme.fg("accent", "›") + visible[marker].replace(/^ /, "");
				}
				const progress = lines.length > height ? `  ${top + 1}–${top + visible.length}/${lines.length}` : "";
				const count = groups.reduce((sum, [, commands]) => sum + commands.length, 0);
				const stats = inner >= 48 ? ` · ${groups.length} plugins · ${count} commands` : "";
				const title = truncateToWidth(` ${parent ? "Plugin details" : "Plugin commands"}${stats}${progress} `, inner);
				let actions = parent ? " q Back  / Search" : " q Close  / Search  ↑↓ j/k  Enter Details";
				if (!parent && inner < 40) actions = " q Close  / Search  ↑↓ j/k Enter";
				if (editing) actions = " Enter Keep  Esc Clear";
				if (pending) actions = " Translating…  " + actions.trimStart();
				else if (status) actions = ` ${status}  ${actions.trimStart()}`;
				if (!editing && config && !pending) {
					actions += `  t ${translated ? "Original" : config.language}  `;
					if (visibleWidth(actions + refreshLabel) <= inner) refreshX = 1 + visibleWidth(actions);
					actions += refreshX >= 0 ? refreshLabel : "r Redo";
				}
				if (!editing && query) actions += "  Esc Clear";
				const scrollHint = parent && !editing ? "  ↑↓ j/k Scroll  PgUp/PgDn" : "  PgUp/PgDn";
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
}

export default function (pi: ExtensionAPI) {
	function groups() {
		const commands = pi.getCommands().filter((cmd) => cmd.source === "extension");
		return [...Map.groupBy(commands, pluginName)].sort(([a], [b]) => a.localeCompare(b));
	}

	pi.registerCommand("commands", {
		description: "Browse extension commands by plugin; /commands [plugin] filters, /commands setting configures translations, /commands clean clears cached translations.",
		getArgumentCompletions(prefix) {
			// Enter accepts an argument suggestion instead of submitting a partial search.
			if (prefix) return null;
			const items = groups().map(([name, cmds]) => ({
				value: name, label: name, description: `${cmds.length} commands`,
			}));
			items.unshift(
				{ value: "setting", label: "setting", description: "Configure the translation model and target language, or disable translations" },
				{ value: "clean", label: "clean", description: "Clear all cached translations, keeping settings" },
			);
			return items;
		},
		async handler(args, ctx) {
			const configure = args.trim() === "setting";
			const clean = args.trim() === "clean";
			if (ctx.mode !== "tui") {
				if (clean) return ctx.ui.notify("Clear cached translations in the TUI.", "warning");
				if (configure) return ctx.ui.notify("Configure translation in the TUI.", "warning");
				return showCommands(ctx, groups(), args);
			}
			const { getAgentDir } = await import("@earendil-works/pi-coding-agent");
			const directory = join(getAgentDir(), "pi-command-browser");
			const cacheDir = join(directory, "translations");
			if (clean && !await ctx.ui.confirm("Clear all cached translations?", "This affects all plugins, models and languages. Settings will be kept.")) return;
			const plugins = clean || configure ? [] : groups();
			if (!configure) {
				try {
					const removed = cleanTranslationCache(cacheDir, clean ? "all" : new Set(plugins.map(([name]) => name)));
					if (clean) return ctx.ui.notify(`Translation cache files removed: ${removed}`, "info");
				} catch {
					ctx.ui.notify(`Cache cleanup failed. Check ${cacheDir}`, "warning");
					if (clean) return;
				}
			}
			const settingsPath = join(directory, "settings.json");
			let config;
			try {
				config = readTranslation(settingsPath);
			} catch {
				ctx.ui.notify(`Translation disabled. Check settings: ${settingsPath}`, "warning");
			}
			if (configure) return configureTranslation(ctx, settingsPath, config);
			return showCommands(ctx, plugins, args, config && { ...config, cacheDir });
		},
	});
}
