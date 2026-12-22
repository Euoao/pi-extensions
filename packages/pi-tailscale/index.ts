import { isIP } from "node:net";
import { stripVTControlCharacters } from "node:util";
import { cleanupSessionResources } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { coreActions, manageCore } from "./src/core.ts";
import { Daemon, type Status } from "./src/daemon.ts";
import { installed, loadProxy, protocol } from "./src/runtime.ts";
import { loginLink } from "./src/login.ts";
import { intercept, route } from "./src/proxy.ts";

const actions = ["login", "exit", "on", "off", "status", "core", "logs", "ip", "logout"] as const;
// Only the opt-in survives a session replacement, not credentials or a disk preference.
const enabledKey = Symbol.for("@euoao/pi-tailscale.enabled");
const instance = globalThis as typeof globalThis & { [enabledKey]?: boolean };

function displayName(value: string) {
	return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}]/gu, "");
}

function label(s: Status) {
	return displayName(s.exits.find(e => e.id === s.exit)?.name || s.exit || "none");
}

function details(s: Status, enabled: boolean) {
	return [
		`This Pi: ${enabled ? (s.ready ? "on" : "on (blocked)") : "off"}`,
		`Shared node: ${s.state}${s.ip ? ` · ${s.ip}` : ""} · ${s.clients} Pi instance(s)`,
		`Exit: ${label(s)}${s.exit && !s.ready ? " (unavailable)" : ""}`,
		`Core: ${s.version ?? "legacy"} · Approved exit subnets: ${s.subnets ?? "unknown"}`,
	].join("\n");
}

export default function tailscale(pi: ExtensionAPI) {
	let daemon: Daemon;
	let restore: ReturnType<typeof route> | undefined;
	let poll: NodeJS.Timeout | undefined;
	let closed = false;
	let busy = false;
	let lastStatus: string | undefined;

	function footer(ctx: ExtensionContext, s?: Status) {
		const text = !restore ? undefined : s?.ready ? `TS: ${label(s)}` : "TS: blocked";
		if (text !== lastStatus && ctx.hasUI) ctx.ui.setStatus("pi-tailscale", text);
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
			if (instance[enabledKey] && !restore) restore = intercept();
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
		const exits = s.exits.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
		const none = `${s.exit ? "" : "✓ "}None · no shared exit`;
		const choices = exits.map(e => `${e.id === s.exit ? "✓ " : ""}${displayName(e.name)} · ${displayName(e.id)}${e.online ? "" : " (offline)"}`);
		const choice = await ctx.ui.select("Shared Tailscale exit", [none, ...choices]);
		if (!choice) return s;
		if (choice === none) {
			if (!s.exit) return s;
			s = await daemon.call("status");
			if (!await ctx.ui.confirm("Clear the shared exit?",
				`${s.clients} Pi instance(s) connected. This closes all tunnels. Requests using the exit will be blocked until you select another exit or use /ts off.`, { blockedKind: "permission" })) return s;
			return daemon.call("exit/clear");
		}
		const exit = exits[choices.indexOf(choice)];
		if (!exit?.online) throw new Error("Exit node unavailable");
		if (exit.id === s.exit && s.ready) return s;
		s = await daemon.call("status");
		if (!await ctx.ui.confirm(`Switch shared exit to ${displayName(exit.name)}?`,
			`${s.clients} Pi instance(s) connected. This interrupts existing proxied connections for all of them.`, { blockedKind: "permission" })) return s;
		return daemon.call("exit", exit.id);
	}

	pi.registerCommand("ts", {
		description: "Manage the shared Tailscale exit and route this Pi instance",
		getArgumentCompletions(prefix) {
			const choices = prefix.startsWith("core ") ? coreActions.map(a => `core ${a}`) : actions;
			return choices.filter(a => a.startsWith(prefix)).map(a => ({ value: a, label: a }));
		},
		async handler(args, ctx) {
			if (!ctx.hasUI) throw new Error("/ts requires interactive Pi or RPC");
			if (busy) return ctx.ui.notify("Tailscale is busy. Try again.", "warning");
			busy = true;
			try {
				let action: string | undefined = args.trim();
				if (!action) {
					let title: string;
					let choices: string[];
					try {
						const core = runtime();
						const running = await daemon.running();
						title = running ? details(running, !!restore) : `Tailscale core v${core.version} · stopped`;
						choices = actions.filter(a => a !== (restore ? "on" : "off"));
					} catch (error) {
						title = (error as Error).message;
						choices = restore ? ["off", "core"] : ["core install", "core"];
					}
					action = await ctx.ui.select(title, choices);
				}
				if (!action) return;
				if (action === "core" || action.startsWith("core ")) return await manageCore(ctx, daemon, action.slice(4).trim(), !!restore);
				if (action === "off") {
					if (!restore) return ctx.ui.notify("Tailscale routing is already off", "info");
					await toggle(ctx, false);
					footer(ctx);
					return ctx.ui.notify("Tailscale routing off for this Pi", "info");
				}
				let s = await attach();
				switch (action) {
					case "login": s = await login(ctx, s); break;
					case "exit": s = await selectExit(ctx, s); break;
					case "logs": {
						const { logs } = await daemon.call("logs");
						return ctx.ui.notify(logs?.map(displayName).join("\n") || "No recent tunnel attempts", "info");
					}
					case "on":
						if (restore) break;
						await toggle(ctx, true);
						break;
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
					default: throw new Error(`Usage: /ts ${actions.join(" | ")}`);
				}
				footer(ctx, s);
				ctx.ui.notify(details(s, !!restore), restore && !s.ready ? "warning" : "info");
			} catch (error) {
				if (!closed) ctx.ui.notify(String(error), "error");
			} finally {
				busy = false;
			}
		},
	});
}
