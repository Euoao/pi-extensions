import { isAbsolute } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Daemon } from "./daemon.ts";
import { changeCore, installed, latest, newer, protocol, type Source } from "./runtime.ts";

export const coreActions = {
	status: "Show installed and running core versions",
	install: "Install or repair the core from GitHub or a local archive",
	check: "Check for stable releases without installing",
	update: "Verify and switch to a newer stable core",
	remove: "Remove the runtime but keep device keys",
};

export async function manageCore(ctx: ExtensionCommandContext, daemon: Daemon, args: string, enabled: boolean) {
	const { ui } = ctx;
	let core;
	let description = "Not installed";
	try {
		core = installed();
		if (core) description = `v${core.version} · Tailscale ${core.tailscale} · undici ${core.undici}`;
	} catch {
		description = "Damaged or incompatible · reinstall to repair";
	}
	let action = args;
	if (!action || action === "status") {
		const running = await daemon.running();
		const status = `Tailscale core · ${process.platform}/${process.arch} · protocol ${protocol}\n${description}\n` +
			(running ? `Running: ${running.version ?? "legacy"} · ${running.clients} Pi client(s)` : "Stopped");
		if (action) return ui.notify(status, "info");
		const choice = await ui.select(status, core ? ["Check for updates", "Update core", "Reinstall core", "Uninstall core"] : ["Install core", "Check for updates", "Uninstall core"]);
		if (!choice) return;
		action = choice === "Check for updates" ? "check" : choice === "Update core" ? "update" : choice === "Uninstall core" ? "remove" : "install";
	}
	const local = /^install (.+) ([a-fA-F0-9]{64})$/.exec(action);
	if (!Object.hasOwn(coreActions, action) && !local) throw new Error(`Usage: /ts core ${Object.keys(coreActions).join(" | ")}`);
	if (action !== "check" && (enabled || !ctx.isIdle())) throw new Error("Finish the current request and use /ts off before changing the core");
	let source: Source | undefined;
	let message: string;
	if (action === "remove") {
		message = "Remove the shared runtime? Device keys and the saved exit will be kept. Use /ts logout first to revoke the login.";
	} else if (local) {
		if (!isAbsolute(local[1])) throw new Error("Provide an absolute archive path and its SHA-256");
		source = { path: local[1], sha256: local[2].toLowerCase() };
		message = `Install and run this local archive? Only proceed if you trust its source.\n${source.path}\nSHA-256: ${source.sha256}`;
	} else {
		const release = await latest();
		if (action === "check" || (action === "update" && core && !newer(release.version, core.version))) {
			return ui.notify(`Installed: ${description}\nLatest: v${release.version}`, "info");
		}
		if (core && newer(core.version, release.version)) throw new Error("Refusing to downgrade the installed core");
		source = release;
		message = `Download and run v${release.version} from Euoao/pi-extensions on GitHub?\nSHA-256: ${release.sha256}`;
	}
	if (!await ui.confirm("Change shared Tailscale core?", message, { blockedKind: "permission" })) return;
	if (!ctx.isIdle()) throw new Error("Wait for Pi to finish the current request");
	ui.notify(source ? "Installing and verifying runtime…" : "Removing runtime…", "info");
	const result = await changeCore(daemon, source);
	ui.notify(result ? `Core v${result.version} installed. Use /ts login or /ts on.` : "Core removed. Device state kept.", "info");
}
