import { spawn } from "node:child_process";

export function loginLink(authURL: string, interactive: boolean) {
	const url = new URL(authURL);
	const allowed = ["https://login.tailscale.com", "https://controlplane.tailscale.com", "https://tailscale.com"];
	if (!allowed.includes(url.origin) || url.username || url.password) throw new Error("Unexpected Tailscale sign-in URL");
	if (interactive) {
		// Launchers can stay open for the lifetime of the browser. Always show the manual link too.
		spawn("xdg-open", [url.href], { cwd: "/", stdio: "ignore", detached: true })
			.on("error", () => {}).unref();
	}
	return url.href;
}
