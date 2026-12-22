import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Daemon } from "./daemon.ts";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../.runtime", import.meta.url));
const current = join(root, "current");
const lock = join(root, "install.lock");
const repo = "Euoao/pi-extensions";
const artifact = "pi-tailscale-runtime-linux-amd64.tar.gz";
const maxBytes = 32 * 1024 * 1024;
export const protocol = 1;
const semver = /^\d+\.\d+\.\d+$/;
export type Release = { version: string; sha256: string };
export type Source = Release | { path: string };

function activeName() {
	if (!existsSync(current)) return;
	const name = readFileSync(current, "utf8");
	// An invalid pointer must never become a path passed to rm, even during repair.
	return /^core-[A-Za-z0-9]{6}$/.test(name) ? name : undefined;
}

function inspect(dir: string) {
	const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
	const { version, tailscale, undici } = manifest;
	if (manifest.protocol !== protocol || manifest.platform !== process.platform || manifest.arch !== process.arch ||
		typeof version !== "string" || !semver.test(version) || typeof undici !== "string" || !semver.test(undici) ||
		typeof tailscale !== "string" || !/^v\d+\.\d+\.\d+$/.test(tailscale)) throw new Error("Incompatible Tailscale runtime");
	const binary = join(dir, "bin/pi-tailscale");
	const proxy = join(dir, "node_modules/undici/index.js");
	accessSync(binary, constants.X_OK);
	accessSync(proxy, constants.R_OK);
	if (JSON.parse(readFileSync(join(dir, "node_modules/undici/package.json"), "utf8")).version !== undici) throw new Error("Runtime undici mismatch");
	return { version, tailscale, undici, binary, proxy };
}

export function installed() {
	const name = activeName();
	return name ? inspect(join(root, name)) : undefined;
}

export function loadProxy(proxy: string) {
	return (createRequire(import.meta.url)(proxy) as typeof import("undici")).ProxyAgent;
}

export function newer(a: string, b: string) {
	return a.localeCompare(b, "en", { numeric: true }) > 0;
}

async function download(url: string, limit: number) {
	const res = await fetch(url, { signal: AbortSignal.timeout(60_000), redirect: url.startsWith("https://api.github.com/") ? "error" : "follow" });
	if (!res.ok || !res.body || !res.url.startsWith("https://")) throw new Error(`Runtime download failed (HTTP ${res.status})`);
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of res.body) {
		size += chunk.length;
		if (size > limit) throw new Error("Runtime download exceeds size limit");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

export async function latest(): Promise<Release> {
	const releases = JSON.parse((await download(`https://api.github.com/repos/${repo}/releases?per_page=100`, 4 * 1024 * 1024)).toString());
	let best: Release | undefined;
	for (const release of releases) {
		const version = /^pi-tailscale-runtime-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
		if (!version || release.draft || release.prerelease || (best && !newer(version, best.version))) continue;
		const asset = release.assets.find((a: { name: string }) => a.name === artifact);
		if (!asset) continue;
		best = { version, sha256: /^sha256:([a-f0-9]{64})$/.exec(asset.digest)?.[1] ?? "" };
	}
	if (!best) throw new Error("No published Linux x64 runtime found");
	if (!best.sha256) throw new Error("GitHub did not provide a runtime digest");
	return best;
}

async function unpack(source: Source, dir: string) {
	if ("path" in source) {
		const info = await stat(source.path);
		if (!info.isFile() || info.size > maxBytes) throw new Error("Expected a runtime archive up to 32 MiB");
	}
	const bytes = "path" in source ? await readFile(source.path) :
		await download(`https://github.com/${repo}/releases/download/pi-tailscale-runtime-v${source.version}/${artifact}`, maxBytes);
	if (bytes.length > maxBytes) throw new Error("Runtime archive exceeds size limit");
	if (!("path" in source) && createHash("sha256").update(bytes).digest("hex") !== source.sha256) throw new Error("Runtime SHA-256 mismatch");
	const archive = join(dir, "runtime.tgz");
	await writeFile(archive, bytes, { flag: "wx" });
	const options = { cwd: dir, timeout: 20_000, env: { PATH: process.env.PATH, LC_ALL: "C" } };
	// Accept only regular files and directories from our ustar layout, never links or traversal.
	const { stdout } = await run("tar", ["-tzvf", archive, "--numeric-owner", "--quoting-style=escape"], options);
	let total = 0;
	for (const line of stdout.trimEnd().split("\n")) {
		const fields = line.split(/\s+/);
		const path = fields[5];
		if (!/^[-d]/.test(line) || fields.length !== 6 || !/^(manifest\.json|bin\/|bin\/pi-tailscale|node_modules\/|node_modules\/undici\/[\w./-]*)$/.test(path) ||
			path.split("/").includes("..") || !/^\d+$/.test(fields[2]) || (total += Number(fields[2])) > 64 * 1024 * 1024) throw new Error("Unsafe runtime archive");
	}
	await run("tar", ["-xzf", archive, "--no-same-owner", "--no-same-permissions"], options);
	await rm(archive);
	const core = inspect(dir);
	if ("version" in source && core.version !== source.version) throw new Error("Runtime release version mismatch");
	const reported = JSON.parse((await run(core.binary, ["--version"], options)).stdout);
	if (reported.version !== core.version || reported.protocol !== protocol || typeof loadProxy(core.proxy) !== "function" ||
		JSON.parse(readFileSync(join(dir, "node_modules/undici/package.json"), "utf8")).version !== core.undici) throw new Error("Runtime self-check failed");
	return core;
}

// Each install gets a unique module path so Node cannot reuse an old undici from require.cache.
export async function changeCore(daemon: Daemon, source?: Source) {
	if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Requires Linux x64");
	await mkdir(root, { recursive: true, mode: 0o700 });
	const rootInfo = lstatSync(root);
	if (!rootInfo.isDirectory() || rootInfo.uid !== process.getuid?.() || (rootInfo.mode & 0o077) !== 0) throw new Error("Expected a private runtime directory owned by the current user (0700)");
	try {
		await mkdir(lock);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Another runtime change is in progress");
		throw err;
	}
	let stage: string | undefined;
	try {
		const previous = activeName();
		stage = source && await mkdtemp(join(root, "core-"));
		const core = source && stage ? await unpack(source, stage) : undefined;
		const next = join(lock, "next");
		if (stage) await writeFile(next, basename(stage));
		const running = await daemon.stop();
		try {
			// Leave the old pointer intact until the replacement has passed its health check.
			if (core && running) {
				const s = await daemon.attach(core.binary);
				if (s.version !== core.version || s.protocol !== protocol) throw new Error("New core did not start");
			}
			if (stage) await rename(next, current);
			else await rm(current, { force: true });
		} catch (error) {
			if (running) {
				await daemon.stop();
				if (previous) await daemon.attach(join(root, previous, "bin/pi-tailscale"));
			}
			throw error;
		}
		stage = undefined;
		if (previous) await rm(join(root, previous), { recursive: true, force: true });
		return core;
	} finally {
		if (stage) await rm(stage, { recursive: true, force: true });
		await rm(lock, { recursive: true, force: true });
	}
}
