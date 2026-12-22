import { isIP } from "node:net";
import { cleanupSessionResources } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { manageCore } from "./src/core.ts";
import { Daemon, type Preference, type Status } from "./src/daemon.ts";
import { choose, clean, commands, completions, deviceRows, homeRows, label, preferences, prefKeys, settingRows } from "./src/panel.ts";
import { installed, loadProxy, protocol } from "./src/runtime.ts";
import { loginLink } from "./src/login.ts";
import { intercept, route } from "./src/proxy.ts";

// Only the opt-in survives a session replacement, not credentials or a disk preference.
const enabledKey = Symbol.for("@euoao/pi-tailnet.enabled");
const instance = globalThis as typeof globalThis & { [enabledKey]?: boolean };

function details(s: Status, enabled: boolean) {
	return [
		`This Pi: ${enabled ? (s.ready ? "on" : "on (blocked)") : "off"}`,
		`Shared node: ${s.state}${s.ip ? ` · ${s.ip}` : ""} · ${s.clients} Pi instance(s)`,
		`Exit: ${s.exit ? label(s) : "none"}${s.exit && !s.ready ? " (unavailable)" : ""}`,
		`Core: ${s.version ?? "legacy"} · Approved exit subnets: ${s.subnets ?? "unknown"}`,
		...(s.hostname ? [`Device: ${clean(s.hostname)} · ${clean(s.tailnet || "Tailnet")} · ${s.online ?? 0} online`] : []),
		...(s.settings ? [prefKeys.map(key => `${key}: ${s.settings![key] ? "on" : "off"}`).join(" · ")] : []),
	].join("\n");
}

export default function tailnet(pi: ExtensionAPI) {
	let daemon: Daemon;
	let restore: ReturnType<typeof route> | undefined;
	let poll: NodeJS.Timeout | undefined;
	let closed = false;
	let busy = false;
	let lastStatus: string | undefined;

	function footer(ctx: ExtensionContext, s?: Status) {
		const text = !restore ? undefined : s?.ready ? `TS: ${label(s)}` : "TS: blocked";
		if (text !== lastStatus && ctx.hasUI) ctx.ui.setStatus("pi-tailnet", text);
		lastStatus = text;
	}

	function runtime() {
		try {
			const core = installed();
			if (core) return core;
		} catch {
			throw new Error("Damaged or incompatible Tailscale core. Repair with /ts core install");
		}
		throw new Error("Tailscale core not installed. Use /ts core install");
	}

	async function attach() {
		const core = runtime();
		const s = await daemon.attach(core.binary);
		if (s.protocol !== protocol || s.version !== core.version) throw new Error("Different core running. Close all Pi clients for 60 seconds, then retry");
		return s;
	}

	async function toggle(ctx: ExtensionContext, on: boolean) {
		if (!!restore === on) return;
		// Drop cached provider WebSockets from the previous route.
		cleanupSessionResources(ctx.sessionManager.getSessionId());
		if (on) {
			await daemon.prepare();
			if (closed) return;
			restore = route(daemon.socket, loadProxy(runtime().proxy), pi.getSettings().httpIdleTimeoutMs);
			instance[enabledKey] = true;
			let polling = false;
			poll = setInterval(async () => {
				if (busy || polling || closed || !restore) return;
				polling = true;
				const s = await daemon.call("status").catch(() => undefined);
				if (!closed && !busy) footer(ctx, s);
				polling = false;
			}, 5_000).unref();
		} else {
			clearInterval(poll);
			delete instance[enabledKey];
			const stop = restore;
			restore = undefined;
			await stop?.();
		}
	}

	pi.on("session_start", async (_, ctx) => {
		closed = false;
		daemon = new Daemon(getAgentDir());
		if (!instance[enabledKey]) return;
		try {
			const s = await attach();
			if (closed) return;
			await toggle(ctx, true);
			footer(ctx, s);
		} catch (error) {
			if (closed) return;
			if (instance[enabledKey] && !restore) restore = intercept();
			footer(ctx);
			if (ctx.hasUI) ctx.ui.notify(`Tailscale blocked: ${error}`, "error");
		}
	});

	pi.on("session_shutdown", async ({ reason }, ctx) => {
		closed = true;
		clearInterval(poll);
		daemon.close();
		if (reason === "quit") delete instance[enabledKey];
		await restore?.();
		restore = undefined;
		footer(ctx);
	});

	async function login(ctx: ExtensionCommandContext, s: Status) {
		if (s.state === "Running") return s;
		s = await daemon.call("login");
		if (!s.authURL) return s;
		const link = loginLink(s.authURL, ctx.mode === "tui");
		await ctx.ui.confirm("Tailscale login", `Confirm after signing in. If the browser didn't open, visit:\n${link}`, { blockedKind: "auth" });
		return daemon.call("status");
	}

	async function selectExit(ctx: ExtensionCommandContext, s: Status) {
		if (s.state !== "Running") throw new Error("Sign in with /ts login first");
		const rows = deviceRows(s.exits, s.exit);
		rows.unshift({ id: "", label: `${s.exit ? "○" : "✓"} None`, value: "Clear exit", help: "Routing stays blocked until a new exit is ready or you use /ts off." });
		const choice = await choose(ctx, "Pi Tailnet  /  Exit node", `${s.exits.filter(e => e.online).length} online · shared by ${s.clients} Pi client(s)`, rows, { search: true, selected: s.exit });
		if (choice === undefined) return s;
		if (choice === "") {
			if (!s.exit) return s;
			s = await daemon.call("status");
			if (!await ctx.ui.confirm("Clear the shared exit?",
				`${s.clients} Pi instance(s) connected. This closes all tunnels. Requests using the exit will be blocked until you select another exit or use /ts off.`, { blockedKind: "permission" })) return s;
			return daemon.call("exit/clear");
		}
		const exit = s.exits.find(e => e.id === choice);
		if (!exit?.online) throw new Error("Exit node unavailable");
		if (exit.id === s.exit && s.ready) return s;
		s = await daemon.call("status");
		if (!await ctx.ui.confirm(`Switch shared exit to ${clean(exit.name)}?`,
			`${s.clients} Pi instance(s) connected. This interrupts existing proxied connections for all of them.`, { blockedKind: "permission" })) return s;
		return daemon.call("exit", exit.id);
	}

	async function dashboard(ctx: ExtensionCommandContext, selected?: string) {
		let s: Status | undefined;
		let subtitle: string;
		try {
			s = await attach();
			subtitle = [s.hostname, s.ip, `${s.clients} Pi client(s)`, s.settings ? "Shared settings" : s.state === "Running" ? "Update core for settings" : "Sign in to start"].filter(Boolean).map(x => clean(x!)).join(" · ");
		} catch (error) {
			subtitle = clean((error as Error).message);
		}
		footer(ctx, s);
		const title = `Pi Tailnet  /  ${s?.tailnet ? clean(s.tailnet) : s?.state ?? "Setup"}`;
		const rows = homeRows(s, !!restore);
		return choose(ctx, title, subtitle, rows, { selected: selected ?? (s?.state === "Running" && !s.exit ? "exit" : undefined) });
	}

	async function configure(ctx: ExtensionCommandContext, s: Status, arg: string) {
		if (s.state !== "Running") throw new Error("Sign in with /ts login first");
		if (!s.settings) throw new Error("Update the runtime with /ts core for network settings");
		const choice = arg || await choose(ctx, "Pi Tailnet  /  Network settings", `Shared by ${s.clients} Pi client(s)`, settingRows(s));
		if (!choice) return s;
		const [key, value, extra] = choice.split(/\s+/);
		if (!Object.hasOwn(preferences, key) || extra || (value && value !== "on" && value !== "off")) {
			throw new Error(`Usage: /ts settings <${prefKeys.join(" | ")}> [on | off]`);
		}
		const pref = key as Preference;
		const next = value ? value === "on" : !s.settings[pref];
		if (next === s.settings[pref]) return s;
		const setting = preferences[pref];
		if (!await ctx.ui.confirm(`Turn ${setting.label} ${next ? "on" : "off"}?`,
			`${setting.help}\n\n${s.clients} Pi instance(s) connected. This changes the shared device and closes active tunnels.`, { blockedKind: "permission" })) return s;
		if (closed || !ctx.isIdle()) throw new Error("Wait for the current request to finish");
		return daemon.call("settings", `${pref}=${next ? "on" : "off"}`);
	}

	pi.registerCommand("ts", {
		description: "Open Pi Tailnet · routing, devices, exit node and settings",
		getArgumentCompletions: completions,
		async handler(args, ctx) {
			if (!ctx.hasUI) throw new Error("/ts requires interactive Pi or RPC");
			if (busy) return ctx.ui.notify("Pi Tailnet is busy. Try again.", "warning");
			busy = true;
			try {
				const direct = args.trim();
				let selected: string | undefined;
				do {
					const action = direct || await dashboard(ctx, selected);
					if (!action || closed) return;
					selected = action === "on" ? "off" : action === "off" ? "on" : action;
					await execute(ctx, action, !direct);
				} while (!direct && ctx.mode === "tui" && !closed);
			} catch (error) {
				if (!closed) ctx.ui.notify(String(error), "error");
			} finally {
				busy = false;
			}
		},
	});

	async function execute(ctx: ExtensionCommandContext, action: string, fromPanel: boolean) {
		if (action === "core" || action.startsWith("core ")) return manageCore(ctx, daemon, action.slice(4).trim(), !!restore);
		if ((action === "off" || action === "on") && !ctx.isIdle()) throw new Error("Wait for the current request to finish");
		if (action === "off") {
			await toggle(ctx, false);
			footer(ctx);
			if (!fromPanel) ctx.ui.notify("Tailscale routing off for this Pi", "info");
			return;
		}
		let s = await attach();
		if (action === "settings" || action.startsWith("settings ") || Object.hasOwn(preferences, action)) {
			s = await configure(ctx, s, action.replace(/^settings\b/, "").trim());
		} else {
			switch (action) {
				case "login": s = await login(ctx, s); break;
				case "devices": {
					if (s.state !== "Running") throw new Error("Sign in with /ts login first");
					if (s.online === undefined) throw new Error("Update the runtime with /ts core to browse devices");
					const { devices = [] } = await daemon.call("devices");
					const rows = deviceRows(devices, s.exit);
					if (ctx.mode !== "tui") return ctx.ui.notify(rows.map(r => `${r.label} · ${r.value}`).join("\n") || "No online devices", "info");
					await choose(ctx, "Pi Tailnet  /  Online devices", `${rows.length} online · ✓ selected exit`, rows, { search: true, browse: true });
					return;
				}
				case "exit": s = await selectExit(ctx, s); break;
				case "logs": {
					const { logs } = await daemon.call("logs");
					return ctx.ui.notify(logs?.map(clean).join("\n") || "No recent tunnel attempts", "info");
				}
				case "on": await toggle(ctx, true); break;
				case "status": break;
				case "logout":
					if (!await ctx.ui.confirm("Sign out the shared Tailscale node?",
						`${s.clients} Pi instance(s) connected. Proxied requests will be blocked until login and exit selection.`, { blockedKind: "permission" })) return;
					s = await daemon.call("logout");
					break;
				case "ip": {
					if (!restore || !s.ready) throw new Error("Select an exit and use /ts on first");
					const res = await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(10_000), redirect: "error" });
					const ip = (await res.text()).trim();
					if (!res.ok || !isIP(ip)) throw new Error("Could not verify public IP");
					return ctx.ui.notify(`Tailscale public IP: ${ip}`, "info");
				}
				default: throw new Error(`Usage: /ts ${Object.keys(commands).join(" | ")}`);
			}
		}
		footer(ctx, s);
		if (!fromPanel) ctx.ui.notify(details(s, !!restore), restore && !s.ready ? "warning" : "info");
	}
}
