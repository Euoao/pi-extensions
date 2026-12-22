import { isIP } from "node:net";
import { stripVTControlCharacters } from "node:util";
import { cleanupSessionResources } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Daemon, type Status } from "./src/daemon.ts";
import { loginLink } from "./src/login.ts";
import { intercept, route } from "./src/proxy.ts";

const actions = ["login", "exit", "on", "off", "status", "logs", "ip", "logout"] as const;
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
		s.subnets === undefined ? "Old helper: rebuild and restart the shared daemon" : `Approved exit subnets: ${s.subnets}`,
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

	async function toggle(ctx: ExtensionContext, on: boolean) {
		if (!!restore === on) return;
		// Drop cached provider WebSockets from the previous route.
		cleanupSessionResources(ctx.sessionManager.getSessionId());
		if (on) {
			await daemon.prepare();
			if (closed) return;
			restore = route(daemon.socket, pi.getSettings().httpIdleTimeoutMs);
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
			await toggle(ctx, true);
			if (!closed) footer(ctx, await daemon.attach());
		} catch (error) {
			if (closed) return;
			restore ??= intercept();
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
			return actions.filter(a => a.startsWith(prefix)).map(a => ({ value: a, label: a }));
		},
		async handler(args, ctx) {
			if (!ctx.hasUI) throw new Error("/ts requires interactive Pi or RPC");
			if (busy) return ctx.ui.notify("Tailscale is busy. Try again.", "warning");
			busy = true;
			try {
				let action: string | undefined = args.trim();
				let s = action ? undefined : await daemon.attach();
				if (s) action = await ctx.ui.select(details(s, !!restore), actions.filter(a => a !== (restore ? "on" : "off")));
				if (!action) return;
				if (action === "on" || action === "off") {
					if (!ctx.isIdle()) throw new Error("Wait for Pi to finish the current request before changing routing");
					await toggle(ctx, action === "on");
					footer(ctx, s);
					if (action === "off") return ctx.ui.notify("Tailscale routing off for this Pi", "info");
				}
				s ??= await daemon.attach();
				switch (action) {
					case "login": s = await login(ctx, s); break;
					case "exit": s = await selectExit(ctx, s); break;
					case "logs": {
						if (s.subnets === undefined) throw new Error("Old helper: rebuild and restart the shared daemon");
						const { logs } = await daemon.call("logs");
						return ctx.ui.notify(logs?.map(displayName).join("\n") || "No recent tunnel attempts", "info");
					}
					case "on": case "status": break;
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
