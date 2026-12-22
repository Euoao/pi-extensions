import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("a bare local install starts Pi without undici, a helper or a daemon", async t => {
	const home = await mkdtemp(join(tmpdir(), "pi-bare-"));
	t.after(() => rm(home, { recursive: true, force: true }));
	const pkg = join(home, "pkg");
	for (const name of ["index.ts", "src", "package.json"]) {
		await cp(new URL(`../${name}`, import.meta.url), join(pkg, name), { recursive: true });
	}
	const agent = join(home, "agent");
	const run = (args, input = "") => spawnSync("pi", ["--agent-dir", agent, ...args], {
		cwd: home, encoding: "utf8", env: { HOME: home, PATH: process.env.PATH }, input, timeout: 15000,
	});
	const install = run(["install", pkg]);
	if (install.error?.code === "ENOENT") return t.skip("requires Pi CLI");
	assert.equal(install.status, 0, install.stderr);
	const pi = run(["--offline", "--no-session", "--mode", "rpc", "-nt", "-ns", "-np", "-nc", "--no-themes"], '{"type":"get_commands"}\n');
	assert.equal(pi.status, 0, pi.stderr);
	assert.doesNotMatch(pi.stderr, /Failed to load extension/);
	const events = pi.stdout.trim().split("\n").map(line => JSON.parse(line));
	assert.ok(events.some(e => e.data?.commands?.some(c => c.name === "ts")));
	assert.ok(!events.some(e => e.type === "extension_error" || e.notifyType === "error"));
	assert.ok(!existsSync(join(agent, "pi-tailscale")));
});
