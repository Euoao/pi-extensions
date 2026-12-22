import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const pi = process.env.PI ?? "pi";

async function packageCopy(home) {
	const pkg = join(home, "pkg");
	await mkdir(pkg);
	for (const name of ["index.ts", "src", "package.json"]) await cp(new URL(`../${name}`, import.meta.url), join(pkg, name), { recursive: true });
	return pkg;
}

function spawnPi(home, pkg) {
	const agent = join(home, "agent");
	const proc = spawn(pi, ["--agent-dir", agent, "--offline", "--no-session", "--mode", "rpc", "-nt", "-ns", "-np", "-nc", "--no-themes", "-e", pkg], {
		cwd: home, env: { HOME: home, PATH: process.env.PATH }, stdio: ["pipe", "pipe", "pipe"],
	});
	let buffer = "";
	const lines = [];
	const waiting = [];
	proc.stdout.setEncoding("utf8").on("data", data => {
		buffer += data;
		for (;;) {
			const i = buffer.indexOf("\n");
			if (i < 0) break;
			const next = waiting.shift();
			const line = buffer.slice(0, i);
			buffer = buffer.slice(i + 1);
			if (next) next(JSON.parse(line));
			else lines.push(JSON.parse(line));
		}
	});
	let stderr = "";
	proc.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
	const event = () => lines.length ? Promise.resolve(lines.shift()) : new Promise(resolve => waiting.push(resolve));
	return {
		proc,
		async prompt(message, confirmed = true) {
			proc.stdin.write(JSON.stringify({ type: "prompt", message }) + "\n");
			const notices = [];
			for (;;) {
				const e = await event();
				assert.notEqual(e.type, "extension_error", e.error);
				if (e.method === "confirm") proc.stdin.write(JSON.stringify({ type: "extension_ui_response", id: e.id, confirmed }) + "\n");
				if (e.method === "notify") notices.push(e.message);
				if (e.type === "response") {
					assert.ok(e.success, `${e.error}\n${stderr}`);
					return notices.join("\n");
				}
			}
		},
		async close() {
			if (proc.exitCode !== null) return;
			const done = new Promise(resolve => proc.once("exit", resolve));
			proc.stdin.end();
			await done;
		},
	};
}

async function digest(path) {
	return createHash("sha256").update(await readFile(path)).digest("hex");
}

function runPi(home, args, input = "") {
	return spawnSync(pi, ["--agent-dir", join(home, "agent"), ...args], {
		cwd: home, encoding: "utf8", env: { HOME: home, PATH: process.env.PATH }, input, timeout: 15_000,
	});
}

test("a bare local install starts Pi without undici, a helper or a daemon", async t => {
	const home = await mkdtemp(join(tmpdir(), "pi-bare-"));
	t.after(() => rm(home, { recursive: true, force: true }));
	const pkg = await packageCopy(home);
	const install = runPi(home, ["install", pkg]);
	if (install.error?.code === "ENOENT") return t.skip("requires Pi CLI");
	assert.equal(install.status, 0, install.stderr);
	const client = spawnPi(home, pkg);
	try {
		assert.match(await client.prompt("/ts core status"), /Not installed/);
		assert.ok(!existsSync(join(home, "agent/pi-tailscale/daemon.sock")));
	} finally {
		await client.close();
	}
});

test("install, update, refuse a busy daemon, and remove a local core from Pi RPC", async t => {
	const packageDir = fileURLToPath(new URL("..", import.meta.url));
	const artifact = join(packageDir, "dist/pi-tailscale-runtime-linux-amd64.tar.gz");
	if (!existsSync(artifact)) return t.skip("npm test builds the runtime first");
	const home = await mkdtemp(join(tmpdir(), "pi-core-"));
	const pkg = await packageCopy(home);
	const agent = join(home, "agent");
	const v1 = join(home, "core-v1.tar.gz");
	const v2 = join(home, "core-v2.tar.gz");
	await cp(artifact, v1);
	const stage = join(home, "stage");
	await mkdir(stage);
	const untar = spawnSync("tar", ["-xzf", v1, "-C", stage]);
	assert.equal(untar.status, 0, untar.stderr);
	const manifestPath = join(stage, "manifest.json");
	const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	const initialVersion = manifest.version;
	manifest.version = "0.2.0";
	await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
	const build = spawnSync("go", ["build", "-trimpath", "-ldflags=-s -w -X main.coreVersion=0.2.0", "-o", join(stage, "bin/pi-tailscale"), "."], {
		cwd: join(packageDir, "helper"), encoding: "utf8", timeout: 60_000,
	});
	assert.equal(build.status, 0, build.stderr);
	const tar = spawnSync("tar", ["--format=ustar", "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "-czf", v2, "-C", stage, "manifest.json", "bin", "node_modules"]);
	assert.equal(tar.status, 0, tar.stderr);
	let first, second;
	t.after(async () => {
		await Promise.all([first?.close(), second?.close()]);
		await rm(home, { recursive: true, force: true });
	});
	first = spawnPi(home, pkg);
	assert.ok((await first.prompt(`/ts core install ${v1} ${await digest(v1)}`)).includes(`Core v${initialVersion} installed`));
	assert.ok((await first.prompt("/ts core status")).includes(`v${initialVersion} · Tailscale ${manifest.tailscale}`));
	assert.match(await first.prompt(`/ts core install ${v1} ${"0".repeat(64)}`), /SHA-256 mismatch/);
	assert.ok((await first.prompt("/ts core status")).includes(`v${initialVersion} ·`));
	second = spawnPi(home, pkg);
	await second.prompt("/ts status");
	await first.prompt("/ts status");
	assert.match(await first.prompt(`/ts core install ${v2} ${await digest(v2)}`), /core busy/);
	await second.close();
	second = undefined;
	assert.match(await first.prompt(`/ts core install ${v2} ${await digest(v2)}`), /Core v0\.2\.0 installed/);
	assert.match(await first.prompt("/ts core status"), /v0\.2\.0/);
	const bad = join(stage, "bin/pi-tailscale");
	const badManifest = JSON.parse(await readFile(manifestPath, "utf8"));
	badManifest.version = "0.3.0";
	await writeFile(manifestPath, JSON.stringify(badManifest, null, 2) + "\n");
	await writeFile(bad, '#!/bin/sh\nif [ "$1" = "--version" ]; then printf \'{"version":"0.3.0","protocol":1}\\n\'; else exit 1; fi\n');
	await chmod(bad, 0o755);
	const badArchive = join(home, "core-bad.tar.gz");
	const badTar = spawnSync("tar", ["--format=ustar", "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "-czf", badArchive, "-C", stage, "manifest.json", "bin", "node_modules"]);
	assert.equal(badTar.status, 0, badTar.stderr);
	assert.match(await first.prompt(`/ts core install ${badArchive} ${await digest(badArchive)}`), /Tailscale daemon did not start/);
	assert.match(await first.prompt("/ts core status"), /v0\.2\.0/);
	assert.match(await first.prompt("/ts core remove"), /Core removed/);
	assert.ok(!existsSync(join(pkg, ".runtime/current")));
	assert.match(await first.prompt("/ts core status"), /Not installed/);
});
