import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loginLink } from "../src/login.ts";

test("only validated interactive links launch xdg-open, with a manual fallback", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-ts-login-"));
	const path = process.env.PATH;
	t.after(async () => {
		process.env.PATH = path;
		await rm(dir, { recursive: true, force: true });
	});
	process.env.PATH = dir;
	const link = "https://login.tailscale.com/a/test?one=1&two=2";
	assert.equal(loginLink(link, true), link);
	await new Promise(resolve => setImmediate(resolve));
	await writeFile(join(dir, "xdg-open"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${dir}/opened'\n`, { mode: 0o700 });
	assert.equal(loginLink(link, false), link);
	for (const bad of ["https://login.tailscale.com.invalid/a", "http://login.tailscale.com/a", "https://user@login.tailscale.com/a"]) {
		assert.throws(() => loginLink(bad, true), /Unexpected/);
	}
	assert.equal(loginLink(link, true), link);
	for (let i = 0; i < 100; i++) {
		const opened = await readFile(join(dir, "opened"), "utf8").catch(() => "");
		if (opened) return assert.equal(opened, `${link}\n`);
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	assert.fail("xdg-open was not invoked");
});
