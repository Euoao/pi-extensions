import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import register, { getArguments, searchCommands } from "../index.ts";
import { cleanTranslationCache, readTranslation, showSettings, translate } from "../src/i18n.ts";

const pkg = { origin: "package", source: "npm:@example/pi-usage" };
const commands = [
	{ source: "extension", name: "usage", description: "Show usage", sourceInfo: pkg },
	{ source: "extension", name: "fast:1", sourceInfo: pkg },
	{ source: "extension", name: "fast:2", sourceInfo: { origin: "top-level", path: "/tmp/a.ts" } },
	{ source: "extension", name: "other", sourceInfo: { origin: "top-level", path: "/tmp/b.ts" } },
	{ source: "skill", name: "skill:hidden", sourceInfo: pkg },
	{ source: "prompt", name: "hidden", sourceInfo: pkg },
];
const groups = [[pkg.source, commands.slice(0, 2)], ["/tmp/a.ts", [commands[2]]]];
assert.deepEqual(searchCommands(groups, "  EXAMPLE  "), [groups[0]]);
assert.deepEqual(searchCommands(groups, "/FAST"), [[pkg.source, [commands[1]]], groups[1]]);
assert.deepEqual(searchCommands(groups, "show"), [[pkg.source, [commands[0]]]]);
assert.deepEqual(searchCommands(groups, "missing"), []);
assert.deepEqual(searchCommands(groups, " "), groups);

const registered = new Map();
let start;
register({
	on(event, handler) { assert.equal(event, "session_start"); start = handler; },
	getCommands: () => commands,
	registerCommand(name, spec) { registered.set(name, spec); },
});
assert.deepEqual([...registered.keys()].sort(), ["commands", "commands-settings"]);
const command = registered.get("commands");
let text;
const ctx = { mode: "rpc", ui: { notify(message) { text = message; } } };
start({}, ctx);
await command.handler("", ctx);
assert.match(text, /\/tmp\/a.ts \(1\)\n  \/fast:2/);
assert.match(text, /\/tmp\/b.ts \(1\)\n  \/other/);
assert.doesNotMatch(text, /hidden/);
await command.handler("  PI-usage  ", ctx);
assert.equal(text, "npm:@example/pi-usage (2)\n  /fast:1\n  /usage  Show usage");
assert.match(command.description, /^Browse extension commands/);
assert.deepEqual(command.getArgumentCompletions("").map(c => c.value).sort(), ["/tmp/a.ts", "/tmp/b.ts", pkg.source]);
assert.equal(command.getArgumentCompletions("pi-usage"), null);
commands.splice(0, 2);
await command.handler("pi-usage", ctx);
assert.match(text, /No matching extension commands/);
for (const keyword of ["setting", "clean"]) {
	commands.push({ source: "extension", name: keyword, sourceInfo: { ...pkg, source: `npm:${keyword}-tools` } });
	await command.handler(keyword, ctx);
	assert.equal(text, `npm:${keyword}-tools (1)\n  /${keyword}`);
}
await registered.get("commands-settings").handler("", ctx);
assert.match(text, /TUI/);

const dir = mkdtempSync(join(tmpdir(), "commands-test-"));
const path = join(dir, "pi-command-browser", "settings.json");
const model = { provider: "test", id: "local/model" };
const config = { provider: model.provider, model: model.id, language: "简体中文" };
try {
	assert.equal(readTranslation(path), undefined);
	const cacheDir = join(dir, "pi-command-browser", "translations");
	const setup = {
		modelRegistry: { getAvailable: () => [model] },
		ui: { select: async (_title, options) => options[0], input: async () => config.language, notify() {} },
	};
	const open = () => showSettings(setup, { path, cacheDir, current: readTranslation(path) });
	await open();
	assert.deepEqual(readTranslation(path), config);
	setup.ui.input = async () => undefined;
	await open();
	assert.deepEqual(readTranslation(path), config);
	let action;
	setup.ui.select = async (title, options) => {
		assert.match(title, /test\/local\/model → 简体中文/);
		assert.deepEqual(options, ["Configure translation", "Turn off translation", "Clear translation cache"]);
		return action;
	};
	await open();
	assert.deepEqual(readTranslation(path), config);
	mkdirSync(cacheDir);
	const file = join(cacheDir, "c".repeat(64) + ".json");
	writeFileSync(file, "{}");
	action = "Clear translation cache";
	setup.ui.confirm = async () => false;
	await open();
	assert.ok(existsSync(file));
	setup.ui.confirm = async () => true;
	await open();
	assert.ok(!existsSync(file));
	assert.deepEqual(readTranslation(path), config);
	writeFileSync(file, "{}");
	action = "Turn off translation";
	await open();
	assert.equal(readTranslation(path), undefined);
	assert.ok(existsSync(file));
	writeFileSync(path, "{}");
	assert.throws(() => readTranslation(path));
} finally {
	rmSync(dir, { recursive: true });
}

const signal = new AbortController().signal;
const [usage, fast] = groups[0][1];
const args = await getArguments({
	async getSuggestions(lines, line, col, options) {
		assert.deepEqual([lines, line, col], [["/fast:1 "], 0, 8]);
		assert.equal(options.signal, signal);
		return { prefix: "", items: [
			{ value: "usage", label: "Stats", description: "Show\nstatistics" },
			{ value: "config", label: "Config" },
			{ value: "", label: "Empty" },
			{ value: "bad\ninput", label: "Unsafe" },
		] };
	},
}, fast, signal);
test("filter files and resource values without rejecting plain arguments or path-like labels", async () => {
	const keep = ["usage", "cache-clear", "config set", "dev", "prod", "true", "fast:1"];
	const skip = ["/tmp/file", "~/repo", "./src", "../config", "src/index.ts", "C:\\Users\\demo", "@/tmp/file",
		"openai/gpt-5", "feat/test", "https://example.com", "npm:package", "git:repo"];
	const items = [...keep, ...skip].map(value => ({ value, label: "a/b" }));
	items.push({ value: "file.txt", label: "file", trigger: "@" });
	const result = await getArguments({ getSuggestions: async () => ({ prefix: "", items }) }, fast, signal);
	assert.deepEqual(result.map(item => item.name), keep.map(value => `fast:1 ${value}`));
});

test("argument rows preserve the invocation name and match labels, values and translations", async () => {
	assert.deepEqual(args.map(a => [a.name, a.argumentLabel, a.description]), [
		["fast:1 usage", "Stats", "Show statistics"], ["fast:1 config", "config", "Config"],
	]);
	assert.deepEqual(await getArguments({ getSuggestions: async () => null }, fast, signal), []);
	const expanded = new Map([[fast, args]]);
	assert.deepEqual(searchCommands([groups[0]], "", undefined, expanded)[0][1], [usage, fast, ...args]);
	for (const query of ["stats", "fast:1 usage", "统计"]) {
		const hits = searchCommands(groups, query, new Map([[args[0], "统计"]]), expanded);
		assert.deepEqual(hits, [[pkg.source, [fast, args[0]]]]);
	}
});

test("label-only help becomes translatable without changing invocation values", async () => {
	const items = [
		{ value: "settings", label: "Open configuration overlay [settings]" },
		{ value: "cleanup", label: "Remove orphaned pending files [cleanup]", description: "  " },
		{ value: "status", label: "status" },
		{ value: "bare", label: "" },
		{ value: "config set", label: "Configure", description: "Set a value" },
		{ value: "safe", label: "Show\nstatus\u001b" },
	];
	const result = await getArguments({ getSuggestions: async () => ({ prefix: "", items }) }, fast, signal);
	assert.deepEqual(result.map(item => [item.name, item.argumentLabel, item.description]), [
		["fast:1 settings", "settings", items[0].label],
		["fast:1 cleanup", "cleanup", items[1].label],
		["fast:1 status", "status", undefined],
		["fast:1 bare", "bare", undefined],
		["fast:1 config set", "Configure", "Set a value"],
		["fast:1 safe", "safe", "Show status"],
	]);
});

const calls = [];
let output;
let stopReason = "stop";
const registry = {
	find: (provider, id) => provider === model.provider && id === model.id ? model : undefined,
	async complete(selected, request, options) {
		assert.equal(selected, model);
		assert.equal(options.signal, signal);
		assert.equal(request.messages.length, 1);
		const originals = Object.values(JSON.parse(request.messages[0].content));
		calls.push(originals);
		const text = output ?? JSON.stringify({ ...originals.map(s => `译文 ${s}`) });
		return { stopReason, content: [{ type: "text", text }], errorMessage: "private provider detail" };
	},
};
test("argument cache reuses translations across models, isolates plugins and languages, and preserves entries on failure", async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), "arguments-cache-"));
	const settings = { ...config, cacheDir };
	const suggestions = [["plugin-a", structuredClone(args)]];
	try {
		const cacheRegistry = { ...registry, async complete(_model, request) {
			const originals = Object.values(JSON.parse(request.messages[0].content));
			return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ ...originals.map(s => `译 ${s}`) }) }] };
		} };
		await translate(cacheRegistry, settings, [], signal, false, suggestions);
		await assert.rejects(translate({ find: () => undefined }, settings, [], signal, false, [["plugin-b", args]]), { message: "Model not found" });
		assert.equal((await translate({}, { ...settings, provider: "other", model: "other" }, [], signal, false, suggestions)).translations.size, args.length);
		await assert.rejects(translate({ find: () => undefined }, { ...settings, language: "fr" }, [], signal, false, suggestions), { message: "Model not found" });
		await assert.rejects(translate({ find: () => undefined }, { ...settings, model: "other" }, [], signal, true, suggestions), { message: "Model not found" });
		const replacement = { find: () => ({ provider: "other", id: "other" }), async complete(selected, request) {
			assert.equal(selected.provider, "other");
			assert.equal(selected.id, "other");
			const originals = Object.values(JSON.parse(request.messages[0].content));
			return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ ...originals.map(s => `新模型 ${s}`) }) }] };
		} };
		await translate(replacement, { ...settings, provider: "other", model: "other" }, [], signal, true, suggestions);
		assert.match((await translate({}, settings, [], signal, false, suggestions)).translations.get(suggestions[0][1][0]), /^新模型 /);
		assert.equal(readdirSync(cacheDir).length, 1);
		assert.equal((await translate({ find: () => undefined }, settings, [], signal, false, structuredClone(suggestions))).translations.size, args.length);
	} finally {
		rmSync(cacheDir, { recursive: true });
	}
});

test("legacy model caches migrate across providers without requests and preserve unexpanded arguments", async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), "legacy-cache-"));
	const settings = { ...config, provider: "new", model: "new", cacheDir };
	const plugin = groups[0][0];
	const save = (model, commands, arguments_) => {
		const identity = { plugin, ...config, model };
		const id = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
		const path = join(cacheDir, `${id}.json`);
		writeFileSync(path, JSON.stringify({ ...identity, commands, arguments: arguments_ }));
		return path;
	};
	try {
		const old = save("old", { usage: { original: usage.description, translation: "旧译文" } }, {
			[args[0].name]: { original: args[0].description, translation: "统计译文" },
		});
		utimesSync(old, new Date(0), new Date(0));
		save("recent", { usage: { original: usage.description, translation: "新译文" } }, {
			[args[1].name]: { original: args[1].description, translation: "配置译文" },
		});
		writeFileSync(join(cacheDir, "b".repeat(64) + ".json"), "{");
		const reused = await translate({}, settings, groups, signal);
		assert.equal(reused.saveFailed, false);
		assert.equal(reused.translations.get(usage), "新译文");
		assert.deepEqual([...(await translate({}, settings, [], signal, false, [[plugin, args]])).translations.values()], ["统计译文", "配置译文"]);
		const migrated = readdirSync(cacheDir).map(name => {
			try { return JSON.parse(readFileSync(join(cacheDir, name), "utf8")); } catch { return undefined; }
		}).find(file => file?.plugin === plugin && !file.model);
		assert.ok(migrated);
		assert.equal(migrated.provider, undefined);
	} finally {
		rmSync(cacheDir, { recursive: true });
	}
});

const cacheDir = mkdtempSync(join(tmpdir(), "commands-cache-"));
const settings = { ...config, cacheDir };
try {
	const other = { name: "test", description: "Show usage" };
	const both = [groups[0], ["../other", [other]]];
	output = '```json\n{"0":"查看用量"}\n```';
	const { translations } = await translate(registry, settings, both, signal);
	assert.equal(translations.get(usage), "查看用量");
	assert.deepEqual(searchCommands(groups, "用量", translations), [[pkg.source, [usage]]]);
	assert.deepEqual(calls, [["Show usage"]]);
	const files = readdirSync(cacheDir).map(file => JSON.parse(readFileSync(join(cacheDir, file), "utf8")));
	assert.equal(files.length, 2);
	assert.deepEqual(files.find(f => f.plugin === pkg.source).commands.usage, { original: "Show usage", translation: "查看用量" });
	const offline = await translate({}, { ...settings, provider: "other", model: "other" }, structuredClone(both), signal);
	assert.deepEqual([...offline.translations.values()], ["查看用量", "查看用量"]);
	output = undefined;
	other.description = "Changed";
	await translate(registry, settings, both, signal);
	assert.deepEqual(calls[1], ["Changed"]);
	both[1][1].push({ name: "new", description: "New" });
	await translate(registry, settings, both, signal);
	assert.deepEqual(calls[2], ["New"]);
	await translate(registry, settings, [both[1]], signal, true);
	assert.deepEqual(calls[3], ["Changed", "New"]);
	await translate(registry, { ...settings, language: "fr" }, both, signal);
	assert.deepEqual(calls[4], ["Show usage", "Changed", "New"]);
	await assert.rejects(translate(registry, { ...settings, model: "missing" }, both, signal, true), { message: "Model not found" });
	for ([stopReason, output] of [["error", ""], ["length", ""], ["stop", "private response"]]) {
		const message = { error: "Model request failed", length: "Model output truncated", stop: "Invalid model JSON" }[stopReason];
		await assert.rejects(translate(registry, settings, [groups[0]], signal, true), { message });
	}
	for (output of ['"invalid"', '{}', '["not an object"]', '{"0":"\\u001b[31m"}']) {
		await assert.rejects(translate(registry, settings, [groups[0]], signal, true), { message: "Invalid translation entries" });
	}
	assert.equal((await translate({}, settings, both, signal)).translations.get(usage), "查看用量");
	output = '{"0":"新版译文"}';
	const blocked = { ...settings, cacheDir: join(cacheDir, readdirSync(cacheDir)[0]) };
	await assert.rejects(translate(registry, blocked, [groups[0]], signal), { message: "Cache read failed" });
	const unsaved = await translate(registry, blocked, [groups[0]], signal, true);
	assert.equal(unsaved.saveFailed, true);
	assert.equal(unsaved.translations.get(usage), "新版译文");
	await translate(registry, settings, [groups[0]], signal, true);
	assert.equal((await translate({}, settings, both, signal)).translations.get(usage), "新版译文");
	output = undefined;
	const withArgs = await translate(registry, settings, [groups[0]], signal, false, [[groups[0][0], args]]);
	assert.deepEqual(calls.at(-1), ["Show statistics", "Config"]);
	assert.equal(withArgs.translations.get(args[0]), "译文 Show statistics");
	const argumentGroups = [[groups[0][0], structuredClone(args)]];
	const beforeArguments = calls.length;
	const reusedArgs = await translate({}, settings, [], signal, false, argumentGroups);
	assert.equal(reusedArgs.translations.get(argumentGroups[0][1][0]), "译文 Show statistics");
	assert.equal(calls.length, beforeArguments);
	argumentGroups[0][1][0].description = "Changed argument";
	await translate(registry, settings, [], signal, false, argumentGroups);
	assert.deepEqual(calls.at(-1), ["Changed argument"]);
	await translate(registry, settings, [], signal, true, [[groups[0][0], [args[1]]]]);
	assert.deepEqual(calls.at(-1), ["Config"]);
	await translate({}, settings, [groups[0]], signal);
	assert.equal((await translate({}, settings, [], signal, false, argumentGroups)).translations.size, 2);

	const day = 86_400_000;
	const old = new Date(Date.now() - 31 * day);
	const cached = readdirSync(cacheDir).map(name => join(cacheDir, name));
	for (const file of cached) utimesSync(file, old, old);
	const unrelated = join(cacheDir, "other.json");
	writeFileSync(unrelated, "keep");
	utimesSync(unrelated, old, old);
	const link = join(cacheDir, "a".repeat(64) + ".json");
	symlinkSync(unrelated, link);
	const broken = join(cacheDir, "b".repeat(64) + ".json");
	writeFileSync(broken, "{");
	utimesSync(broken, old, old);
	await translate({}, settings, [groups[0]], signal);
	const loaded = new Set([both[1][0]]);
	assert.equal(cleanTranslationCache(cacheDir, loaded), 1);
	const kept = cached.filter(file => existsSync(file)).map(file => JSON.parse(readFileSync(file, "utf8")));
	assert.equal(kept.find(f => f.plugin === pkg.source).commands.usage.translation, "新版译文");
	assert.deepEqual(kept.filter(f => loaded.has(f.plugin)).map(f => f.language).sort(), ["fr", config.language]);
	assert.equal(cleanTranslationCache(cacheDir, new Set()), 0);
	const yesterday = new Date(Date.now() - day - 1000);
	utimesSync(join(cacheDir, ".last-clean"), yesterday, yesterday);
	assert.equal(cleanTranslationCache(cacheDir, new Set()), 2);
	assert.ok(existsSync(broken));
	assert.equal(cleanTranslationCache(cacheDir, "all"), 2);
	assert.equal(cleanTranslationCache(cacheDir, "all"), 0);
	assert.equal(readFileSync(link, "utf8"), "keep");
} finally {
	rmSync(cacheDir, { recursive: true });
}

// The release workflow runs without installing Pi's peer dependencies.
test("Pi overlay expands on demand, ignores late replies and fills the editor", async t => {
	try {
		import.meta.resolve("@earendil-works/pi-coding-agent");
		import.meta.resolve("@earendil-works/pi-tui");
	} catch (error) {
		if (error.code === "ERR_MODULE_NOT_FOUND") return t.skip("Pi not installed");
		throw error;
	}
	const { CombinedAutocompleteProvider, getKeybindings } = await import("@earendil-works/pi-tui");
	const previous = process.env.PI_CODING_AGENT_DIR;
	const agent = mkdtempSync(join(tmpdir(), "commands-overlay-"));
	process.env.PI_CODING_AGENT_DIR = agent;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(agent, { recursive: true });
	});
	mkdirSync(join(agent, "pi-command-browser"));
	writeFileSync(join(agent, "pi-command-browser", "settings.json"), JSON.stringify({ enabled: true, ...config }));
	const translatedBatches = [];
	const late = Promise.withResolvers();
	let requests = 0;
	const provider = new CombinedAutocompleteProvider([{
		name: fast.name,
		getArgumentCompletions(prefix) {
			assert.equal(prefix, "");
			if (++requests === 1) return late.promise;
			if (requests === 2) throw new Error("private provider detail");
			return [{ value: "usage", label: "Stats", description: "Show statistics" }];
		},
	}, {
		name: usage.name,
		getArgumentCompletions: () => [{ value: "/tmp/private", label: "File", description: "Private path" }],
	}], agent);
	commands.push(fast, usage);
	let editor;
	const tui = { terminal: { rows: 20 }, requestRender() {} };
	const theme = { bold: s => s, fg: (_, s) => s };
	const context = { mode: "tui", modelRegistry: {
		find: () => model,
		async complete(_, request) {
			const texts = Object.values(JSON.parse(request.messages[0].content));
			translatedBatches.push(texts);
			return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ ...texts.map(text => `译 ${text}`) }) }] };
		},
	}, ui: {
		addAutocompleteProvider(factory) { assert.equal(factory(provider), provider); },
		setEditorText(text) { editor = text; },
		async custom(factory) {
			let result;
			const panel = factory(tui, theme, getKeybindings(), value => { result = value; });
			const render = () => panel.render(80).join("\n");
			const key = data => { panel.handleInput(data); return render(); };
			const tick = () => new Promise(resolve => setImmediate(resolve));
			assert.match(key("\r"), /╭ npm:@example\/pi-usage \(2\)/);
			assert.match(render(), /Space Toggle  a Expand All/);
			assert.equal(requests, 0);
			assert.match(key("\x1b[C"), /Loading/);
			key("j");
			late.resolve([{ label: "Stale", value: "stale" }]);
			await tick();
			assert.doesNotMatch(render(), /Stale/);
			key("\x1b[C");
			await tick();
			assert.match(render(), /No completions/);
			key("k");
			key("\x1b[C");
			await tick();
			assert.match(render(), /Completion lookup failed/);
			assert.doesNotMatch(render(), /private provider detail/);
			key("\x1b[C");
			await tick();
			assert.match(render(), /Stats  Show statistics/);
			assert.doesNotMatch(key("\x1b[D"), /Stats/);
			key("l");
			await tick();
			assert.match(render(), /Stats/);
			assert.doesNotMatch(key("h"), /Stats/);
			key("l");
			await tick();
			assert.match(key("j"), /› +Stats/);
			assert.match(key("q"), /Plugin commands/);
			assert.match(key("j"), /› +▸ \/fast:1/);
			key("t");
			await tick();
			assert.match(render(), /译 Show usage/);
			assert.match(key(" "), /t Translate missing/);
			assert.deepEqual(translatedBatches, [["Show usage"]]);
			key("t");
			await tick();
			assert.match(render(), /Stats  译 Show statistics/);
			assert.deepEqual(translatedBatches, [["Show usage"], ["Show statistics"]]);
			assert.match(key("t"), /Stats  Show statistics/);
			assert.doesNotMatch(key(" "), /Stats/);
			assert.match(key("a"), /Stats/);
			assert.doesNotMatch(key("a"), /Stats/);
			key("l");
			assert.equal(requests, 3);
			assert.match(key("j"), /› +Stats/);
			key("\r");
			panel.dispose();
			return result;
		},
	} };
	start({}, context);
	await command.handler("pi-usage", context);
	assert.equal(editor, "/fast:1 usage");

	const batchPkg = { ...pkg, source: "npm:batch" };
	const batchCommands = Array.from({ length: 6 }, (_, i) => ({ ...fast, name: `cmd${i}`, sourceInfo: batchPkg }));
	commands.push(...batchCommands);
	const waiting = Promise.withResolvers();
	const seen = [];
	let delay = true;
	context.ui.addAutocompleteProvider = factory => factory({
		async getSuggestions([line]) {
			seen.push(line);
			if (delay) await waiting.promise;
			return { prefix: "", items: [{ value: "child", label: `child-${line.trim()}` }] };
		},
	});
	context.ui.custom = async factory => {
		const panel = factory(tui, theme, getKeybindings(), () => {});
		const key = data => { panel.handleInput(data); return panel.render(100).join("\n"); };
		const tick = () => new Promise(resolve => setImmediate(resolve));
		tui.terminal.rows = 40;
		assert.match(key("a"), /a Cancel/);
		assert.equal(seen.length, 4);
		key("a");
		waiting.resolve();
		await tick();
		assert.equal(seen.length, 4);
		delay = false;
		for (const char of "/cmd2\r") key(char);
		key("a");
		await tick();
		assert.deepEqual(seen.slice(4), ["/cmd2 "]);
		assert.match(key("\x1b"), /child-\/cmd2/);
		key("a");
		await tick();
		const screen = panel.render(100).join("\n");
		assert.equal(screen.match(/child-/g).length, 6);
		assert.match(screen, /a Collapse All/);
		assert.doesNotMatch(key("a"), /child-/);
		assert.equal(key("a").match(/child-/g).length, 6);
		assert.equal(seen.length, 10);
		panel.dispose();
	};
	start({}, context);
	await command.handler("npm:batch", context);

	const blackhole = { ...usage, name: "blackhole", sourceInfo: { ...pkg, source: "npm:pi-blackhole" } };
	commands.push(blackhole);
	const labels = [
		{ value: "settings", label: "Open configuration overlay [settings]" },
		{ value: "changelog", label: "Display changelog [changelog]" },
	];
	context.ui.addAutocompleteProvider = factory => factory(new CombinedAutocompleteProvider([{
		name: blackhole.name, getArgumentCompletions: () => labels,
	}], agent));
	context.ui.custom = async factory => {
		let result;
		const panel = factory(tui, theme, getKeybindings(), value => { result = value; });
		const render = () => panel.render(110).join("\n");
		const key = data => { panel.handleInput(data); return render(); };
		const tick = () => new Promise(resolve => setImmediate(resolve));
		key("t");
		await tick();
		key("j");
		key(" ");
		await tick();
		assert.match(render(), /t Translate missing/);
		assert.match(render(), /settings  Open configuration overlay \[settings\]/);
		const before = translatedBatches.length;
		key("t");
		await tick();
		assert.equal(translatedBatches.length, before + 1);
		assert.deepEqual(translatedBatches.at(-1), labels.map(item => item.label));
		assert.match(render(), /settings  译 Open configuration overlay \[settings\]/);
		assert.match(render(), /t Original/);
		assert.match(key("t"), /settings  Open configuration overlay \[settings\]/);
		key("t");
		assert.equal(translatedBatches.length, before + 1);
		for (const char of "/译 Display\r") key(char);
		assert.match(render(), /changelog  译 Display changelog/);
		assert.doesNotMatch(render(), /settings  /);
		key("\x1b");
		key("\r"); // Enter the plugin details from its heading.
		key(" ");
		assert.match(render(), /settings  译 Open configuration overlay/);
		key("r");
		await tick();
		assert.match(render(), /changelog  译 Display changelog/);
		key("j");
		key("\r");
		panel.dispose();
		return result;
	};
	start({}, context);
	await command.handler("pi-blackhole", context);
	assert.equal(editor, "/blackhole settings");
	const beforeReopen = translatedBatches.length;
	context.ui.custom = async factory => {
		const panel = factory(tui, theme, getKeybindings(), () => {});
		panel.handleInput("t");
		await new Promise(resolve => setImmediate(resolve));
		panel.handleInput("j");
		panel.handleInput("a");
		await new Promise(resolve => setImmediate(resolve));
		panel.handleInput("t");
		await new Promise(resolve => setImmediate(resolve));
		assert.match(panel.render(110).join("\n"), /settings  译 Open configuration overlay/);
		assert.equal(translatedBatches.length, beforeReopen);
		panel.dispose();
	};
	await command.handler("pi-blackhole", context);
});
