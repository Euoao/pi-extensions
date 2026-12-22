import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { lstat, mkdir } from "node:fs/promises";
import { Agent, request } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export type Device = { id: string; name: string; online: boolean; ip?: string; os?: string; exit?: boolean };
export type Preference = "accept-dns" | "shields-up" | "exit-node-allow-lan-access";
export type Status = {
	version?: string;
	protocol?: number;
	state: string;
	ip: string;
	exit: string;
	exits: Device[];
	hostname?: string;
	tailnet?: string;
	online?: number;
	devices?: Device[];
	settings?: Record<Preference, boolean>;
	ready: boolean;
	clients: number;
	subnets?: number;
	logs?: string[];
	authURL?: string;
};

function unavailable(error: unknown) {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOENT" || code === "ECONNREFUSED" || code === "ECONNRESET";
}

export class Daemon {
	readonly socket: string;
	private readonly dir: string;
	private readonly agent = new Agent({ keepAlive: true, maxSockets: 1 });
	private readonly abort = new AbortController();

	constructor(agentDir: string) {
		const dir = join(agentDir, "pi-tailnet");
		const legacy = join(agentDir, "pi-tailscale");
		// Reuse pre-release device keys and the shared socket without moving live state.
		this.dir = !existsSync(dir) && existsSync(legacy) ? legacy : dir;
		this.socket = join(this.dir, "daemon.sock");
	}

	close() {
		this.abort.abort();
		this.agent.destroy();
	}

	async prepare() {
		if (Buffer.byteLength(this.socket) > 107) throw new Error("Pi agent directory is too long for a Unix socket");
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		const info = await lstat(this.dir);
		if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
			throw new Error(`Expected a private directory owned by you (0700): ${this.dir}`);
		}
	}

	async running() {
		if (!existsSync(this.socket)) return;
		await this.prepare();
		try {
			return await this.call("status");
		} catch (error) {
			if (!unavailable(error)) throw error;
		}
	}

	async stop() {
		if (!existsSync(this.socket)) return false;
		await this.prepare();
		try {
			await this.call("stop");
		} catch (error) {
			if (["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
			if ((error as Error).message === "unknown command") throw new Error("Old helper: close all Pi clients for 60 seconds, then retry");
			throw error;
		}
		this.agent.destroy();
		for (let i = 0; i < 100; i++) {
			if (!existsSync(this.socket)) return true;
			await delay(100);
		}
		throw new Error("Timed out waiting for the shared core to stop");
	}

	async attach(binary: string) {
		const running = await this.running();
		if (running) return running;
		await this.prepare();
		this.abort.signal.throwIfAborted();
		// Don't inherit model credentials, proxy settings or an unrelated TS_AUTHKEY.
		const child = spawn(binary, [this.dir], {
			cwd: this.dir, detached: true, stdio: "ignore",
			env: { HOME: process.env.HOME, PATH: process.env.PATH, TS_NO_LOGS_NO_SUPPORT: "true" },
		});
		try {
			await once(child, "spawn");
		} catch (error) {
			throw new Error("Cannot start Tailscale core. Reinstall with /ts core install.", { cause: error });
		}
		child.unref();
		for (let attempt = 0; attempt < 50; attempt++) {
			await delay(100, undefined, { signal: this.abort.signal });
			try {
				return await this.call("status");
			} catch (error) {
				if (!unavailable(error)) throw error;
			}
		}
		throw new Error("Tailscale daemon did not start. Check the helper binary and state directory.");
	}

	call(action: "status" | "stop" | "logs" | "login" | "exit" | "exit/clear" | "logout" | "devices" | "settings", arg?: string): Promise<Status> {
		const key = action === "settings" ? "setting" : "id";
		const path = `/${action}${arg ? `?${key}=${encodeURIComponent(arg)}` : ""}`;
		return new Promise((resolve, reject) => {
			const req = request({
				method: "POST", path, socketPath: this.socket, agent: this.agent,
				signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(22_000)]),
			}, res => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", chunk => { body += chunk; });
				res.on("error", reject);
				res.on("end", () => {
					if (res.statusCode !== 200) return reject(new Error(body.trim() || `Daemon error ${res.statusCode}`));
					try {
						resolve(JSON.parse(body));
					} catch {
						reject(new Error("Invalid Tailscale daemon response"));
					}
				});
			});
			req.on("error", reject);
			req.end();
		});
	}
}
